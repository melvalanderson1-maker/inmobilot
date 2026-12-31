import logging
from datetime import date
from datetime import datetime
from decimal import Decimal
from pydantic import BaseModel
from fastapi import APIRouter, Depends, HTTPException, status
from starlette.concurrency import run_in_threadpool
from sqlalchemy.orm import Session, joinedload

from app.core.database import get_db
from app.deps import require_permiso, get_ids_proyectos_usuario
from app.core.permisos import tiene_permiso
from app.models import models as m
from app.schemas import schemas as s
from app.services import reglas_venta as reglas
from app.services import separacion_service as sep_svc
from app.services import venta_service as svc
from app.services import auditoria as aud
from app.routers import devoluciones_venta as dev_venta
from app.sockets import (
    notificar_venta,
    notificar_cambio_estado_lote,
    notificar_nuevo_contrato,
    notificar_usuarios,
    notificar_pago,
    notificar_separacion,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/ventas", tags=["ventas"])


def _resumen_socket(venta: m.Venta) -> dict:
    return {"id": venta.id, "id_lote": venta.id_lote, "estado": venta.estado.value}


async def _emitir_contrato_creado(db: Session, id_contrato: int, venta: m.Venta, usuario: m.Usuario):
    """Tiempo real: venta nueva + contrato nuevo + lote vendido. Si falla, NO rompe la operación."""
    try:
        contrato = (
            db.query(m.Contrato)
            .options(
                joinedload(m.Contrato.lote),
                joinedload(m.Contrato.clientes_rel).joinedload(m.ContratoCliente.cliente),
            )
            .filter(m.Contrato.id == id_contrato)
            .first()
        )
        await notificar_venta("venta:nueva", _resumen_socket(venta), id_proyecto=venta.id_proyecto)
        await notificar_nuevo_contrato(
            s.ContratoOut.desde_contrato(contrato).model_dump(mode="json"),
            id_proyecto=venta.id_proyecto, id_empresa=usuario.id_empresa,
        )
        await notificar_cambio_estado_lote(
            sep_svc.lote_out_dict(db, venta.id_lote),
            id_proyecto=venta.id_proyecto, id_empresa=usuario.id_empresa,
        )
        if venta.forma_pago == m.FormaPagoEnum.credito:
            await _avisar_roles(
                db, usuario, venta, ["cobranza", "admin"],
                "venta_credito_nueva", "Nuevo contrato a crédito",
                f"Lote {venta.lote.codigo if venta.lote else ''}: ya puedes iniciar el seguimiento de cobranza.",
            )
        # La inicial (crédito) o el pago al contado lo debe validar Caja
        concepto_ini = "Pago al contado" if venta.forma_pago == m.FormaPagoEnum.contado else "Inicial"
        await _avisar_roles(
            db, usuario, venta, ["caja", "admin"],
            "pago_pendiente_caja", f"{concepto_ini} por validar",
            f"Contrato {contrato.numero_contrato}, lote {venta.lote.codigo if venta.lote else ''}: "
            f"{concepto_ini.lower()} pendiente de validación de Caja.",
        )
        await notificar_pago(
            "pago:actualizado",
            {
                "id_contrato": id_contrato,
                "estado": "pendiente_caja",
                "concepto": concepto_ini,
                "numero_contrato": contrato.numero_contrato,
            },
            venta.id_proyecto,
            [],
        )
    except Exception:
        logger.exception("No se pudo emitir el aviso en tiempo real del contrato %s", id_contrato)


async def _avisar_roles(db: Session, usuario: m.Usuario, venta: m.Venta, roles: list[str],
                        tipo: str, titulo: str, mensaje: str):
    """Notificación (campana + sonido) a los usuarios de esos roles. Si falla no rompe la operación."""
    try:
        destinatarios = sep_svc.usuarios_por_roles(
            db, usuario.id_empresa, venta.id_proyecto, roles, excluir_id=usuario.id
        )
        notifs = sep_svc.crear_notificaciones(
            db, usuario.id_empresa, destinatarios, tipo, titulo, mensaje,
            {"id_venta": venta.id, "id_proyecto": venta.id_proyecto, "id_lote": venta.id_lote},
        )
        db.commit()
        await notificar_usuarios(sep_svc.notificaciones_a_dict(notifs))
    except Exception:
        db.rollback()
        logger.exception("No se pudo notificar a %s por la venta %s", roles, venta.id)


# ----------------------------------------------------------------- helpers --

def _exigir_inicial_validada(db: Session, venta: m.Venta):
    """No se genera Minuta / Contrato Preparatorio hasta que Caja y Facturación validen la inicial."""
    if not venta.id_contrato:
        return
    estados = [
        e for (e,) in db.query(m.Pago.estado)
        .filter(
            m.Pago.id_contrato == venta.id_contrato,
            m.Pago.tipo.in_(["inicial", "contado"]),
        )
        .all()
    ]
    if not estados:
        return  # ventas antiguas sin pagos de inicial registrados
    if any(e in ("pendiente_caja", "pendiente_facturacion") for e in estados) or "validado" not in estados:
        raise HTTPException(
            status_code=409,
            detail="La inicial aún no está validada por Caja y Facturación. No se puede generar el documento.",
        )


def _separacion_convertida(db: Session, usuario: m.Usuario, id_separacion: int) -> m.Separacion:
    sep = sep_svc.cargar_separacion(db, id_separacion, usuario)
    if sep.estado != m.EstadoSeparacionEnum.convertida:
        raise HTTPException(status_code=409, detail="La separación debe estar convertida antes de iniciar la venta")
    return sep


def _datos_credito(payload: s.VentaCreate) -> dict | None:
    if not payload.datos_credito:
        return None
    dc = payload.datos_credito.model_dump(mode="json")
    # En personalizado el plazo real sale de la última cuota, no del valor por defecto del formulario
    if dc.get("frecuencia_cuota") == "personalizado" and dc.get("cuotas_personalizadas"):
        dc["plazo_meses"] = reglas.plazo_meses_de(dc)
    return dc


def _evaluar_lote(lote: m.Lote, precio_descontado, payload: s.VentaCreate) -> dict:
    dc = _datos_credito(payload)
    reglas.validar_estructura(payload.forma_pago, payload.precio_total, dc)
    return reglas.evaluar(payload.precio_total, payload.forma_pago, dc, lote, precio_descontado)


def _evaluar(sep: m.Separacion, payload: s.VentaCreate) -> dict:
    return _evaluar_lote(sep.lote, sep.precio_descontado, payload)


def _lote_para_venta_directa(db: Session, usuario: m.Usuario, id_lote: int | None) -> m.Lote:
    if not id_lote:
        raise HTTPException(status_code=422, detail="Indica el lote de la venta")
    lote = db.query(m.Lote).filter(m.Lote.id == id_lote).with_for_update().first()
    if not lote or not lote.activo:
        raise HTTPException(status_code=404, detail="Lote no encontrado")
    svc.validar_acceso_proyecto(db, usuario, lote.id_proyecto)
    if lote.estado != m.EstadoLoteEnum.libre and not svc.PERMITIR_VENTA_DIRECTA_LOTES_OCUPADOS:
        raise HTTPException(status_code=409, detail=f"El lote {lote.codigo} no está libre (estado: {lote.estado.value})")
    if db.query(m.Separacion.id).filter(
        m.Separacion.id_lote == lote.id, m.Separacion.estado.in_(sep_svc.ESTADOS_ACTIVOS)
    ).first():
        raise HTTPException(status_code=409, detail="Este lote tiene una separación en curso: inicia la venta desde esa separación")
    if db.query(m.Venta.id).filter(
        m.Venta.id_lote == lote.id,
        m.Venta.id_empresa == usuario.id_empresa,
        m.Venta.estado.notin_([m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada]),
    ).first():
        raise HTTPException(status_code=409, detail="Este lote ya tiene una venta registrada")
    return lote


def _codigo_lote_aut(db: Session, aut: m.AutorizacionVenta, sep) -> str:
    id_lote = sep.id_lote if sep else aut.id_lote
    lote = db.query(m.Lote).filter(m.Lote.id == id_lote).first() if id_lote else None
    return lote.codigo if lote else ""


def _auditar_autorizacion(db: Session, usuario: m.Usuario, aut: m.AutorizacionVenta, accion: str,
                          extra: dict | None = None):
    """Deja en auditoría la solicitud, la respuesta de gerencia y el uso de una autorización."""
    sep = db.get(m.Separacion, aut.id_separacion) if aut.id_separacion else None
    propuesta = aut.propuesta or {}
    credito = propuesta.get("datos_credito") or {}
    datos = {
        "tipo": "con separación" if aut.id_separacion else "venta directa",
        "lote": _codigo_lote_aut(db, aut, sep),
        "id_lote": sep.id_lote if sep else aut.id_lote,
        "id_separacion": aut.id_separacion,
        "estado": aut.estado,
        "solicitado_por": db.query(m.Usuario.nombre).filter(m.Usuario.id == aut.solicitado_por).scalar(),
        "forma_pago": propuesta.get("forma_pago"),
        "precio_total": propuesta.get("precio_total"),
        "inicial": credito.get("inicial_monto"),
        "plazo_meses": credito.get("plazo_meses"),
        "motivos": [mo["mensaje"] for mo in (aut.motivos or [])],
    }
    aud.registrar(db, usuario, "autorizacion_venta", aut.id, accion, {**datos, **(extra or {})})


def _puede_omitir_reglas(db: Session, usuario: m.Usuario, id_separacion: int | None = None,
                         id_lote: int | None = None) -> bool:
    """Carga histórica: admin/gerencia omiten reglas, salvo que la última solicitud esté rechazada o pendiente."""
    if not (sep_svc.PERMITIR_EDITAR_TODO and tiene_permiso(db, usuario, "omitir_reglas_venta")):
        return False
    consulta = db.query(m.AutorizacionVenta.estado).filter(m.AutorizacionVenta.id_empresa == usuario.id_empresa)
    if id_separacion:
        consulta = consulta.filter(m.AutorizacionVenta.id_separacion == id_separacion)
    else:
        consulta = consulta.filter(
            m.AutorizacionVenta.id_lote == id_lote, m.AutorizacionVenta.id_separacion.is_(None)
        )
    ultima = consulta.order_by(m.AutorizacionVenta.created_at.desc(), m.AutorizacionVenta.id.desc()).first()
    return not ultima or ultima[0] not in ("rechazada", "pendiente")


async def _crear_venta(
    db: Session, usuario: m.Usuario, sep: m.Separacion | None, lote: m.Lote, payload: s.VentaCreate
) -> m.Venta:
    """Crea la venta, sus compradores y el contrato (con cronograma). No evalúa reglas.
    sep = None => venta directa (sin separación)."""
    if sep and db.query(m.Venta).filter(m.Venta.id_separacion == sep.id).first():
        raise HTTPException(status_code=409, detail="Esta separación ya tiene una venta iniciada")

    if payload.clientes:
        clientes_in = payload.clientes
    elif sep:
        clientes_in = [s.VentaClienteIn(id_cliente=sep.id_cliente)]
    else:
        raise HTTPException(status_code=422, detail="Indica al menos un comprador")
    if len(clientes_in) > 4:
        raise HTTPException(status_code=422, detail="Una venta admite como máximo 4 compradores")
    ids = [i.id_cliente for i in clientes_in if i.id_cliente]
    if len(ids) != len(set(ids)):
        raise HTTPException(status_code=422, detail="Un mismo cliente no puede figurar dos veces como comprador")
    n_titulares = sum(1 for i in clientes_in if getattr(i.rol, "value", i.rol) == "titular")
    if n_titulares != 1:
        raise HTTPException(status_code=422, detail="La venta debe tener exactamente un titular")


    # Contado: al menos un pago con voucher; si no cubre el total, hay que fijar fecha límite del saldo
    carga_historica = sep_svc.PERMITIR_EDITAR_TODO and tiene_permiso(db, usuario, "omitir_reglas_venta")
    if payload.forma_pago == m.FormaPagoEnum.contado and not carga_historica:
        pagos_ok = [p for p in payload.pagos_previos if p.monto and p.monto > 0]
        if not pagos_ok:
            raise HTTPException(status_code=422, detail="En una venta al contado registra al menos un pago con su voucher")
        if any(not p.voucher_url for p in pagos_ok):
            raise HTTPException(status_code=422, detail="Cada pago registrado debe tener su voucher")
        total_pagos = sum((p.monto for p in pagos_ok), Decimal("0"))
        if total_pagos > payload.precio_total:
            raise HTTPException(status_code=422, detail="Los pagos registrados superan el precio total de la venta")
        if total_pagos < payload.precio_total and not payload.fecha_limite_saldo:
            raise HTTPException(status_code=422, detail="Indica la fecha límite para pagar el saldo restante")

    venta = m.Venta(
        id_empresa=usuario.id_empresa,
        id_proyecto=lote.id_proyecto,
        id_lote=lote.id,
        id_separacion=sep.id if sep else None,
        forma_pago=payload.forma_pago,
        precio_total=payload.precio_total,
        id_usuario_registro=usuario.id,
        pagos_previos=[p.model_dump(mode="json") for p in payload.pagos_previos] if payload.pagos_previos else None,
        datos_credito=_datos_credito(payload),
        fecha_limite_saldo=payload.fecha_limite_saldo if payload.forma_pago == m.FormaPagoEnum.contado else None,
    )
    db.add(venta)
    db.flush()

    compradores_aud: list[dict] = []
    for item in clientes_in:
        creado_nuevo = False
        if item.id_cliente:
            cliente = db.query(m.Cliente).filter(
                m.Cliente.id == item.id_cliente, m.Cliente.id_empresa == usuario.id_empresa
            ).first()
            if not cliente:
                raise HTTPException(status_code=404, detail=f"Cliente {item.id_cliente} no encontrado")
        elif item.cliente_nuevo:
            # Si el documento ya existe se reutiliza ese cliente (evita error por documento duplicado)
            cliente = db.query(m.Cliente).filter(
                m.Cliente.id_empresa == usuario.id_empresa,
                m.Cliente.numero_documento == item.cliente_nuevo.numero_documento,
            ).first()
            if not cliente:
                cliente = m.Cliente(id_empresa=usuario.id_empresa, id_usuario_registro=usuario.id, **item.cliente_nuevo.model_dump(exclude={"conyuge"}))
                db.add(cliente)
                db.flush()
                creado_nuevo = True
        else:
            raise HTTPException(status_code=422, detail="Cada comprador requiere id_cliente o cliente_nuevo")
        if any(c["id_cliente"] == cliente.id for c in compradores_aud):
            raise HTTPException(status_code=422, detail="Un mismo cliente no puede figurar dos veces como comprador")
        rol_valor = getattr(item.rol, "value", item.rol)
        db.add(m.VentaCliente(id_venta=venta.id, id_cliente=cliente.id, rol=item.rol))
        compradores_aud.append({
            "id_cliente": cliente.id,
            "nombre": svc._nombre_cliente(cliente),
            "documento": svc._documento_cliente(cliente),
            "rol": rol_valor,
            "cliente_nuevo": creado_nuevo,
        })

    db.flush()

    # Auditoría: quién separó vs. quién(es) compran
    if sep:
        ids_finales = [c["id_cliente"] for c in compradores_aud]
        id_titular = next(c["id_cliente"] for c in compradores_aud if c["rol"] == "titular")
        cli_sep = sep.cliente
        datos_comp = {
            "id_venta": venta.id,
            "cliente_que_separo": {
                "id_cliente": sep.id_cliente,
                "nombre": svc._nombre_cliente(cli_sep) if cli_sep else None,
                "documento": svc._documento_cliente(cli_sep) if cli_sep else None,
            },
            "separante_es_comprador": sep.id_cliente in ids_finales,
            "titular_distinto_al_separante": id_titular != sep.id_cliente,
            "compradores": compradores_aud,
        }
        aud.registrar(db, usuario, "venta", venta.id, "definir_compradores", datos_comp)
        if datos_comp["titular_distinto_al_separante"] or not datos_comp["separante_es_comprador"]:
            aud.registrar(db, usuario, "separacion", sep.id, "venta_con_otro_titular", datos_comp)
    else:
        aud.registrar(db, usuario, "venta", venta.id, "definir_compradores", {
            "id_venta": venta.id, "directa": True, "compradores": compradores_aud,
        })

    venta_completa = svc.cargar_venta(db, venta.id, usuario)
    contrato = svc.generar_contrato_desde_venta(db, venta_completa, usuario)
    db.commit()

    venta_completa = svc.cargar_venta(db, venta.id, usuario)
    await _emitir_contrato_creado(db, contrato.id, venta_completa, usuario)
    return venta_completa


def _cargar_autorizacion(db: Session, usuario: m.Usuario, id_autorizacion: int) -> m.AutorizacionVenta:
    aut = (
        db.query(m.AutorizacionVenta)
        .options(joinedload(m.AutorizacionVenta.solicitante), joinedload(m.AutorizacionVenta.resolutor))
        .filter(m.AutorizacionVenta.id == id_autorizacion, m.AutorizacionVenta.id_empresa == usuario.id_empresa)
        .first()
    )
    if not aut:
        raise HTTPException(status_code=404, detail="Autorización no encontrada")
    svc.validar_acceso_proyecto(db, usuario, aut.id_proyecto)
    return aut


# ------------------------------------------------------- evaluar / crear ----

@router.post("/evaluar/{id_separacion}", response_model=s.EvaluacionVentaOut)
def evaluar_venta(
    id_separacion: int,
    payload: s.VentaCreate,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    """Vista previa: reglas incumplidas, cuotas, interés y cuota estimada. No guarda nada."""
    sep = _separacion_convertida(db, usuario, id_separacion)
    return s.EvaluacionVentaOut(**_evaluar(sep, payload))


@router.post("/desde-separacion/{id_separacion}", response_model=s.VentaOut, status_code=status.HTTP_201_CREATED)
async def crear_venta_desde_separacion(
    id_separacion: int,
    payload: s.VentaCreate,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    sep = _separacion_convertida(db, usuario, id_separacion)
    evaluacion = _evaluar(sep, payload)
    omitir_reglas = _puede_omitir_reglas(db, usuario, id_separacion=sep.id)
    if evaluacion["motivos"] and not omitir_reglas:
        detalle = "; ".join(mo["mensaje"] for mo in evaluacion["motivos"])
        raise HTTPException(status_code=409, detail=f"Estas condiciones requieren autorización de gerencia: {detalle}")

    venta = await _crear_venta(db, usuario, sep, sep.lote, payload)
    if evaluacion["motivos"] and omitir_reglas:
        aud.registrar(
            db, usuario, "venta", venta.id, "crear_historica",
            {"reglas_omitidas": [mo["mensaje"] for mo in evaluacion["motivos"]]},
        )
        db.commit()
    return s.VentaOut.desde_venta(venta)


# ------------------------------------------------------------ venta directa --

@router.post("/directa/evaluar", response_model=s.EvaluacionVentaOut)
def evaluar_venta_directa(
    payload: s.VentaCreate,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    lote = _lote_para_venta_directa(db, usuario, payload.id_lote)
    return s.EvaluacionVentaOut(**_evaluar_lote(lote, None, payload))


@router.post("/directa", response_model=s.VentaOut, status_code=status.HTTP_201_CREATED)
async def crear_venta_directa(
    payload: s.VentaCreate,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    lote = _lote_para_venta_directa(db, usuario, payload.id_lote)
    evaluacion = _evaluar_lote(lote, None, payload)
    omitir_reglas = _puede_omitir_reglas(db, usuario, id_lote=lote.id)
    if evaluacion["motivos"] and not omitir_reglas:
        detalle = "; ".join(mo["mensaje"] for mo in evaluacion["motivos"])
        raise HTTPException(status_code=409, detail=f"Estas condiciones requieren autorización de gerencia: {detalle}")

    venta = await _crear_venta(db, usuario, None, lote, payload)
    datos_aud = {"directa": True, "id_lote": lote.id, "precio_total": str(payload.precio_total)}
    if evaluacion["motivos"] and omitir_reglas:
        datos_aud["reglas_omitidas"] = [mo["mensaje"] for mo in evaluacion["motivos"]]
    aud.registrar(db, usuario, "venta", venta.id, "crear", datos_aud)
    db.commit()
    return s.VentaOut.desde_venta(venta)


@router.post("/directa/solicitar-autorizacion", response_model=s.AutorizacionVentaOut, status_code=status.HTTP_201_CREATED)
async def solicitar_autorizacion_directa(
    payload: s.VentaCreate,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    lote = _lote_para_venta_directa(db, usuario, payload.id_lote)
    evaluacion = _evaluar_lote(lote, None, payload)
    if not evaluacion["motivos"]:
        raise HTTPException(status_code=422, detail="Estas condiciones no requieren autorización: crea la venta directamente")

    pendiente = db.query(m.AutorizacionVenta).filter(
        m.AutorizacionVenta.id_lote == lote.id,
        m.AutorizacionVenta.id_separacion.is_(None),
        m.AutorizacionVenta.estado == "pendiente",
    ).first()
    if pendiente:
        raise HTTPException(status_code=409, detail="Ya hay una solicitud de autorización pendiente para este lote")

    aut = m.AutorizacionVenta(
        id_empresa=usuario.id_empresa,
        id_proyecto=lote.id_proyecto,
        id_separacion=None,
        id_lote=lote.id,
        solicitado_por=usuario.id,
        estado="pendiente",
        motivos=evaluacion["motivos"],
        propuesta=payload.model_dump(mode="json"),
    )
    db.add(aut)
    db.flush()
    _auditar_autorizacion(db, usuario, aut, "solicitar_autorizacion")

    destinatarios = sep_svc.usuarios_por_roles(
        db, usuario.id_empresa, lote.id_proyecto, ["gerencia", "admin"], excluir_id=usuario.id
    )
    notifs = sep_svc.crear_notificaciones(
        db, usuario.id_empresa, destinatarios,
        "autorizacion_pendiente",
        "Autorización de venta por aprobar",
        f"{usuario.nombre} solicita autorización para una venta directa del lote {lote.codigo}: "
        + "; ".join(mo["mensaje"] for mo in evaluacion["motivos"]),
        {"id_lote": lote.id, "id_proyecto": lote.id_proyecto, "id_autorizacion": aut.id},
    )
    db.commit()

    await notificar_usuarios(sep_svc.notificaciones_a_dict(notifs))
    return s.AutorizacionVentaOut.desde_autorizacion(_cargar_autorizacion(db, usuario, aut.id))


@router.get("/autorizaciones-directas", response_model=list[s.AutorizacionVentaOut])
def listar_autorizaciones_directas(
    id_lote: int,
    usuario: m.Usuario = Depends(require_permiso("ver_ventas")),
    db: Session = Depends(get_db),
):
    lote = db.query(m.Lote).filter(m.Lote.id == id_lote).first()
    if not lote:
        raise HTTPException(status_code=404, detail="Lote no encontrado")
    svc.validar_acceso_proyecto(db, usuario, lote.id_proyecto)
    lista = (
        db.query(m.AutorizacionVenta)
        .options(joinedload(m.AutorizacionVenta.solicitante), joinedload(m.AutorizacionVenta.resolutor))
        .filter(
            m.AutorizacionVenta.id_lote == id_lote,
            m.AutorizacionVenta.id_separacion.is_(None),
            m.AutorizacionVenta.id_empresa == usuario.id_empresa,
        )
        .order_by(m.AutorizacionVenta.created_at.desc())
        .all()
    )
    return [s.AutorizacionVentaOut.desde_autorizacion(a) for a in lista]


# ---------------------------------------------------------- autorizaciones --

@router.post("/solicitar-autorizacion/{id_separacion}", response_model=s.AutorizacionVentaOut, status_code=status.HTTP_201_CREATED)
async def solicitar_autorizacion(
    id_separacion: int,
    payload: s.VentaCreate,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    sep = _separacion_convertida(db, usuario, id_separacion)
    if db.query(m.Venta).filter(m.Venta.id_separacion == sep.id).first():
        raise HTTPException(status_code=409, detail="Esta separación ya tiene una venta iniciada")

    evaluacion = _evaluar(sep, payload)
    if not evaluacion["motivos"]:
        raise HTTPException(status_code=422, detail="Estas condiciones no requieren autorización: inicia la venta directamente")

    pendiente = db.query(m.AutorizacionVenta).filter(
        m.AutorizacionVenta.id_separacion == sep.id, m.AutorizacionVenta.estado == "pendiente"
    ).first()
    if pendiente:
        raise HTTPException(status_code=409, detail="Ya hay una solicitud de autorización pendiente para esta separación")

    aut = m.AutorizacionVenta(
        id_empresa=usuario.id_empresa,
        id_proyecto=sep.id_proyecto,
        id_separacion=sep.id,
        solicitado_por=usuario.id,
        estado="pendiente",
        motivos=evaluacion["motivos"],
        propuesta=payload.model_dump(mode="json"),
    )
    db.add(aut)
    db.flush()
    _auditar_autorizacion(db, usuario, aut, "solicitar_autorizacion")

    destinatarios = sep_svc.usuarios_por_roles(
        db, usuario.id_empresa, sep.id_proyecto, ["gerencia", "admin"], excluir_id=usuario.id
    )
    notifs = sep_svc.crear_notificaciones(
        db, usuario.id_empresa, destinatarios,
        "autorizacion_pendiente",
        "Autorización de venta por aprobar",
        f"{usuario.nombre} solicita autorización para el lote {sep.lote.codigo}: "
        + "; ".join(mo["mensaje"] for mo in evaluacion["motivos"]),
        {"id_separacion": sep.id, "id_proyecto": sep.id_proyecto, "id_autorizacion": aut.id},
    )
    db.commit()

    await notificar_venta("autorizacion:actualizada", {"id_separacion": sep.id, "estado": "pendiente"}, id_proyecto=sep.id_proyecto)
    await notificar_usuarios(sep_svc.notificaciones_a_dict(notifs))
    return s.AutorizacionVentaOut.desde_autorizacion(_cargar_autorizacion(db, usuario, aut.id))


@router.get("/autorizaciones", response_model=list[s.AutorizacionVentaOut])
def listar_autorizaciones(
    id_separacion: int,
    usuario: m.Usuario = Depends(require_permiso("ver_ventas")),
    db: Session = Depends(get_db),
):
    sep_svc.cargar_separacion(db, id_separacion, usuario)  # valida acceso
    lista = (
        db.query(m.AutorizacionVenta)
        .options(joinedload(m.AutorizacionVenta.solicitante), joinedload(m.AutorizacionVenta.resolutor))
        .filter(m.AutorizacionVenta.id_separacion == id_separacion, m.AutorizacionVenta.id_empresa == usuario.id_empresa)
        .order_by(m.AutorizacionVenta.created_at.desc())
        .all()
    )
    return [s.AutorizacionVentaOut.desde_autorizacion(a) for a in lista]



def _venta_activa(db: Session, id_empresa: int, id_lote: int | None) -> int | None:
    if not id_lote:
        return None
    fila = db.query(m.Venta.id).filter(
        m.Venta.id_lote == id_lote,
        m.Venta.id_empresa == id_empresa,
        m.Venta.estado.notin_([m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada]),
    ).order_by(m.Venta.id.desc()).first()
    return fila[0] if fila else None


@router.get("/autorizaciones-abiertas")
def listar_autorizaciones_abiertas(
    usuario: m.Usuario = Depends(require_permiso("ver_ventas")),
    db: Session = Depends(get_db),
):
    """Solicitudes de venta directa que aún no terminaron en venta (la más reciente de cada lote)."""
    consulta = (
        db.query(m.AutorizacionVenta)
        .options(joinedload(m.AutorizacionVenta.solicitante))
        .filter(m.AutorizacionVenta.id_empresa == usuario.id_empresa, m.AutorizacionVenta.id_separacion.is_(None))
    )
    if not tiene_permiso(db, usuario, "aprobar_autorizacion"):
        consulta = consulta.filter(m.AutorizacionVenta.solicitado_por == usuario.id)
    ids_proyectos = get_ids_proyectos_usuario(db, usuario)

    vistos, salida = set(), []
    for aut in consulta.order_by(m.AutorizacionVenta.created_at.desc(), m.AutorizacionVenta.id.desc()).all():
        if aut.id_lote in vistos:
            continue
        vistos.add(aut.id_lote)
        if aut.estado == "usada" or (ids_proyectos is not None and aut.id_proyecto not in ids_proyectos):
            continue
        if _venta_activa(db, usuario.id_empresa, aut.id_lote):
            continue
        salida.append({
            "id": aut.id,
            "estado": aut.estado,
            "lote_codigo": _codigo_lote_aut(db, aut, None),
            "solicitante": aut.solicitante.nombre if aut.solicitante else "",
            "precio_total": (aut.propuesta or {}).get("precio_total"),
        })
    return salida


@router.get("/autorizaciones/{id_autorizacion}")
def obtener_autorizacion(
    id_autorizacion: int,
    usuario: m.Usuario = Depends(require_permiso("ver_ventas")),
    db: Session = Depends(get_db),
):
    """Detalle de una solicitud, para revisar, corregir o crear la venta."""
    aut = _cargar_autorizacion(db, usuario, id_autorizacion)
    sep = (
        db.query(m.Separacion).filter(m.Separacion.id == aut.id_separacion).first()
        if aut.id_separacion else None
    )
    id_lote = sep.id_lote if sep else aut.id_lote
    lote = db.query(m.Lote).filter(m.Lote.id == id_lote).first() if id_lote else None
    propuesta = aut.propuesta or {}

    compradores = []
    for item in propuesta.get("clientes") or []:
        cliente = db.query(m.Cliente).filter(
            m.Cliente.id == item.get("id_cliente"), m.Cliente.id_empresa == usuario.id_empresa
        ).first()
        if cliente:
            compradores.append({
                "nombre": svc._nombre_cliente(cliente),
                "documento": svc._documento_cliente(cliente),
                "rol": item.get("rol"),
            })

    filtro = (
        m.AutorizacionVenta.id_separacion == aut.id_separacion if aut.id_separacion
        else (m.AutorizacionVenta.id_lote == aut.id_lote) & m.AutorizacionVenta.id_separacion.is_(None)
    )
    reciente = (
        db.query(m.AutorizacionVenta.id)
        .filter(m.AutorizacionVenta.id_empresa == usuario.id_empresa, filtro)
        .order_by(m.AutorizacionVenta.created_at.desc(), m.AutorizacionVenta.id.desc())
        .first()
    )

    return {
        "id": aut.id,
        "estado": aut.estado,
        "respuesta": aut.respuesta,
        "motivos": aut.motivos or [],
        "propuesta": propuesta,
        "id_separacion": aut.id_separacion,
        "id_venta": aut.id_venta,
        "id_venta_lote": _venta_activa(db, usuario.id_empresa, id_lote),
        "id_reciente": reciente[0] if reciente else aut.id,
        "id_proyecto": aut.id_proyecto,
        "id_lote": id_lote,
        "lote_codigo": lote.codigo if lote else "",
        "solicitante": aut.solicitante.nombre if aut.solicitante else "",
        "compradores": compradores,
        "puede_crear": aut.solicitado_por == usuario.id or tiene_permiso(db, usuario, "aprobar_autorizacion"),
    }

@router.post("/autorizaciones/{id_autorizacion}/resolver", response_model=s.AutorizacionVentaOut)
async def resolver_autorizacion(
    id_autorizacion: int,
    payload: s.AutorizacionResolver,
    usuario: m.Usuario = Depends(require_permiso("aprobar_autorizacion")),
    db: Session = Depends(get_db),
):
    aut = _cargar_autorizacion(db, usuario, id_autorizacion)
    if aut.estado != "pendiente":
        raise HTTPException(status_code=409, detail="Esta solicitud ya fue resuelta")
    if not aut.id_separacion and _venta_activa(db, usuario.id_empresa, aut.id_lote):
        raise HTTPException(status_code=409, detail="El lote ya tiene una venta registrada")

    aut.estado = "aprobada" if payload.aprobar else "rechazada"
    aut.respuesta = (payload.respuesta or "").strip() or None
    aut.resuelto_por = usuario.id
    aut.resuelto_at = sep_svc.ahora_utc()
    _auditar_autorizacion(
        db, usuario, aut,
        "aprobar_autorizacion" if payload.aprobar else "rechazar_autorizacion",
        {"respuesta": aut.respuesta},
    )

    sep = db.query(m.Separacion).options(joinedload(m.Separacion.lote)).filter(m.Separacion.id == aut.id_separacion).first()
    notifs = sep_svc.crear_notificaciones(
        db, usuario.id_empresa, sep_svc.unicos([aut.solicitante], excluir_id=usuario.id),
        "autorizacion_resuelta",
        "Autorización aprobada" if payload.aprobar else "Autorización rechazada",
        f"Lote {_codigo_lote_aut(db, aut, sep)}"
        + (f": {aut.respuesta}" if aut.respuesta else (". Ya puedes crear la venta." if payload.aprobar else ".")),
        {
            "id_separacion": aut.id_separacion, "id_lote": aut.id_lote,
            "id_proyecto": aut.id_proyecto, "id_autorizacion": aut.id,
        },
    )
    db.commit()

    await notificar_venta("autorizacion:actualizada", {"id_separacion": aut.id_separacion, "estado": aut.estado}, id_proyecto=aut.id_proyecto)
    await notificar_usuarios(sep_svc.notificaciones_a_dict(notifs))
    return s.AutorizacionVentaOut.desde_autorizacion(_cargar_autorizacion(db, usuario, id_autorizacion))


@router.post("/autorizaciones/{id_autorizacion}/crear-venta", response_model=s.VentaOut, status_code=status.HTTP_201_CREATED)
async def crear_venta_autorizada(
    id_autorizacion: int,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    """Crea la venta con EXACTAMENTE las condiciones que gerencia aprobó."""
    aut = _cargar_autorizacion(db, usuario, id_autorizacion)
    if aut.estado != "aprobada":
        raise HTTPException(status_code=409, detail="Esta autorización no está aprobada o ya fue utilizada")
    if aut.solicitado_por != usuario.id and not tiene_permiso(db, usuario, "aprobar_autorizacion"):
        raise HTTPException(status_code=403, detail="Solo quien solicitó la autorización puede crear la venta")

    if aut.id_separacion:
        sep = _separacion_convertida(db, usuario, aut.id_separacion)
        lote = sep.lote
    else:
        sep = None
        lote = _lote_para_venta_directa(db, usuario, aut.id_lote)
    venta = await _crear_venta(db, usuario, sep, lote, s.VentaCreate(**aut.propuesta))
    if sep is None:
        aud.registrar(db, usuario, "venta", venta.id, "crear", {"directa": True, "con_autorizacion": aut.id, "id_lote": lote.id})

    aut.estado = "usada"
    aut.id_venta = venta.id
    _auditar_autorizacion(db, usuario, aut, "usar_autorizacion", {"id_venta": venta.id})
    db.commit()
    return s.VentaOut.desde_venta(venta)


# ---------------------------------------------------------- desistimiento --

@router.post("/{id_venta}/desistir", response_model=s.VentaOut)
async def desistir_venta(
    id_venta: int,
    payload: s.VentaDesistir,
    usuario: m.Usuario = Depends(require_permiso("aprobar_autorizacion")),
    db: Session = Depends(get_db),
):
    """El cliente desiste de la venta: cancela la venta, anula contrato y separación y libera el lote.
    Solo si ningún pago pasó la validación de Caja."""
    venta = svc.cargar_venta(db, id_venta, usuario)
    cerradas = (
        m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada,
        m.EstadoVentaEnum.escriturada, m.EstadoVentaEnum.finalizada,
    )
    if venta.estado in cerradas:
        raise HTTPException(status_code=409, detail="Esta venta ya está cerrada y no se puede desistir")
    motivo = (payload.motivo or "").strip()
    if not motivo:
        raise HTTPException(status_code=422, detail="Indica el motivo del desistimiento")

    contrato = db.query(m.Contrato).filter(m.Contrato.id == venta.id_contrato).first() if venta.id_contrato else None
    pagos = db.query(m.Pago).filter(m.Pago.id_contrato == contrato.id).all() if contrato else []

    if not dev_venta.resumen_devoluciones(db, venta)["puede_desistir"]:
        raise HTTPException(
            status_code=409,
            detail="Faltan devoluciones por completar. No se puede desistir todavía.",
        )
    if venta.documento_firmado_url:
        if not payload.anulacion_url:
            raise HTTPException(status_code=422, detail="Sube el archivo de anulación del contrato")
        venta.anulacion_url = payload.anulacion_url

    estado_previo = venta.estado.value
    ids_pagos_anulados = []
    for p in pagos:
        if p.estado in ("pendiente_caja", "rechazado", "validado"):
            p.estado = "anulado"
            p.motivo_rechazo = f"Venta desistida: {motivo}"[:300]
            ids_pagos_anulados.append(p.id)

    if contrato:
        contrato.estado = m.EstadoContratoEnum.anulado
    venta.estado = m.EstadoVentaEnum.cancelada
    venta.motivo_desistimiento = motivo[:300]
    venta.fecha_desistimiento = sep_svc.ahora_utc()
    venta.desistido_por = usuario.id

    sep = None
    if venta.id_separacion:
        sep = db.query(m.Separacion).filter(m.Separacion.id == venta.id_separacion).first()
        if sep and sep.estado != m.EstadoSeparacionEnum.anulada:
            sep.estado = m.EstadoSeparacionEnum.anulada

    lote = db.query(m.Lote).filter(m.Lote.id == venta.id_lote).with_for_update().first()
    cambio_lote = False
    if lote and lote.estado != m.EstadoLoteEnum.libre:
        cambio_lote = sep_svc.cambiar_estado_lote(
            db, lote, m.EstadoLoteEnum.libre, usuario, f"Desistimiento de la venta #{venta.id}"
        )

    aud.registrar(
        db, usuario, "venta", venta.id, "desistir",
        {
            "motivo": motivo, "estado_previo": estado_previo, "id_contrato": venta.id_contrato,
            "id_separacion": venta.id_separacion, "pagos_anulados": ids_pagos_anulados,
            "lote_liberado": cambio_lote,
        },
    )

    ejecutivo = contrato.registrador if contrato else (sep.ejecutivo if sep else None)
    destinatarios = sep_svc.unicos(
        [ejecutivo] + sep_svc.usuarios_por_roles(
            db, venta.id_empresa, venta.id_proyecto, ["caja", "cobranza", "legal", "gerencia", "admin"]
        ),
        excluir_id=usuario.id,
    )
    codigo = lote.codigo if lote else ""
    notifs = sep_svc.crear_notificaciones(
        db, venta.id_empresa, destinatarios,
        "venta_desistida",
        "Venta desistida",
        f"Lote {codigo}: {usuario.nombre} registró el desistimiento. Motivo: {motivo}",
        {"id_venta": venta.id, "id_proyecto": venta.id_proyecto, "id_lote": venta.id_lote},
    )
    db.commit()

    venta_completa = svc.cargar_venta(db, id_venta, usuario)
    await notificar_venta("venta:actualizada", _resumen_socket(venta_completa), id_proyecto=venta.id_proyecto)
    await notificar_usuarios(sep_svc.notificaciones_a_dict(notifs))
    if sep:
        await notificar_separacion("separacion:actualizada", sep_svc.resumen_socket(sep), venta.id_proyecto, [])
    if ids_pagos_anulados and contrato:
        await notificar_pago(
            "pago:actualizado",
            {"id_contrato": contrato.id, "estado": "anulado", "numero_contrato": contrato.numero_contrato},
            venta.id_proyecto, [],
        )
    if cambio_lote:
        await notificar_cambio_estado_lote(
            sep_svc.lote_out_dict(db, venta.id_lote), id_proyecto=venta.id_proyecto, id_empresa=usuario.id_empresa
        )
    return s.VentaOut.desde_venta(venta_completa)

# ------------------------------------------------------ intercambio de lotes --

@router.post("/intercambiar-lotes", response_model=s.IntercambioLotesOut)
async def intercambiar_lotes(
    payload: s.VentaIntercambioLotes,
    usuario: m.Usuario = Depends(require_permiso("aprobar_autorizacion")),
    db: Session = Depends(get_db),
):
    """Intercambia los lotes de dos ventas. Cada venta conserva su precio, cronograma y pagos."""
    if payload.id_venta_a == payload.id_venta_b:
        raise HTTPException(status_code=422, detail="Elige dos ventas distintas")
    motivo = payload.motivo.strip()

    va = svc.cargar_venta(db, payload.id_venta_a, usuario)
    vb = svc.cargar_venta(db, payload.id_venta_b, usuario)
    if va.id_proyecto != vb.id_proyecto:
        raise HTTPException(status_code=409, detail="Las dos ventas deben ser del mismo proyecto")

    cerradas = (
        m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada,
        m.EstadoVentaEnum.escriturada, m.EstadoVentaEnum.finalizada,
    )
    for v in (va, vb):
        if v.estado in cerradas:
            raise HTTPException(status_code=409, detail=f"La venta #{v.id} está cerrada y no admite cambio de lote")
        if v.documento_firmado_url:
            raise HTTPException(
                status_code=409,
                detail=f"La venta #{v.id} ya tiene el documento firmado con el lote original: se necesita una adenda firmada, no se puede intercambiar desde aquí.",
            )
        if not v.id_contrato:
            raise HTTPException(status_code=409, detail=f"La venta #{v.id} aún no tiene contrato registrado")

    # Bloqueo de lotes en orden de id para evitar deadlocks
    db.query(m.Lote).filter(m.Lote.id.in_([va.id_lote, vb.id_lote])).order_by(m.Lote.id).with_for_update().all()

    ca = db.query(m.Contrato).filter(m.Contrato.id == va.id_contrato).first()
    cb = db.query(m.Contrato).filter(m.Contrato.id == vb.id_contrato).first()
    if not ca or not cb or ca.id_lote != va.id_lote or cb.id_lote != vb.id_lote:
        raise HTTPException(status_code=409, detail="El lote del contrato no coincide con el de la venta: revisa los datos antes de intercambiar")

    lote_a_id, lote_b_id = va.id_lote, vb.id_lote
    lote_a = db.query(m.Lote).filter(m.Lote.id == lote_a_id).first()
    lote_b = db.query(m.Lote).filter(m.Lote.id == lote_b_id).first()
    cod_a, cod_b = lote_a.codigo, lote_b.codigo

    # Intercambio en venta, contrato y separación de origen
    va.id_lote, vb.id_lote = lote_b_id, lote_a_id
    ca.id_lote, cb.id_lote = lote_b_id, lote_a_id
    for v, nuevo in ((va, lote_b_id), (vb, lote_a_id)):
        if v.id_separacion:
            sep_v = db.query(m.Separacion).filter(m.Separacion.id == v.id_separacion).first()
            if sep_v:
                sep_v.id_lote = nuevo

    # El documento generado (sin firmar) nombra el lote anterior: hay que regenerarlo
    docs_reiniciados = []
    for v in (va, vb):
        if v.documento_generado_url:
            docs_reiniciados.append(v.id)
            v.documento_generado_url = None
            v.estado = m.EstadoVentaEnum.iniciada

    # Trazabilidad en el historial de cada lote
    for lote_obj, v_nueva, v_vieja in ((lote_a, vb, va), (lote_b, va, vb)):
        db.add(m.LoteEstadoHistorial(
            id_lote=lote_obj.id, estado_anterior=lote_obj.estado, estado_nuevo=lote_obj.estado,
            id_usuario=usuario.id,
            observacion=f"Intercambio de lote: venta #{v_vieja.id} -> venta #{v_nueva.id}. {motivo}"[:300],
        ))

    base = {
        "motivo": motivo, "lote_a": cod_a, "lote_b": cod_b,
        "id_venta_a": va.id, "id_venta_b": vb.id, "documentos_reiniciados": docs_reiniciados,
    }
    aud.registrar(db, usuario, "venta", va.id, "intercambiar_lotes", {**base, "lote_anterior": cod_a, "lote_nuevo": cod_b})
    aud.registrar(db, usuario, "venta", vb.id, "intercambiar_lotes", {**base, "lote_anterior": cod_b, "lote_nuevo": cod_a})

    ejecutivos = [ca.registrador, cb.registrador]
    destinatarios = sep_svc.unicos(
        ejecutivos + sep_svc.usuarios_por_roles(
            db, va.id_empresa, va.id_proyecto, ["caja", "cobranza", "legal", "gerencia", "admin"]
        ),
        excluir_id=usuario.id,
    )
    notifs = sep_svc.crear_notificaciones(
        db, va.id_empresa, destinatarios,
        "venta_lotes_intercambiados",
        "Intercambio de lotes",
        f"{usuario.nombre} intercambió el lote {cod_a} (venta #{va.id}) con el lote {cod_b} (venta #{vb.id}). Motivo: {motivo}",
        {"id_venta": va.id, "id_venta_b": vb.id, "id_proyecto": va.id_proyecto},
    )
    db.commit()

    venta_a = svc.cargar_venta(db, payload.id_venta_a, usuario)
    venta_b = svc.cargar_venta(db, payload.id_venta_b, usuario)
    await notificar_venta("venta:actualizada", _resumen_socket(venta_a), id_proyecto=venta_a.id_proyecto)
    await notificar_venta("venta:actualizada", _resumen_socket(venta_b), id_proyecto=venta_b.id_proyecto)
    await notificar_usuarios(sep_svc.notificaciones_a_dict(notifs))
    return s.IntercambioLotesOut(venta_a=s.VentaOut.desde_venta(venta_a), venta_b=s.VentaOut.desde_venta(venta_b))


# ------------------------------------------------------------ compradores --
def _exigir_compradores_editables(venta: m.Venta):
    if venta.estado in (
        m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada,
        m.EstadoVentaEnum.escriturada, m.EstadoVentaEnum.finalizada,
    ) or venta.documento_firmado_url:
        raise HTTPException(
            status_code=409,
            detail="La venta ya tiene el documento firmado o está cerrada: no se pueden modificar los compradores.",
        )


@router.post("/{id_venta}/compradores", response_model=s.VentaOut)
async def agregar_comprador(
    id_venta: int,
    payload: s.VentaCompradorIn,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    venta = svc.cargar_venta(db, id_venta, usuario)
    if venta.estado in (
        m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada, m.EstadoVentaEnum.finalizada,
    ):
        raise HTTPException(status_code=409, detail="La venta está cerrada: no se pueden agregar compradores.")
    if venta.estado == m.EstadoVentaEnum.escriturada and not tiene_permiso(db, usuario, "modificar_venta_firmada"):
        raise HTTPException(status_code=403, detail="La venta ya está escriturada: no tienes permiso para agregar compradores.")
    despues_de_firma = bool(venta.documento_firmado_url) or venta.estado == m.EstadoVentaEnum.escriturada
    motivo = (payload.motivo or "").strip()
    if despues_de_firma and len(motivo) < 5:
        raise HTTPException(
            status_code=422,
            detail="El documento ya está firmado: indica el motivo (por ejemplo, 'adenda firmada el dd/mm') para agregar al comprador.",
        )
    if payload.rol == m.RolClienteContratoEnum.titular:
        raise HTTPException(status_code=422, detail="Solo se puede agregar cónyuge o copropietario")
    if len(venta.clientes_rel) >= 4:
        raise HTTPException(status_code=422, detail="Una venta admite como máximo 4 compradores")
    if any(vc.id_cliente == payload.id_cliente for vc in venta.clientes_rel):
        raise HTTPException(status_code=409, detail="Ese cliente ya es comprador de esta venta")
    cliente = db.query(m.Cliente).filter(
        m.Cliente.id == payload.id_cliente, m.Cliente.id_empresa == usuario.id_empresa
    ).first()
    if not cliente:
        raise HTTPException(status_code=404, detail="Cliente no encontrado")

    db.add(m.VentaCliente(id_venta=venta.id, id_cliente=cliente.id, rol=payload.rol))
    if venta.id_contrato:
        existe = db.query(m.ContratoCliente).filter(
            m.ContratoCliente.id_contrato == venta.id_contrato, m.ContratoCliente.id_cliente == cliente.id
        ).first()
        if not existe:
            db.add(m.ContratoCliente(id_contrato=venta.id_contrato, id_cliente=cliente.id, rol=payload.rol))
    # El documento generado (sin firmar) no incluye al nuevo comprador: hay que regenerarlo
    doc_reiniciado = False
    if venta.documento_generado_url and not venta.documento_firmado_url:
        venta.documento_generado_url = None
        if venta.estado == m.EstadoVentaEnum.documento_generado:
            venta.estado = m.EstadoVentaEnum.iniciada
        doc_reiniciado = True

    aud.registrar(
        db, usuario, "venta", venta.id, "agregar_comprador",
        {
            "id_cliente": cliente.id, "rol": payload.rol.value,
            "documento_ya_generado": doc_reiniciado,
            "documento_reiniciado": doc_reiniciado,
            "despues_de_firma": despues_de_firma, "motivo": motivo or None,
        },
    )
    db.commit()

    venta_completa = svc.cargar_venta(db, id_venta, usuario)
    await notificar_venta("venta:actualizada", _resumen_socket(venta_completa), id_proyecto=venta.id_proyecto)
    return s.VentaOut.desde_venta(venta_completa)


@router.delete("/{id_venta}/compradores/{id_cliente}", response_model=s.VentaOut)
async def quitar_comprador(
    id_venta: int,
    id_cliente: int,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    venta = svc.cargar_venta(db, id_venta, usuario)
    _exigir_compradores_editables(venta)
    vc = next((x for x in venta.clientes_rel if x.id_cliente == id_cliente), None)
    if not vc:
        raise HTTPException(status_code=404, detail="Ese cliente no es comprador de esta venta")
    if vc.rol == m.RolClienteContratoEnum.titular:
        raise HTTPException(status_code=409, detail="No se puede quitar al titular. Usa «Cambiar titular» para reemplazarlo.")

    db.delete(vc)
    if venta.id_contrato:
        db.query(m.ContratoCliente).filter(
            m.ContratoCliente.id_contrato == venta.id_contrato, m.ContratoCliente.id_cliente == id_cliente
        ).delete(synchronize_session=False)
    # El documento generado (sin firmar) aún nombra al comprador quitado: hay que regenerarlo
    doc_reiniciado = False
    if venta.documento_generado_url and not venta.documento_firmado_url:
        venta.documento_generado_url = None
        if venta.estado == m.EstadoVentaEnum.documento_generado:
            venta.estado = m.EstadoVentaEnum.iniciada
        doc_reiniciado = True

    aud.registrar(
        db, usuario, "venta", venta.id, "quitar_comprador",
        {"id_cliente": id_cliente, "rol": vc.rol.value, "documento_reiniciado": doc_reiniciado},
    )
    db.commit()

    venta_completa = svc.cargar_venta(db, id_venta, usuario)
    await notificar_venta("venta:actualizada", _resumen_socket(venta_completa), id_proyecto=venta.id_proyecto)
    return s.VentaOut.desde_venta(venta_completa)


# ------------------------------------------------------------ cambio de titular --

class CambioTitularIn(BaseModel):
    id_cliente_nuevo: int
    motivo: str
    titular_anterior: str = "quitar"   # quitar | copropietario | conyuge


@router.post("/{id_venta}/cambiar-titular", response_model=s.VentaOut)
async def cambiar_titular(
    id_venta: int,
    payload: CambioTitularIn,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    """Reemplaza al titular de la venta (ej.: separó una persona, compra su empresa).
    El titular anterior se quita o queda como copropietario/cónyuge. Todo queda en auditoría."""
    venta = svc.cargar_venta(db, id_venta, usuario)
    if venta.estado in (m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada, m.EstadoVentaEnum.finalizada):
        raise HTTPException(status_code=409, detail="La venta está cerrada: no se puede cambiar el titular.")
    despues_de_firma = bool(venta.documento_firmado_url) or venta.estado == m.EstadoVentaEnum.escriturada
    if despues_de_firma and not tiene_permiso(db, usuario, "modificar_venta_firmada"):
        raise HTTPException(
            status_code=403,
            detail="El documento ya está firmado: no tienes permiso para cambiar el titular (requiere adenda).",
        )
    motivo = (payload.motivo or "").strip()
    if len(motivo) < 5:
        raise HTTPException(status_code=422, detail="Indica el motivo del cambio de titular")
    if payload.titular_anterior not in ("quitar", "copropietario", "conyuge"):
        raise HTTPException(status_code=422, detail="titular_anterior debe ser quitar, copropietario o conyuge")
    quitar = payload.titular_anterior == "quitar"

    titular = next((x for x in venta.clientes_rel if x.rol == m.RolClienteContratoEnum.titular), None)
    if not titular:
        raise HTTPException(status_code=409, detail="La venta no tiene titular registrado")
    if titular.id_cliente == payload.id_cliente_nuevo:
        raise HTTPException(status_code=409, detail="Ese cliente ya es el titular de la venta")

    nuevo = db.query(m.Cliente).filter(
        m.Cliente.id == payload.id_cliente_nuevo, m.Cliente.id_empresa == usuario.id_empresa
    ).first()
    if not nuevo:
        raise HTTPException(status_code=404, detail="Cliente no encontrado")

    existente = next((x for x in venta.clientes_rel if x.id_cliente == nuevo.id), None)
    total_final = len(venta.clientes_rel) + (0 if existente else 1) - (1 if quitar else 0)
    if total_final > 4:
        raise HTTPException(status_code=422, detail="Una venta admite como máximo 4 compradores")

    id_ant = titular.id_cliente
    cli_ant = titular.cliente
    nombre_ant = svc._nombre_cliente(cli_ant) if cli_ant else None
    documento_ant = svc._documento_cliente(cli_ant) if cli_ant else None
    rol_ant = None if quitar else m.RolClienteContratoEnum(payload.titular_anterior)
    rol_tit = m.RolClienteContratoEnum.titular

    # --- venta ---
    if quitar:
        db.delete(titular)
    else:
        titular.rol = rol_ant
    if existente:
        existente.rol = rol_tit
    else:
        db.add(m.VentaCliente(id_venta=venta.id, id_cliente=nuevo.id, rol=rol_tit))

    # --- contrato (mismo cambio) ---
    if venta.id_contrato:
        cc = {
            c.id_cliente: c
            for c in db.query(m.ContratoCliente).filter(m.ContratoCliente.id_contrato == venta.id_contrato).all()
        }
        if id_ant in cc:
            if quitar:
                db.delete(cc[id_ant])
            else:
                cc[id_ant].rol = rol_ant
        if nuevo.id in cc:
            cc[nuevo.id].rol = rol_tit
        else:
            db.add(m.ContratoCliente(id_contrato=venta.id_contrato, id_cliente=nuevo.id, rol=rol_tit))

    # --- el documento generado (sin firmar) nombra al titular anterior: hay que regenerarlo ---
    doc_reiniciado = False
    if venta.documento_generado_url and not venta.documento_firmado_url:
        venta.documento_generado_url = None
        if venta.estado == m.EstadoVentaEnum.documento_generado:
            venta.estado = m.EstadoVentaEnum.iniciada
        doc_reiniciado = True

    datos = {
        "id_venta": venta.id,
        "motivo": motivo,
        "titular_anterior": {"id_cliente": id_ant, "nombre": nombre_ant, "documento": documento_ant,
                             "queda_como": None if quitar else payload.titular_anterior},
        "titular_nuevo": {"id_cliente": nuevo.id, "nombre": svc._nombre_cliente(nuevo),
                          "documento": svc._documento_cliente(nuevo),
                          "ya_era_comprador": existente is not None},
        "despues_de_firma": despues_de_firma,
        "documento_reiniciado": doc_reiniciado,
        "id_separacion": venta.id_separacion,
    }
    aud.registrar(db, usuario, "venta", venta.id, "cambiar_titular", datos)
    if venta.id_separacion:
        aud.registrar(db, usuario, "separacion", venta.id_separacion, "venta_cambio_titular", datos)

    destinatarios = sep_svc.unicos(
        sep_svc.usuarios_por_roles(
            db, venta.id_empresa, venta.id_proyecto, ["legal", "caja", "cobranza", "gerencia", "admin"]
        ),
        excluir_id=usuario.id,
    )
    notifs = sep_svc.crear_notificaciones(
        db, venta.id_empresa, destinatarios,
        "venta_cambio_titular",
        "Cambio de titular en la venta",
        f"Lote {venta.lote.codigo if venta.lote else ''}: {usuario.nombre} cambió el titular de "
        f"{nombre_ant} a {svc._nombre_cliente(nuevo)}. Motivo: {motivo}",
        {"id_venta": venta.id, "id_proyecto": venta.id_proyecto, "id_lote": venta.id_lote},
    )
    db.commit()

    venta_completa = svc.cargar_venta(db, id_venta, usuario)
    await notificar_venta("venta:actualizada", _resumen_socket(venta_completa), id_proyecto=venta.id_proyecto)
    await notificar_usuarios(sep_svc.notificaciones_a_dict(notifs))
    return s.VentaOut.desde_venta(venta_completa)


# ----------------------------------------------------------------- consultas --

@router.get("/por-separacion/{id_separacion}")
def venta_de_separacion(
    id_separacion: int,
    usuario: m.Usuario = Depends(require_permiso("ver_ventas")),
    db: Session = Depends(get_db),
):
    venta = db.query(m.Venta).filter(
        m.Venta.id_separacion == id_separacion,
        m.Venta.id_empresa == usuario.id_empresa,
    ).first()
    return {"id_venta": venta.id if venta else None}


@router.get("/por-contrato/{id_contrato}")
def venta_de_contrato(
    id_contrato: int,
    usuario: m.Usuario = Depends(require_permiso("ver_ventas")),
    db: Session = Depends(get_db),
):
    venta = db.query(m.Venta).filter(
        m.Venta.id_contrato == id_contrato,
        m.Venta.id_empresa == usuario.id_empresa,
    ).first()
    return {"id_venta": venta.id if venta else None}


@router.get("/{id_venta}", response_model=s.VentaOut)
def obtener_venta(
    id_venta: int,
    usuario: m.Usuario = Depends(require_permiso("ver_ventas")),
    db: Session = Depends(get_db),
):
    return s.VentaOut.desde_venta(svc.cargar_venta(db, id_venta, usuario))


# ----------------------------------------------------------------- documentos --

@router.post("/{id_venta}/generar-documento", response_model=s.VentaOut)
async def generar_documento(
    id_venta: int,
    payload: s.GenerarDocumentoIn | None = None,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    venta = svc.cargar_venta(db, id_venta, usuario)
    _exigir_inicial_validada(db, venta)
    firmante = payload.firmante if payload else "gerente"
    pdf_bytes = await run_in_threadpool(svc.generar_documento_venta, db, venta, firmante)
    venta.documento_generado_url = svc.guardar_documento_pdf(venta.id, pdf_bytes)
    venta.estado = m.EstadoVentaEnum.documento_generado
    db.commit()
    await _avisar_roles(
        db, usuario, venta, ["legal"], "venta_documento_generado", "Documento generado",
        f"Se generó el documento de la venta del lote {venta.lote.codigo if venta.lote else ''}.",
    )
    venta_completa = svc.cargar_venta(db, id_venta, usuario)
    await notificar_venta("venta:actualizada", _resumen_socket(venta_completa), id_proyecto=venta.id_proyecto)
    return s.VentaOut.desde_venta(venta_completa)


@router.post("/{id_venta}/documento-manual", response_model=s.VentaOut)
async def subir_documento_manual(
    id_venta: int,
    payload: s.DocumentoFirmadoIn,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    """Registra un Contrato Preparatorio / Minuta ya existente (venta histórica), sin generarlo.
    No exige inicial validada: es para alimentar el sistema con documentos que ya están hechos."""
    venta = svc.cargar_venta(db, id_venta, usuario)
    if venta.estado in (m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada, m.EstadoVentaEnum.finalizada):
        raise HTTPException(status_code=409, detail="La venta ya está cerrada")
    venta.documento_generado_url = payload.url
    if venta.estado == m.EstadoVentaEnum.iniciada:
        venta.estado = m.EstadoVentaEnum.documento_generado
    db.commit()
    venta_completa = svc.cargar_venta(db, id_venta, usuario)
    await notificar_venta("venta:actualizada", _resumen_socket(venta_completa), id_proyecto=venta.id_proyecto)
    return s.VentaOut.desde_venta(venta_completa)

@router.post("/{id_venta}/documento-firmado", response_model=s.VentaOut)
async def subir_documento_firmado(
    id_venta: int,
    payload: s.DocumentoFirmadoIn,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    venta = svc.cargar_venta(db, id_venta, usuario)
    venta.documento_firmado_url = payload.url
    # Al reemplazar el archivo, el estado no debe retroceder si la venta ya avanzó
    if venta.estado in (m.EstadoVentaEnum.iniciada, m.EstadoVentaEnum.documento_generado):
        venta.estado = m.EstadoVentaEnum.documento_firmado
    db.commit()
    await _avisar_roles(
        db, usuario, venta, ["legal"], "venta_documento_firmado", "Documento firmado",
        f"El documento de la venta del lote {venta.lote.codigo if venta.lote else ''} ya está firmado.",
    )
    venta_completa = svc.cargar_venta(db, id_venta, usuario)
    await notificar_venta("venta:actualizada", _resumen_socket(venta_completa), id_proyecto=venta.id_proyecto)
    return s.VentaOut.desde_venta(venta_completa)


@router.post("/{id_venta}/ubicacion-documento", response_model=s.DocumentoUbicacionOut, status_code=status.HTTP_201_CREATED)
async def registrar_ubicacion_documento(
    id_venta: int,
    payload: s.DocumentoUbicacionCreate,
    usuario: m.Usuario = Depends(require_permiso("gestionar_rrpp")),
    db: Session = Depends(get_db),
):
    venta = svc.cargar_venta(db, id_venta, usuario)
    registro = m.DocumentoUbicacion(
        id_venta=venta.id, actualizado_por=usuario.id,
        fecha_actualizacion=date.today(),
        **payload.model_dump(),
    )
    db.add(registro)

    # Escritura concretada => la venta pasa sola a "escriturada"
    if (
        payload.tipo_documento == "escritura"
        and payload.estado_tramite == "concretado"
        and venta.estado == m.EstadoVentaEnum.documento_firmado
    ):
        venta.estado = m.EstadoVentaEnum.escriturada

    db.commit()
    db.refresh(registro)
    await notificar_venta("venta:actualizada", _resumen_socket(venta), id_proyecto=venta.id_proyecto)
    return registro


@router.post("/{id_venta}/documento-legal", response_model=s.VentaOut)
async def subir_documento_legal(
    id_venta: int,
    payload: s.DocumentoLegalIn,
    usuario: m.Usuario = Depends(require_permiso("gestionar_rrpp")),
    db: Session = Depends(get_db),
):
    """Sube la escritura pública o el título de propiedad ya escaneado."""
    venta = svc.cargar_venta(db, id_venta, usuario)
    if payload.tipo == "escritura":
        venta.escritura_url = payload.url
        if venta.estado == m.EstadoVentaEnum.documento_firmado:
            venta.estado = m.EstadoVentaEnum.escriturada
    else:
        venta.titulo_url = payload.url
    db.commit()
    venta_completa = svc.cargar_venta(db, id_venta, usuario)
    await notificar_venta("venta:actualizada", _resumen_socket(venta_completa), id_proyecto=venta.id_proyecto)
    return s.VentaOut.desde_venta(venta_completa)


@router.post("/{id_venta}/registrar-contrato", response_model=s.VentaOut)
async def registrar_contrato(
    id_venta: int,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    """Para ventas antiguas que quedaron sin contrato."""
    venta = svc.cargar_venta(db, id_venta, usuario)
    contrato = svc.generar_contrato_desde_venta(db, venta, usuario)
    db.commit()

    venta_completa = svc.cargar_venta(db, id_venta, usuario)
    await _emitir_contrato_creado(db, contrato.id, venta_completa, usuario)
    return s.VentaOut.desde_venta(venta_completa)



router.include_router(dev_venta.router)