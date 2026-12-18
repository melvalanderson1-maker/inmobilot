from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.deps import require_permiso
from app.models import models as m
from app.routers.pagos import _concepto
from app.schemas import schemas as s
from app.services import separacion_service as sep_svc
from app.services import venta_service as svc
from app.services import auditoria as aud
from app.services import documentos_fact as doc_svc
from app.sockets import notificar_pago, notificar_venta

router = APIRouter()

EXIGIR_DEVOLUCION_SEPARACION = True
DEV_APROBADAS = ("aprobada", "pendiente_caja", "pendiente_facturacion", "completada")
EN_PROCESO = ("pendiente", "pendiente_caja", "pendiente_facturacion")


def _conflicto(detalle: str) -> HTTPException:
    return HTTPException(status_code=409, detail=detalle)


def _marca(id_venta: int) -> str:
    return f"Desistimiento de la venta #{id_venta}:"


def _pagos(db: Session, venta: m.Venta) -> list:
    if not venta.id_contrato:
        return []
    return db.query(m.Pago).filter(m.Pago.id_contrato == venta.id_contrato).order_by(m.Pago.id).all()


def _devs(db: Session, id_venta: int) -> list:
    return (
        db.query(m.DevolucionVenta)
        .filter(m.DevolucionVenta.id_venta == id_venta, m.DevolucionVenta.estado != "cancelada")
        .order_by(m.DevolucionVenta.id)
        .all()
    )


def _separacion(db: Session, venta: m.Venta):
    if not EXIGIR_DEVOLUCION_SEPARACION or not venta.id_separacion:
        return None
    return db.query(m.Separacion).filter(m.Separacion.id == venta.id_separacion).first()


def _saldo_separacion(sep) -> Decimal:
    """Lo que falta solicitar. Toda separación de una venta se devuelve, aunque Caja no la haya validado."""
    if not sep:
        return Decimal("0")
    if any(d.estado == "pendiente" for d in sep.devoluciones):
        return Decimal("0")
    devuelto = sum((d.monto for d in sep.devoluciones if d.estado in DEV_APROBADAS), Decimal("0"))
    return max(sep.importe - devuelto, Decimal("0"))


def resumen_devoluciones(db: Session, venta: m.Venta) -> dict:
    devs = _devs(db, venta.id)
    con_dev = {d.id_pago for d in devs}
    sep = _separacion(db, venta)

    por_solicitar = [
        {"concepto": _concepto(p), "monto": p.monto}
        for p in _pagos(db, venta)
        if p.estado in ("pendiente_facturacion", "validado") and p.id not in con_dev
    ]
    saldo = _saldo_separacion(sep)
    if saldo > 0:
        por_solicitar.append({"concepto": "Separación de lote", "monto": saldo})

    lista = [
        {"clave": f"p{d.id}", "concepto": _concepto(d.pago), "monto": d.monto, "estado": d.estado}
        for d in devs
    ]
    if sep:
        lista += [
            {"clave": f"s{d.id}", "concepto": "Separación de lote", "monto": d.monto, "estado": d.estado}
            for d in sep.devoluciones if d.estado != "rechazada"
        ]

    propias_sep = [d for d in (sep.devoluciones if sep else [])
                   if d.sustento.startswith(_marca(venta.id)) and d.estado != "rechazada"]
    propias = devs + propias_sep
    return {
        "por_solicitar": por_solicitar,
        "devoluciones": lista,
        "puede_desistir": not por_solicitar and not any(x["estado"] in EN_PROCESO for x in lista),
        "puede_cancelar": bool(propias) and all(d.estado == "pendiente_caja" for d in propias),
        "requiere_anulacion": bool(venta.documento_firmado_url),
        "motivo": devs[0].motivo if devs else None,
    }


async def _avisar(db, usuario, venta, roles, tipo, titulo, mensaje, extra=None):
    destinatarios = sep_svc.unicos(
        sep_svc.usuarios_por_roles(db, venta.id_empresa, venta.id_proyecto, roles) + (extra or []),
        excluir_id=usuario.id,
    )
    notifs = sep_svc.crear_notificaciones(
        db, venta.id_empresa, destinatarios, tipo, titulo, mensaje,
        {"id_venta": venta.id, "id_proyecto": venta.id_proyecto, "id_lote": venta.id_lote},
    )
    db.commit()
    await notificar_pago(
        "pago:actualizado",
        {"id_contrato": venta.id_contrato, "estado": "devolucion"},
        venta.id_proyecto, sep_svc.notificaciones_a_dict(notifs), venta.id_empresa,
    )
    await notificar_venta(
        "venta:actualizada",
        {"id": venta.id, "id_lote": venta.id_lote, "estado": venta.estado.value},
        id_proyecto=venta.id_proyecto,
    )


@router.get("/{id_venta}/devoluciones")
def ver_devoluciones(
    id_venta: int,
    usuario: m.Usuario = Depends(require_permiso("ver_ventas")),
    db: Session = Depends(get_db),
):
    return resumen_devoluciones(db, svc.cargar_venta(db, id_venta, usuario))


@router.post("/{id_venta}/devoluciones/solicitar")
async def solicitar_devoluciones(
    id_venta: int,
    payload: s.VentaDesistir,
    usuario: m.Usuario = Depends(require_permiso("aprobar_autorizacion")),
    db: Session = Depends(get_db),
):
    venta = svc.cargar_venta(db, id_venta, usuario)
    if venta.estado.value in ("cancelada", "anulada", "escriturada", "finalizada"):
        raise _conflicto("Esta venta ya está cerrada")
    motivo = (payload.motivo or "").strip()
    if not motivo:
        raise HTTPException(status_code=422, detail="Indica el motivo del desistimiento")
    db.query(m.Venta.id).filter(m.Venta.id == venta.id).with_for_update().first()

    con_dev = {d.id_pago for d in _devs(db, venta.id)}
    total, cantidad = Decimal("0"), 0
    for p in _pagos(db, venta):
        if p.estado not in ("pendiente_facturacion", "validado") or p.id in con_dev:
            continue
        db.add(m.DevolucionVenta(
            id_venta=venta.id, id_pago=p.id, monto=p.monto, motivo=motivo[:500],
            estado="pendiente_caja", estado_pago_previo=p.estado,
            requiere_nota=bool(p.factura_numero), solicitado_por=usuario.id,
        ))
        # Sin comprobante: sale de la cola de Facturación para que no lo emitan
        if p.estado == "pendiente_facturacion":
            p.estado = "anulado"
            p.motivo_rechazo = "En devolución por desistimiento"
        total += p.monto
        cantidad += 1

    sep = _separacion(db, venta)
    saldo = _saldo_separacion(sep)
    if saldo > 0:
        db.add(m.Devolucion(
            id_separacion=sep.id, monto=saldo, sustento=f"{_marca(venta.id)} {motivo}"[:500],
            solicitado_por=usuario.id, estado="pendiente_caja", continua_venta=False,
            resuelto_por=usuario.id, fecha_resolucion=sep_svc.ahora_utc(),
        ))
        total += saldo
        cantidad += 1

    if not cantidad:
        raise _conflicto("No hay pagos pendientes de solicitar")

    aud.registrar(db, usuario, "venta", venta.id, "solicitar_devoluciones",
                  {"motivo": motivo, "cantidad": cantidad, "total": str(total)})
    lote = venta.lote.codigo if venta.lote else ""
    await _avisar(
        db, usuario, venta, ["caja", "admin"], "devolucion_pendiente_caja", "Devolución por ejecutar",
        f"Lote {lote}: desistimiento. Devolver S/ {total:,.2f} ({cantidad} pago(s)) y registrar el voucher.",
    )
    return resumen_devoluciones(db, venta)


@router.post("/{id_venta}/devoluciones/cancelar")
async def cancelar_solicitud(
    id_venta: int,
    usuario: m.Usuario = Depends(require_permiso("aprobar_autorizacion")),
    db: Session = Depends(get_db),
):
    """Deshace la solicitud, solo si Caja todavía no devolvió nada."""
    venta = svc.cargar_venta(db, id_venta, usuario)
    if not resumen_devoluciones(db, venta)["puede_cancelar"]:
        raise _conflicto("Caja ya registró una devolución: no se puede cancelar la solicitud")
    for d in _devs(db, venta.id):
        d.estado = "cancelada"
        if d.estado_pago_previo == "pendiente_facturacion":
            d.pago.estado = "pendiente_facturacion"
            d.pago.motivo_rechazo = None
    sep = _separacion(db, venta)
    for d in (sep.devoluciones if sep else []):
        if d.sustento.startswith(_marca(venta.id)) and d.estado == "pendiente_caja":
            d.estado = "rechazada"
            d.respuesta = "Solicitud de desistimiento cancelada"
    aud.registrar(db, usuario, "venta", venta.id, "cancelar_devoluciones", {})
    await _avisar(
        db, usuario, venta, ["caja", "admin"], "devolucion_cancelada", "Devolución cancelada",
        f"Lote {venta.lote.codigo if venta.lote else ''}: se canceló la solicitud de devolución. No devolver dinero.",
    )
    return resumen_devoluciones(db, venta)


# ------------------------------------------------ Caja y Facturación --

def _cargar(db: Session, id_dev: int, usuario: m.Usuario):
    d = db.query(m.DevolucionVenta).filter(m.DevolucionVenta.id == id_dev).with_for_update().first()
    if not d:
        raise HTTPException(status_code=404, detail="Devolución no encontrada")
    return d, svc.cargar_venta(db, d.id_venta, usuario)  # valida empresa y proyecto


@router.post("/devoluciones-pago/{id_dev}/ejecutar")
async def ejecutar(
    id_dev: int,
    payload: s.DevolucionEjecutar,
    usuario: m.Usuario = Depends(require_permiso("validar_pago")),
    db: Session = Depends(get_db),
):
    d, venta = _cargar(db, id_dev, usuario)
    if d.estado != "pendiente_caja":
        raise _conflicto("Esta devolución no está pendiente de Caja")
    numero = payload.numero_operacion.strip()
    if not numero or not payload.voucher_url:
        raise HTTPException(status_code=422, detail="Indica el N° de operación y sube el voucher")
    d.numero_operacion = numero
    d.voucher_url = payload.voucher_url
    d.metodo_pago = (payload.metodo_pago or "").strip() or None
    d.ejecutado_por = usuario.id
    d.fecha_ejecucion = sep_svc.ahora_utc()
    d.estado = "pendiente_facturacion" if d.requiere_nota else "completada"
    aud.registrar(db, usuario, "devolucion_venta", d.id, "ejecutar_caja",
                  {"id_venta": venta.id, "monto": str(d.monto), "numero_operacion": numero})
    lote = venta.lote.codigo if venta.lote else ""
    if d.requiere_nota:
        await _avisar(
            db, usuario, venta, ["facturacion", "admin"], "devolucion_pendiente_facturacion",
            "Devolución realizada: emitir nota de crédito",
            f"Lote {lote}: Caja devolvió S/ {d.monto:,.2f}. Falta la nota de crédito.",
        )
    else:
        await _avisar(
            db, usuario, venta, ["gerencia", "admin"], "devolucion_completada", "Devolución completada",
            f"Lote {lote}: S/ {d.monto:,.2f} devueltos (no tenía comprobante).",
        )
    return {"ok": True}


@router.post("/devoluciones-pago/{id_dev}/nota-credito")
async def nota_credito(
    id_dev: int,
    payload: s.DevolucionNotaCredito,
    usuario: m.Usuario = Depends(require_permiso("facturar_pago")),
    db: Session = Depends(get_db),
):
    d, venta = _cargar(db, id_dev, usuario)
    if d.estado != "pendiente_facturacion":
        raise _conflicto("Esta devolución no está pendiente de nota de crédito")
    docs = doc_svc.normalizar(payload, ("nota_credito",), "nota_credito")
    numero = doc_svc.resumen_numero(docs)
    d.estado = "completada"
    d.nota_credito_numero = numero
    d.nota_credito_url = docs[0]["archivo_url"]
    d.documentos_fact = docs
    d.nota_credito_por = usuario.id
    d.fecha_nota_credito = sep_svc.ahora_utc()
    aud.registrar(db, usuario, "devolucion_venta", d.id, "emitir_nota_credito",
                  {"id_venta": venta.id, "monto": str(d.monto), "numero": numero})
    await _avisar(
        db, usuario, venta, ["gerencia", "admin"], "devolucion_completada", "Devolución completada",
        f"Lote {venta.lote.codigo if venta.lote else ''}: S/ {d.monto:,.2f} devueltos. Nota de crédito {numero}.",
    )
    return {"ok": True}


@router.post("/devoluciones-pago/{id_dev}/revertir-ejecucion")
async def revertir(
    id_dev: int,
    payload: s.ReversionValidacionIn,
    usuario: m.Usuario = Depends(require_permiso("validar_pago")),
    db: Session = Depends(get_db),
):
    d, venta = _cargar(db, id_dev, usuario)
    if d.estado != "pendiente_facturacion":
        raise _conflicto("Solo se puede revertir antes de la nota de crédito")
    aud.registrar(db, usuario, "devolucion_venta", d.id, "revertir_ejecucion",
                  {"motivo": payload.motivo, "numero_operacion_previo": d.numero_operacion,
                   "voucher_url_previo": d.voucher_url})
    d.estado = "pendiente_caja"
    d.numero_operacion = d.voucher_url = d.metodo_pago = None
    d.ejecutado_por = d.fecha_ejecucion = None
    await _avisar(
        db, usuario, venta, ["caja", "facturacion", "admin"], "devolucion_ejecucion_revertida",
        "Devolución revertida a Caja",
        f"Lote {venta.lote.codigo if venta.lote else ''}: {payload.motivo}",
    )
    return {"ok": True}


@router.post("/devoluciones-pago/{id_dev}/corregir-voucher")
async def corregir_voucher(
    id_dev: int,
    payload: s.CorreccionVoucherDevolucionIn,
    usuario: m.Usuario = Depends(require_permiso("validar_pago")),
    db: Session = Depends(get_db),
):
    d, venta = _cargar(db, id_dev, usuario)
    if not d.voucher_url:
        raise _conflicto("Caja aún no registró esta devolución")
    nuevo = {k: v.strip() for k, v in {
        "metodo_pago": payload.metodo_pago, "numero_operacion": payload.numero_operacion,
        "voucher_url": payload.voucher_url,
    }.items() if v and v.strip()}
    cambios = aud.diferencias({k: getattr(d, k) for k in nuevo}, nuevo)
    if not cambios:
        raise HTTPException(status_code=422, detail="No hay cambios que guardar")
    aud.registrar(db, usuario, "devolucion_venta", d.id, "corregir_voucher",
                  {"motivo": payload.motivo, **cambios})
    for k, v in nuevo.items():
        setattr(d, k, v)
    await _avisar(
        db, usuario, venta, ["facturacion", "admin"], "devolucion_voucher_corregido",
        "Voucher de devolución corregido",
        f"Lote {venta.lote.codigo if venta.lote else ''}: {payload.motivo}",
    )
    return {"ok": True}


@router.post("/devoluciones-pago/{id_dev}/corregir-nota-credito")
async def corregir_nota(
    id_dev: int,
    payload: s.CorreccionComprobanteIn,
    usuario: m.Usuario = Depends(require_permiso("facturar_pago")),
    db: Session = Depends(get_db),
):
    d, venta = _cargar(db, id_dev, usuario)
    if not d.nota_credito_numero:
        raise _conflicto("Aún no hay nota de crédito que corregir")
    docs = doc_svc.normalizar(payload, ("nota_credito",), "nota_credito")
    antes = d.documentos_fact or [
        {"tipo": "nota_credito", "numero": d.nota_credito_numero, "archivo_url": d.nota_credito_url}
    ]
    if docs == antes:
        raise HTTPException(status_code=422, detail="No hay cambios que guardar")
    aud.registrar(db, usuario, "devolucion_venta", d.id, "corregir_nota_credito",
                  {"motivo": payload.motivo, "documentos_antes": antes, "documentos_despues": docs})
    d.nota_credito_numero = doc_svc.resumen_numero(docs)
    d.nota_credito_url = docs[0]["archivo_url"]
    d.documentos_fact = docs
    await _avisar(
        db, usuario, venta, ["caja", "gerencia", "admin"], "devolucion_nota_credito_corregida",
        "Nota de crédito corregida",
        f"Lote {venta.lote.codigo if venta.lote else ''}: {payload.motivo}",
    )
    return {"ok": True}