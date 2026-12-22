from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from decimal import Decimal
from sqlalchemy import String, and_, case, exists, func, literal_column, or_, union_all
from sqlalchemy.orm import Session, joinedload, object_session, selectinload

from app.core.busqueda import coincide, ilike_u, ramas_numericas, sin_tilde
from app.core.database import get_db
from app.deps import require_modulo, require_permiso
from app.core.permisos import tiene_permiso
from app.models import models as m
from app.schemas import schemas as s
from app.services import separacion_service as sep_svc
from app.services import venta_service as venta_svc
from app.services import amortizacion_service as amort_svc
from app.services import auditoria as aud
from app.services import documentos_fact as doc_svc
from app.sockets import notificar_pago, notificar_pago_registrado

from datetime import date, datetime


router = APIRouter(prefix="/pagos", tags=["pagos"])


def _conflicto(detalle: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detalle)


def _cargar_pago(db: Session, id_pago: int, usuario: m.Usuario) -> m.Pago:
    pago = (
        db.query(m.Pago)
        .join(m.Contrato, m.Contrato.id == m.Pago.id_contrato)
        .options(joinedload(m.Pago.contrato), joinedload(m.Pago.registrador), joinedload(m.Pago.cuota))
        .filter(m.Pago.id == id_pago, m.Contrato.id_empresa == usuario.id_empresa)
        .first()
    )
    if not pago:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pago no encontrado")
    venta_svc.validar_acceso_proyecto(db, usuario, pago.contrato.id_proyecto)
    return pago


def _n_pago(p: m.Pago, numero: Optional[int]) -> Optional[int]:
    """N° de cuota como lo ve el cliente. En crédito anual el N° interno es el del mes (13, 25...): se muestra 1, 2, 3..."""
    if numero is None:
        return None
    contrato = p.contrato
    db = object_session(p)
    if contrato is None or db is None or contrato.frecuencia_cuota != "anual":
        return numero
    total = (
        db.query(func.count(m.CronogramaPago.id))
        .filter(
            m.CronogramaPago.id_contrato == contrato.id,
            m.CronogramaPago.requiere_pago.is_(True),
            m.CronogramaPago.numero_cuota <= numero,
        )
        .scalar()
    )
    return total or numero


def _es_contado_con_saldo(p: m.Pago) -> bool:
    """Venta al contado que todavía tiene saldo por pagar (el cliente paga en partes)."""
    c = p.contrato
    return bool(c and c.forma_pago == m.FormaPagoEnum.contado and (c.saldo_financiado or 0) > 0)


def _orden_pago_contado(p: m.Pago) -> int:
    """Posición cronológica de este pago entre los pagos del contrato (sin contar anulados)."""
    db = object_session(p)
    if db is None:
        return 1
    return (
        db.query(func.count(m.Pago.id))
        .filter(m.Pago.id_contrato == p.id_contrato, m.Pago.estado != "anulado", m.Pago.id <= p.id)
        .scalar()
    ) or 1


def _rango_cuotas(p: m.Pago) -> str:
    desde = _n_pago(p, p.cuota_desde)
    hasta = _n_pago(p, p.cuota_hasta or p.cuota_desde)
    return f"Cuotas {desde} a {hasta}" if hasta != desde else f"Cuota {desde}"


def _concepto(p: m.Pago) -> str:
    """Qué es este pago, en palabras que el usuario entienda."""
    if p.tipo == "inicial":
        return "Inicial"

    # Contado con saldo: el primer pago es la Inicial y los demás son 1° pago, 2° pago...
    if _es_contado_con_saldo(p) and p.tipo in ("contado", "cuota", "cuotas"):
        orden = _orden_pago_contado(p)
        return "Inicial" if (p.tipo == "contado" and orden == 1) else f"{max(orden - 1, 1)}° pago"

    if p.tipo == "contado":
        return "Pago al contado"
    if p.tipo == "amortizacion":
        base = (
            "Amortización a capital (baja la cuota)"
            if p.modalidad == "amortizar_cuota"
            else "Amortización a capital (reduce el plazo)"
        )
        return f"{_rango_cuotas(p)} + {base}" if p.cuota_desde else base

    if p.tipo == "cancelacion":
        return f"{_rango_cuotas(p)} + Cancelación de crédito" if p.cuota_desde else "Cancelación de crédito"

    if p.tipo in ("cuota", "cuotas") and p.cuota_desde:
        return _rango_cuotas(p)
    if p.cuota:
        return f"Cuota {_n_pago(p, p.cuota.numero_cuota)}"
    return "Pago a cuenta"

def _comprador(cli, rol=None) -> s.PagoCompradorOut:
    """Nombre + documento + archivos DNI de un comprador (persona natural o jurídica)."""
    if cli.tipo_persona == "juridica":
        nombre = cli.razon_social or cli.nombres or ""
        documento = cli.ruc or ""
    else:
        nombre = f"{cli.nombres} {cli.apellidos}"
        documento = cli.numero_documento or ""
    rol_txt = None
    if rol is not None:
        rol_txt = rol.value if hasattr(rol, "value") else str(rol)
    return s.PagoCompradorOut(
        nombre=nombre,
        documento=documento,
        rol=rol_txt,
        dni_frente_url=cli.dni_frente_url,
        dni_reverso_url=cli.dni_reverso_url,
        tipo_persona=cli.tipo_persona,
        representante_legal=cli.representante_legal if cli.tipo_persona == "juridica" else None,
    )


def _a_fila(p: m.Pago, facturadores: Optional[dict] = None, correctores: Optional[dict] = None,
            editores: Optional[dict] = None, editores_voucher: Optional[dict] = None) -> s.PagoColaOut:
    c = p.contrato
    titular = next((vc.cliente for vc in c.clientes_rel if vc.rol == m.RolClienteContratoEnum.titular), None)
    if titular is None and c.clientes_rel:
        titular = c.clientes_rel[0].cliente
    nombre, documento = "", ""
    if titular:
        nombre = (titular.razon_social if titular.tipo_persona == "juridica" else f"{titular.nombres} {titular.apellidos}") or ""
        documento = (titular.ruc if titular.tipo_persona == "juridica" else titular.numero_documento) or ""
    return s.PagoColaOut(
        id=p.id, id_contrato=c.id, id_proyecto=c.id_proyecto, numero_contrato=c.numero_contrato,
        lote_codigo=c.lote.codigo if c.lote else None,
        cliente_nombre=nombre, cliente_documento=documento,
        numero_cuota=_n_pago(p, p.cuota.numero_cuota) if p.cuota else None,
        monto=p.monto, fecha_pago=p.fecha_pago, metodo_pago=p.metodo_pago,
        numero_operacion=p.numero_operacion, comprobante_url=p.comprobante_url,
        estado=p.estado, motivo_rechazo=p.motivo_rechazo,
        factura_tipo=p.factura_tipo, factura_numero=p.factura_numero, factura_url=p.factura_url,
        documentos=doc_svc.lista(p.documentos_fact, p.factura_tipo, p.factura_numero, p.factura_url),
        registrado_por_nombre=p.registrador.nombre if p.registrador else None,
        validado_por_nombre=p.validador.nombre if p.validador else None,
        facturado_por_nombre=(facturadores or {}).get(p.facturado_por),
        validado_at=p.fecha_validacion,
        facturado_at=p.fecha_facturacion,
        corregido_por_nombre=(correctores or {}).get(p.id),
        editado_por_nombre=(editores or {}).get(p.id),
        voucher_editado_por_nombre=(editores_voucher or {}).get(p.id),
        concepto=_concepto(p),
        detalle=p.observacion,
        lote_partida=c.lote.partida_registral if c.lote else None,
        compradores=[
            _comprador(vc.cliente, vc.rol)
            for vc in sorted(c.clientes_rel, key=lambda vc: vc.rol != m.RolClienteContratoEnum.titular)
            if vc.cliente
        ],
        forma_pago=c.forma_pago.value if c.forma_pago else None,
        created_at=p.created_at,
    )

async def _emitir(pago: m.Pago, contrato: m.Contrato, notifs: list):
    await notificar_pago(
        "pago:actualizado",
        {
            "id": pago.id,
            "id_contrato": contrato.id,
            "estado": pago.estado,
            "concepto": _concepto(pago),
            "numero_contrato": contrato.numero_contrato,
        },
        contrato.id_proyecto,
        sep_svc.notificaciones_a_dict(notifs),
        contrato.id_empresa,
    )
    # Tiempo real: cronogramas y pagos abiertos (Contratos, Cobranza, Venta) se refrescan al instante
    await notificar_pago_registrado(contrato.id, contrato.id_proyecto, contrato.id_empresa)


# ---------------------------------------------------------------- lectura --


def _nombres_usuarios(db: Session, ids) -> dict:
    """id de usuario -> nombre, en una sola consulta."""
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return dict(db.query(m.Usuario.id, m.Usuario.nombre).filter(m.Usuario.id.in_(ids)).all())


def _ultima_correccion(db: Session, entidad: str, ids, acciones: tuple, campos: Optional[tuple] = None) -> dict:
    """id de la entidad -> nombre del último usuario que la corrigió (según auditoría).
    Si se indican `campos`, solo cuentan las ediciones que tocaron alguno de esos campos."""
    ids = {i for i in ids if i}
    if not ids:
        return {}
    q = (
        db.query(m.Auditoria.id_entidad, m.Usuario.nombre)
        .join(m.Usuario, m.Usuario.id == m.Auditoria.id_usuario)
        .filter(
            m.Auditoria.entidad == entidad,
            m.Auditoria.id_entidad.in_(ids),
            m.Auditoria.accion.in_(acciones),
        )
    )
    if campos:
        q = q.filter(or_(*[m.Auditoria.cambios.has_key(c) for c in campos]))
    filas = q.order_by(m.Auditoria.created_at.asc(), m.Auditoria.id.asc()).all()
    return {i: n for i, n in filas}  # en orden ascendente, queda el último


def _ultimo_cambio_voucher(db: Session, ids) -> dict:
    """id del pago -> (nombre, fecha, motivo) del último cambio de voucher (Caja o edición antes de validar)."""
    ids = {i for i in ids if i}
    if not ids:
        return {}
    filas = (
        db.query(m.Auditoria, m.Usuario.nombre)
        .join(m.Usuario, m.Usuario.id == m.Auditoria.id_usuario)
        .filter(
            m.Auditoria.entidad == "pago",
            m.Auditoria.id_entidad.in_(ids),
            or_(
                m.Auditoria.accion == "corregir_voucher",
                and_(
                    m.Auditoria.accion.in_(("editar", "corregir_rechazo")),
                    m.Auditoria.cambios.has_key("comprobante_url"),
                ),
            ),
        )
        .order_by(m.Auditoria.created_at.asc(), m.Auditoria.id.asc())
        .all()
    )
    salida = {}
    for a, nombre in filas:  # ascendente: queda el último
        motivo = (a.cambios or {}).get("motivo") if a.accion == "corregir_voucher" else None
        salida[a.id_entidad] = (nombre, a.created_at, motivo)
    return salida

def _filas_separaciones(db: Session, usuario: m.Usuario, id_proyecto: int, estado: Optional[str], ids: Optional[list[int]] = None) -> list[s.PagoColaOut]:
    """Las separaciones también pasan por Caja y Facturación: se muestran en la misma cola."""
    mapa = {
        "pendiente_caja": "pendiente_caja", "pendiente_facturacion": "pendiente_facturacion",
        "rechazada": "rechazado", "devuelta": "anulado", "anulada": "anulado",
    }
    q = (
        db.query(m.Separacion)
        .options(
            joinedload(m.Separacion.cliente),
            joinedload(m.Separacion.lote),
            joinedload(m.Separacion.ejecutivo),
            joinedload(m.Separacion.validador),
            selectinload(m.Separacion.comprobantes),
        )
        .filter(m.Separacion.id_empresa == usuario.id_empresa, m.Separacion.id_proyecto == id_proyecto)
    )
    if not tiene_permiso(db, usuario, "ver_pagos_todos"):
        q = q.filter(m.Separacion.id_ejecutivo == usuario.id)
    filas = []
    if ids is not None:
        sepes = q.filter(m.Separacion.id.in_(ids)).all()
    else:
        sepes = q.order_by(m.Separacion.created_at.desc()).limit(300).all()
    nombres = _nombres_usuarios(db, [x.comprobantes[-1].emitido_por for x in sepes if x.comprobantes])
    correcciones = _ultima_correccion(
        db, "separacion", [x.id for x in sepes], ("corregir_comprobante", "editar_comprobante")
    )
    ediciones = _ultima_correccion(
        db, "separacion", [x.id for x in sepes], ("editar", "corregir_rechazo"),
        ("importe", "fecha_inicio", "medio_pago", "voucher_numero", "id_cliente", "id_lote"),
    )
    ediciones_voucher = _ultima_correccion(
        db, "separacion", [x.id for x in sepes], ("editar", "corregir_rechazo"), ("voucher_url",)
    )
    for x in sepes:
        est = x.estado.value if hasattr(x.estado, "value") else str(x.estado)
        est_cola = mapa.get(est, "validado")
        # Convertida sin comprobante: vuelve a la cola de Facturación para que lo suba
        if est == "convertida" and not x.comprobantes:
            est_cola = "pendiente_facturacion"
        if estado and est_cola != estado:
            continue
        c = x.cliente
        nombre, documento = "", ""
        if c:
            nombre = (c.razon_social if c.tipo_persona == "juridica" else f"{c.nombres} {c.apellidos}") or ""
            documento = (c.ruc if c.tipo_persona == "juridica" else c.numero_documento) or ""
        comp = x.comprobantes[-1] if x.comprobantes else None
        filas.append(s.PagoColaOut(
            id=x.id, id_contrato=0, id_proyecto=x.id_proyecto,
            numero_contrato=f"Separación #{x.id}",
            lote_codigo=x.lote.codigo if x.lote else None,
            cliente_nombre=nombre, cliente_documento=documento,
            numero_cuota=None,
            monto=x.importe, fecha_pago=x.fecha_inicio, metodo_pago=x.medio_pago,
            numero_operacion=x.voucher_numero, comprobante_url=x.voucher_url,
            estado=est_cola, motivo_rechazo=x.motivo_rechazo if est_cola == "rechazado" else None,
            factura_tipo=comp.tipo if comp else None,
            factura_numero=comp.numero if comp else None,
            factura_url=comp.archivo_url if comp else None,
            documentos=[
                {"tipo": c2.tipo, "numero": c2.numero, "archivo_url": c2.archivo_url}
                for c2 in sorted(x.comprobantes, key=lambda c2: c2.id)
            ],
            registrado_por_nombre=x.ejecutivo.nombre if x.ejecutivo else None,
            validado_por_nombre=x.validador.nombre if x.validador else None,
            facturado_por_nombre=nombres.get(comp.emitido_por) if comp else None,
            validado_at=x.fecha_validacion,
            facturado_at=comp.created_at if comp else None,
            corregido_por_nombre=correcciones.get(x.id) if comp else None,
            editado_por_nombre=ediciones.get(x.id),
            voucher_editado_por_nombre=ediciones_voucher.get(x.id),
            concepto="Separación de lote", detalle=x.notas, forma_pago=None,
            lote_partida=x.lote.partida_registral if x.lote else None,
            compradores=[_comprador(c)] if c else [],
            created_at=x.created_at,
            origen="separacion", id_separacion=x.id,
            convertida=(est == "convertida"),
        ))
    return filas



def _filas_devoluciones(db: Session, usuario: m.Usuario, id_proyecto: int, estado: Optional[str], ids: Optional[list[int]] = None) -> list[s.PagoColaOut]:
    """Las devoluciones de separación pasan por Caja (voucher) y Facturación (nota de crédito)."""
    mapa = {"pendiente_caja": "pendiente_caja", "pendiente_facturacion": "pendiente_facturacion", "completada": "validado"}
    q = (
        db.query(m.Devolucion)
        .join(m.Separacion, m.Separacion.id == m.Devolucion.id_separacion)
        .options(
            joinedload(m.Devolucion.separacion).joinedload(m.Separacion.cliente),
            joinedload(m.Devolucion.separacion).joinedload(m.Separacion.lote),
            joinedload(m.Devolucion.separacion).joinedload(m.Separacion.ejecutivo),
            joinedload(m.Devolucion.separacion).selectinload(m.Separacion.comprobantes),
        )
        .filter(
            m.Separacion.id_empresa == usuario.id_empresa,
            m.Separacion.id_proyecto == id_proyecto,
            m.Devolucion.estado.in_(list(mapa)),
        )
    )
    if not tiene_permiso(db, usuario, "ver_pagos_todos"):
        q = q.filter(m.Separacion.id_ejecutivo == usuario.id)
    filas = []
    if ids is not None:
        devs = q.filter(m.Devolucion.id.in_(ids)).all()
    else:
        devs = q.order_by(m.Devolucion.created_at.desc()).limit(300).all()
    nombres = _nombres_usuarios(db, [d.ejecutado_por for d in devs] + [d.nota_credito_por for d in devs])
    corr_nota = _ultima_correccion(db, "devolucion", [d.id for d in devs], ("corregir_nota_credito",))
    corr_voucher = _ultima_correccion(db, "devolucion", [d.id for d in devs], ("corregir_voucher",))
    for d in devs:
        est_cola = mapa[d.estado]
        if estado and est_cola != estado:
            continue
        sep = d.separacion
        comp_sep = sep.comprobantes[-1] if sep.comprobantes else None
        c = sep.cliente
        nombre, documento = "", ""
        if c:
            nombre = (c.razon_social if c.tipo_persona == "juridica" else f"{c.nombres} {c.apellidos}") or ""
            documento = (c.ruc if c.tipo_persona == "juridica" else c.numero_documento) or ""
        filas.append(s.PagoColaOut(
            id=d.id, id_contrato=0, id_proyecto=sep.id_proyecto,
            numero_contrato=f"Separación #{sep.id}",
            lote_codigo=sep.lote.codigo if sep.lote else None,
            cliente_nombre=nombre, cliente_documento=documento,
            monto=d.monto, fecha_pago=d.fecha_solicitud or date.today(),
            metodo_pago=d.metodo_pago, numero_operacion=d.numero_operacion,
            comprobante_url=d.voucher_url,
            estado=est_cola, motivo_rechazo=None,
            factura_tipo="nota_credito" if d.nota_credito_numero else None,
            factura_numero=d.nota_credito_numero, factura_url=d.nota_credito_url,
            documentos=doc_svc.lista(d.documentos_fact, "nota_credito", d.nota_credito_numero, d.nota_credito_url),
            registrado_por_nombre=sep.ejecutivo.nombre if sep.ejecutivo else None,
            validado_por_nombre=nombres.get(d.ejecutado_por),
            facturado_por_nombre=nombres.get(d.nota_credito_por),
            validado_at=d.fecha_ejecucion,
            facturado_at=d.fecha_nota_credito,
            corregido_por_nombre=corr_nota.get(d.id),
            voucher_corregido_por_nombre=corr_voucher.get(d.id),
            concepto="Devolución de separación", detalle=d.sustento, forma_pago=None,
            lote_partida=sep.lote.partida_registral if sep.lote else None,
            compradores=[_comprador(c)] if c else [],
            created_at=d.created_at or datetime.utcnow(),
            origen="devolucion", id_separacion=sep.id,
            sep_comprobante_tipo=comp_sep.tipo if comp_sep else None,
            sep_comprobante_numero=comp_sep.numero if comp_sep else None,
            sep_comprobante_url=comp_sep.archivo_url if comp_sep else None,
        ))
    return filas


def _filas_dev_venta(db: Session, usuario: m.Usuario, id_proyecto: int, estado: Optional[str], ids: Optional[list[int]] = None) -> list[s.PagoColaOut]:
    """Devoluciones de pagos por desistimiento de venta."""
    mapa = {"pendiente_caja": "pendiente_caja", "pendiente_facturacion": "pendiente_facturacion", "completada": "validado"}
    q = (
        db.query(m.DevolucionVenta)
        .join(m.Venta, m.Venta.id == m.DevolucionVenta.id_venta)
        .filter(
            m.Venta.id_empresa == usuario.id_empresa,
            m.Venta.id_proyecto == id_proyecto,
            m.DevolucionVenta.estado.in_(list(mapa)),
        )
    )
    if not tiene_permiso(db, usuario, "ver_pagos_todos"):
        q = q.filter(m.Venta.id_usuario_registro == usuario.id)
    if ids is not None:
        devs = q.filter(m.DevolucionVenta.id.in_(ids)).all()
    else:
        devs = q.order_by(m.DevolucionVenta.created_at.desc()).limit(300).all()
    nombres = _nombres_usuarios(db, [x for d in devs for x in (d.solicitado_por, d.ejecutado_por, d.nota_credito_por)])
    corr_nota = _ultima_correccion(db, "devolucion_venta", [d.id for d in devs], ("corregir_nota_credito",))
    corr_voucher = _ultima_correccion(db, "devolucion_venta", [d.id for d in devs], ("corregir_voucher",))
    filas = []
    for d in devs:
        est_cola = mapa[d.estado]
        if estado and est_cola != estado:
            continue
        p = d.pago
        base = _a_fila(p)
        filas.append(s.PagoColaOut(
            id=d.id, id_contrato=base.id_contrato, id_proyecto=base.id_proyecto,
            numero_contrato=base.numero_contrato, lote_codigo=base.lote_codigo,
            lote_partida=base.lote_partida, cliente_nombre=base.cliente_nombre,
            cliente_documento=base.cliente_documento, compradores=base.compradores,
            monto=d.monto, fecha_pago=d.created_at.date() if d.created_at else date.today(),
            metodo_pago=d.metodo_pago, numero_operacion=d.numero_operacion, comprobante_url=d.voucher_url,
            estado=est_cola,
            factura_tipo="nota_credito" if d.nota_credito_numero else None,
            factura_numero=d.nota_credito_numero, factura_url=d.nota_credito_url,
            documentos=doc_svc.lista(d.documentos_fact, "nota_credito", d.nota_credito_numero, d.nota_credito_url),
            registrado_por_nombre=nombres.get(d.solicitado_por),
            validado_por_nombre=nombres.get(d.ejecutado_por),
            facturado_por_nombre=nombres.get(d.nota_credito_por),
            validado_at=d.fecha_ejecucion, facturado_at=d.fecha_nota_credito,
            corregido_por_nombre=corr_nota.get(d.id),
            voucher_corregido_por_nombre=corr_voucher.get(d.id),
            concepto=f"Devolución: {base.concepto}", detalle=d.motivo, forma_pago=None,
            created_at=d.created_at or datetime.utcnow(),
            origen="devolucion_venta",
            sep_comprobante_tipo=p.factura_tipo,
            sep_comprobante_numero=p.factura_numero,
            sep_comprobante_url=p.factura_url,
        ))
    return filas



@router.get("", response_model=list[s.PagoColaOut])
def listar_pagos(
    id_proyecto: int,
    estado: Optional[str] = None,
    usuario: m.Usuario = Depends(require_permiso("ver_pagos")),
    db: Session = Depends(get_db),
):
    venta_svc.validar_acceso_proyecto(db, usuario, id_proyecto)
    query = (
        db.query(m.Pago)
        .join(m.Contrato, m.Contrato.id == m.Pago.id_contrato)
        .options(
            joinedload(m.Pago.contrato).joinedload(m.Contrato.lote),
            joinedload(m.Pago.contrato).selectinload(m.Contrato.clientes_rel).joinedload(m.ContratoCliente.cliente),
            joinedload(m.Pago.cuota),
            joinedload(m.Pago.registrador),
            joinedload(m.Pago.validador),
        )
        .filter(m.Contrato.id_empresa == usuario.id_empresa, m.Contrato.id_proyecto == id_proyecto)
    )
    if estado:
        query = query.filter(m.Pago.estado == estado)
    pagos = query.order_by(m.Pago.created_at.desc()).limit(300).all()
    ids_fact = {p.facturado_por for p in pagos if p.facturado_por}
    facturadores = (
        dict(db.query(m.Usuario.id, m.Usuario.nombre).filter(m.Usuario.id.in_(ids_fact)).all())
        if ids_fact else {}
    )
    correctores = _ultima_correccion(db, "pago", [p.id for p in pagos], ("corregir_comprobante",))
    ids_pagos = [p.id for p in pagos]
    editores = _ultima_correccion(
        db, "pago", ids_pagos, ("editar", "corregir_rechazo"),
        ("monto", "fecha_pago", "metodo_pago", "numero_operacion", "observacion"),
    )
    editores_voucher = _ultima_correccion(
        db, "pago", ids_pagos, ("editar", "corregir_rechazo"), ("comprobante_url",)
    )
    filas = [_a_fila(p, facturadores, correctores, editores, editores_voucher) for p in pagos]
    filas += _filas_separaciones(db, usuario, id_proyecto, estado)
    filas += _filas_devoluciones(db, usuario, id_proyecto, estado)
    filas += _filas_dev_venta(db, usuario, id_proyecto, estado)
    
    filas.sort(key=lambda f: f.created_at.replace(tzinfo=None) if f.created_at else datetime.min, reverse=True)
    return filas



# ------------------------------------------------------- cola paginada --

TABS_COLA = {"todos", "pendiente_caja", "pendiente_facturacion", "validado", "rechazado", "anulado"}


def _ramas_cliente(palabra: str) -> list:
    t = f"%{palabra}%"
    return [
        ilike_u(m.Cliente.nombres, palabra),
        ilike_u(m.Cliente.apellidos, palabra),
        ilike_u(m.Cliente.razon_social, palabra),
        m.Cliente.numero_documento.ilike(t),
        m.Cliente.ruc.ilike(t),
    ]


def _ramas_concepto(palabra: str) -> list:
    """El concepto se calcula en Python; aquí se aproxima con el tipo de pago."""
    p = sin_tilde(palabra)
    if len(p) < 3:
        return []
    mapa = {
        "inicial": m.Pago.tipo == "inicial",
        "contado": m.Pago.tipo == "contado",
        "cuota": m.Pago.tipo.in_(["cuota", "cuotas"]),
        "amortizacion": m.Pago.tipo == "amortizacion",
        "cancelacion": m.Pago.tipo == "cancelacion",
    }
    return [cond for nombre, cond in mapa.items() if nombre.startswith(p)]


def _cola_union(db: Session, usuario: m.Usuario, id_proyecto: int, q: Optional[str]):
    """UNION ALL liviano de las 3 colas: solo (origen, id, created_at, estado de la cola)."""
    SepE = m.EstadoSeparacionEnum
    tokens = (q or "").split()
    solo_propias = not tiene_permiso(db, usuario, "ver_pagos_todos")
    L = lambda txt: literal_column(f"'{txt}'", String)  # constante inline

    # ---- pagos ----
    qp = (
        db.query(L("pago").label("origen"), m.Pago.id.label("id"),
                 m.Pago.created_at.label("created_at"), m.Pago.estado.label("estado"))
        .join(m.Contrato, m.Contrato.id == m.Pago.id_contrato)
        .join(m.Lote, m.Lote.id == m.Contrato.id_lote)
        .filter(m.Contrato.id_empresa == usuario.id_empresa, m.Contrato.id_proyecto == id_proyecto)
    )
    for palabra in tokens:
        t = f"%{palabra}%"
        cliente_ok = exists().where(
            m.ContratoCliente.id_contrato == m.Contrato.id,
            m.Cliente.id == m.ContratoCliente.id_cliente,
            or_(*_ramas_cliente(palabra)),
        )
        qp = qp.filter(or_(
            m.Contrato.numero_contrato.ilike(t),
            m.Lote.codigo.ilike(t),
            m.Pago.numero_operacion.ilike(t),
            m.Pago.factura_numero.ilike(t),
            cliente_ok,
            *_ramas_concepto(palabra),
            *ramas_numericas(palabra, m.Pago.monto, m.Pago.fecha_pago),
        ))

    # ---- separaciones ----
    sin_comprobante = ~exists().where(m.ComprobantePago.id_separacion == m.Separacion.id)
    est_sep = case(
        (m.Separacion.estado == SepE.pendiente_caja, L("pendiente_caja")),
        (m.Separacion.estado == SepE.pendiente_facturacion, L("pendiente_facturacion")),
        (m.Separacion.estado == SepE.rechazada, L("rechazado")),
        (m.Separacion.estado.in_([SepE.devuelta, SepE.anulada]), L("anulado")),
        (and_(m.Separacion.estado == SepE.convertida, sin_comprobante), L("pendiente_facturacion")),
        else_=L("validado"),
    )
    qs = (
        db.query(L("separacion").label("origen"), m.Separacion.id.label("id"),
                 m.Separacion.created_at.label("created_at"), est_sep.label("estado"))
        .join(m.Lote, m.Lote.id == m.Separacion.id_lote)
        .join(m.Cliente, m.Cliente.id == m.Separacion.id_cliente)
        .filter(m.Separacion.id_empresa == usuario.id_empresa, m.Separacion.id_proyecto == id_proyecto)
    )
    if solo_propias:
        qs = qs.filter(m.Separacion.id_ejecutivo == usuario.id)
    for palabra in tokens:
        t = f"%{palabra}%"
        ramas = [
            m.Lote.codigo.ilike(t),
            m.Separacion.voucher_numero.ilike(t),
            *_ramas_cliente(palabra),
            *ramas_numericas(palabra, m.Separacion.importe, m.Separacion.fecha_inicio),
        ]
        num = palabra.lstrip("#")
        if num.isdigit() and len(num) < 9:
            ramas.append(m.Separacion.id == int(num))
        if coincide(palabra, "separacion"):
            ramas.append(m.Separacion.id.isnot(None))
        qs = qs.filter(or_(*ramas))

    # ---- devoluciones ----
    est_dev = case(
        (m.Devolucion.estado == "pendiente_caja", L("pendiente_caja")),
        (m.Devolucion.estado == "pendiente_facturacion", L("pendiente_facturacion")),
        else_=L("validado"),
    )
    qd = (
        db.query(L("devolucion").label("origen"), m.Devolucion.id.label("id"),
                 func.coalesce(m.Devolucion.created_at, func.now()).label("created_at"),
                 est_dev.label("estado"))
        .join(m.Separacion, m.Separacion.id == m.Devolucion.id_separacion)
        .join(m.Lote, m.Lote.id == m.Separacion.id_lote)
        .join(m.Cliente, m.Cliente.id == m.Separacion.id_cliente)
        .filter(
            m.Separacion.id_empresa == usuario.id_empresa,
            m.Separacion.id_proyecto == id_proyecto,
            m.Devolucion.estado.in_(["pendiente_caja", "pendiente_facturacion", "completada"]),
        )
    )
    if solo_propias:
        qd = qd.filter(m.Separacion.id_ejecutivo == usuario.id)
    for palabra in tokens:
        t = f"%{palabra}%"
        ramas = [
            m.Lote.codigo.ilike(t),
            m.Devolucion.numero_operacion.ilike(t),
            *_ramas_cliente(palabra),
            *ramas_numericas(palabra, m.Devolucion.monto),
        ]
        num = palabra.lstrip("#")
        if num.isdigit() and len(num) < 9:
            ramas.append(m.Separacion.id == int(num))
        if coincide(palabra, "devolucion") or coincide(palabra, "separacion"):
            ramas.append(m.Devolucion.id.isnot(None))
        qd = qd.filter(or_(*ramas))

    # ---- devoluciones por desistimiento ----
    est_dv = case(
        (m.DevolucionVenta.estado == "pendiente_caja", L("pendiente_caja")),
        (m.DevolucionVenta.estado == "pendiente_facturacion", L("pendiente_facturacion")),
        else_=L("validado"),
    )
    qv = (
        db.query(L("devolucion_venta").label("origen"), m.DevolucionVenta.id.label("id"),
                 m.DevolucionVenta.created_at.label("created_at"), est_dv.label("estado"))
        .join(m.Venta, m.Venta.id == m.DevolucionVenta.id_venta)
        .join(m.Contrato, m.Contrato.id == m.Venta.id_contrato)
        .join(m.Lote, m.Lote.id == m.Contrato.id_lote)
        .filter(
            m.Venta.id_empresa == usuario.id_empresa,
            m.Venta.id_proyecto == id_proyecto,
            m.DevolucionVenta.estado != "cancelada",
        )
    )
    if solo_propias:
        qv = qv.filter(m.Venta.id_usuario_registro == usuario.id)
    for palabra in tokens:
        t = f"%{palabra}%"
        cliente_ok = exists().where(
            m.ContratoCliente.id_contrato == m.Contrato.id,
            m.Cliente.id == m.ContratoCliente.id_cliente,
            or_(*_ramas_cliente(palabra)),
        )
        ramas = [
            m.Contrato.numero_contrato.ilike(t),
            m.Lote.codigo.ilike(t),
            m.DevolucionVenta.numero_operacion.ilike(t),
            cliente_ok,
            *ramas_numericas(palabra, m.DevolucionVenta.monto),
        ]
        if coincide(palabra, "devolucion"):
            ramas.append(m.DevolucionVenta.id.isnot(None))
        qv = qv.filter(or_(*ramas))

    return union_all(qp.statement, qs.statement, qd.statement, qv.statement).subquery("cola")


def _filas_pagos_ids(db: Session, usuario: m.Usuario, ids: list[int]) -> list[s.PagoColaOut]:
    if not ids:
        return []
    pagos = (
        db.query(m.Pago)
        .join(m.Contrato, m.Contrato.id == m.Pago.id_contrato)
        .options(
            joinedload(m.Pago.contrato).joinedload(m.Contrato.lote),
            joinedload(m.Pago.contrato).selectinload(m.Contrato.clientes_rel).joinedload(m.ContratoCliente.cliente),
            joinedload(m.Pago.cuota),
            joinedload(m.Pago.registrador),
            joinedload(m.Pago.validador),
        )
        .filter(m.Pago.id.in_(ids), m.Contrato.id_empresa == usuario.id_empresa)
        .all()
    )
    ids_pagos = [p.id for p in pagos]
    facturadores = _nombres_usuarios(db, [p.facturado_por for p in pagos])
    correctores = _ultima_correccion(db, "pago", ids_pagos, ("corregir_comprobante",))
    editores = _ultima_correccion(
        db, "pago", ids_pagos, ("editar", "corregir_rechazo"),
        ("monto", "fecha_pago", "metodo_pago", "numero_operacion", "observacion"),
    )
    editores_voucher = _ultima_correccion(
        db, "pago", ids_pagos, ("editar", "corregir_rechazo"), ("comprobante_url",)
    )
    return [_a_fila(p, facturadores, correctores, editores, editores_voucher) for p in pagos]


@router.get("/paginado")
def listar_pagos_paginado(
    id_proyecto: int,
    tab: str = "todos",
    q: Optional[str] = None,
    pagina: int = 1,
    por_pagina: int = 20,
    usuario: m.Usuario = Depends(require_permiso("ver_pagos")),
    db: Session = Depends(get_db),
):
    venta_svc.validar_acceso_proyecto(db, usuario, id_proyecto)
    por_pagina = max(1, min(por_pagina, 100))
    tab = tab if tab in TABS_COLA else "todos"

    cola = _cola_union(db, usuario, id_proyecto, q)

    # contadores de las pestañas (con la búsqueda aplicada, sin la pestaña)
    conteo = {e: n for e, n in db.query(cola.c.estado, func.count()).group_by(cola.c.estado).all()}
    conteo["todos"] = sum(conteo.values())

    total = conteo.get(tab, 0)
    paginas = max(1, -(-total // por_pagina))
    pagina = min(max(1, pagina), paginas)

    base = db.query(cola.c.origen, cola.c.id)
    if tab != "todos":
        base = base.filter(cola.c.estado == tab)
    pares = (
        base.order_by(cola.c.created_at.desc(), cola.c.id.desc())
        .offset((pagina - 1) * por_pagina)
        .limit(por_pagina)
        .all()
    )

    ids: dict[str, list[int]] = {"pago": [], "separacion": [], "devolucion": [], "devolucion_venta": []}
    for origen, i in pares:
        ids[origen].append(i)

    filas = _filas_pagos_ids(db, usuario, ids["pago"])
    if ids["separacion"]:
        filas += _filas_separaciones(db, usuario, id_proyecto, None, ids["separacion"])
    if ids["devolucion"]:
        filas += _filas_devoluciones(db, usuario, id_proyecto, None, ids["devolucion"])

    if ids["devolucion_venta"]:
        filas += _filas_dev_venta(db, usuario, id_proyecto, None, ids["devolucion_venta"])

    posicion = {(o, i): n for n, (o, i) in enumerate(pares)}
    filas.sort(key=lambda f: posicion.get((f.origen or "pago", f.id), 0))

    return {
        "items": [f.model_dump(mode="json") for f in filas],
        "total": total,
        "pagina": pagina,
        "por_pagina": por_pagina,
        "conteo": conteo,
    }

# ----------------------------------------------------------------- editar --

ROLES_EDITAR_PAGO = ("admin", "gerencia", "supervisor", "cobranza", "contabilidad", "caja")
ESTADOS_EDITABLES_PAGO = ("pendiente_caja", "pendiente_facturacion", "rechazado")
# Si cambia alguno de estos, Caja debe volver a validar
CAMPOS_QUE_REVALIDAN = {"monto", "fecha_pago", "metodo_pago", "numero_operacion", "comprobante_url"}


@router.patch("/{id_pago}", response_model=s.PagoOut)
async def editar_pago(
    id_pago: int,
    payload: s.PagoUpdate,
    usuario: m.Usuario = Depends(require_permiso("ver_pagos")),
    db: Session = Depends(get_db),
):
    pago = _cargar_pago(db, id_pago, usuario)
    es_responsable = pago.registrado_por == usuario.id or pago.contrato.id_usuario_registro == usuario.id
    if not tiene_permiso(db, usuario, "editar_pago") and not es_responsable:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="No tienes permiso para editar pagos")
    if pago.estado not in ESTADOS_EDITABLES_PAGO:
        raise _conflicto("Este pago ya fue aplicado a las cuotas y no se puede editar")

    datos = payload.model_dump(exclude_unset=True)
    # Obligatorios: no se pueden dejar vacíos
    for campo in ("monto", "fecha_pago", "comprobante_url"):
        if campo in datos and datos[campo] is None:
            datos.pop(campo)
    if "numero_operacion" in datos and datos["numero_operacion"] is not None:
        datos["numero_operacion"] = datos["numero_operacion"].strip() or None

    if "monto" in datos and pago.tipo in ("amortizacion", "cancelacion"):
        raise HTTPException(
            status_code=422,
            detail="El monto de una amortización o cancelación lo calcula el sistema y no se puede editar",
        )

    cambios = aud.diferencias({c: getattr(pago, c) for c in datos}, datos)
    if not cambios:
        if pago.estado == "rechazado":
            raise HTTPException(
                status_code=422,
                detail="Corrige lo observado (comprobante, monto, fecha u operación) antes de reenviar",
            )
        return pago

    accion = "corregir_rechazo" if pago.estado == "rechazado" else "editar"
    aud.registrar(
        db, usuario, "pago", pago.id, accion,
        {"id_contrato": pago.id_contrato, "motivo_rechazo_previo": pago.motivo_rechazo, **cambios},
    )
    for campo, valor in datos.items():
        setattr(pago, campo, valor)

    contrato = pago.contrato
    notifs = []
    if pago.estado != "pendiente_caja" and (pago.estado == "rechazado" or CAMPOS_QUE_REVALIDAN & cambios.keys()):
        pago.estado = "pendiente_caja"
        pago.motivo_rechazo = None
        pago.validado_por = None
        pago.fecha_validacion = None
        destinatarios = sep_svc.usuarios_por_roles(
            db, contrato.id_empresa, contrato.id_proyecto, ["caja", "admin"], excluir_id=usuario.id
        )
        notifs = sep_svc.crear_notificaciones(
            db, contrato.id_empresa, destinatarios,
            "pago_pendiente_caja",
            f"{_concepto(pago)} corregido: validar de nuevo",
            f"{usuario.nombre} corrigió {_concepto(pago)} de S/ {pago.monto:,.2f} del contrato {contrato.numero_contrato}.",
            {"id_pago": pago.id, "id_contrato": contrato.id, "id_proyecto": contrato.id_proyecto, "estado": "pendiente_caja"},
        )

    db.commit()
    await _emitir(pago, contrato, notifs)
    return pago


# ------------------------------------------------------------------- caja --

@router.post("/{id_pago}/validar", response_model=s.PagoOut)
async def validar_pago(
    id_pago: int,
    usuario: m.Usuario = Depends(require_permiso("validar_pago")),
    db: Session = Depends(get_db),
):
    pago = _cargar_pago(db, id_pago, usuario)
    if pago.estado != "pendiente_caja":
        raise _conflicto("Este pago no está pendiente de validación de Caja")
    contrato = pago.contrato

    pago.estado = "pendiente_facturacion"
    pago.validado_por = usuario.id
    pago.fecha_validacion = sep_svc.ahora_utc()
    pago.motivo_rechazo = None
    aud.registrar(db, usuario, "pago", pago.id, "validar_caja", {"id_contrato": contrato.id, "monto": str(pago.monto)})

    destinatarios = sep_svc.unicos(
        sep_svc.usuarios_por_roles(db, contrato.id_empresa, contrato.id_proyecto, ["facturacion", "admin"])
        + [pago.registrador],
        excluir_id=usuario.id,
    )
    notifs = sep_svc.crear_notificaciones(
        db, contrato.id_empresa, destinatarios,
        "pago_pendiente_facturacion",
        f"{_concepto(pago)} validada: emitir comprobante",
        f"Caja validó {_concepto(pago)} de S/ {pago.monto:,.2f} del contrato {contrato.numero_contrato}. Falta emitir el comprobante.",
        {"id_pago": pago.id, "id_contrato": contrato.id, "id_proyecto": contrato.id_proyecto, "estado": "pendiente_facturacion"},
    )
    db.commit()
    await _emitir(pago, contrato, notifs)
    return pago


async def _rechazar_comun(
    db: Session, usuario: m.Usuario, pago: m.Pago, motivo_raw: str,
    etapa: str, estado_requerido: str, mensaje_estado: str,
):
    """Rechazo desde Caja o Facturación: guarda motivo, audita y avisa a quien registró el pago y al ejecutivo del contrato."""
    if pago.estado != estado_requerido:
        raise _conflicto(mensaje_estado)
    motivo = (motivo_raw or "").strip()
    if not motivo:
        raise HTTPException(status_code=422, detail="Debes indicar el motivo del rechazo")
    contrato = pago.contrato

    pago.estado = "rechazado"
    pago.motivo_rechazo = motivo
    if etapa == "caja":
        pago.validado_por = usuario.id
        pago.fecha_validacion = sep_svc.ahora_utc()

    aud.registrar(
        db, usuario, "pago", pago.id, f"rechazar_{etapa}",
        {"id_contrato": contrato.id, "motivo": motivo, "monto": str(pago.monto)},
    )

    responsables = [u for u in (pago.registrador, contrato.registrador) if u]
    area = "Caja" if etapa == "caja" else "Facturación"
    notifs = sep_svc.crear_notificaciones(
        db, contrato.id_empresa, sep_svc.unicos(responsables, excluir_id=usuario.id),
        "pago_rechazado",
        f"{_concepto(pago)} rechazado por {area}: corregir",
        f"Contrato {contrato.numero_contrato} ({_concepto(pago)}, S/ {pago.monto:,.2f}). Motivo: {motivo}. Corrígelo desde Ventas y contratos.",
        {"id_pago": pago.id, "id_contrato": contrato.id, "id_proyecto": contrato.id_proyecto, "estado": "rechazado"},
    )
    db.commit()
    await _emitir(pago, contrato, notifs)
    return pago


@router.post("/{id_pago}/rechazar", response_model=s.PagoOut)
async def rechazar_pago(
    id_pago: int,
    payload: s.PagoRechazo,
    usuario: m.Usuario = Depends(require_permiso("validar_pago")),
    db: Session = Depends(get_db),
):
    pago = _cargar_pago(db, id_pago, usuario)
    return await _rechazar_comun(
        db, usuario, pago, payload.motivo, "caja", "pendiente_caja",
        "Este pago no está pendiente de validación de Caja",
    )


@router.post("/{id_pago}/rechazar-facturacion", response_model=s.PagoOut)
async def rechazar_pago_facturacion(
    id_pago: int,
    payload: s.PagoRechazo,
    usuario: m.Usuario = Depends(require_permiso("facturar_pago")),
    db: Session = Depends(get_db),
):
    pago = _cargar_pago(db, id_pago, usuario)
    return await _rechazar_comun(
        db, usuario, pago, payload.motivo, "facturacion", "pendiente_facturacion",
        "Este pago no está pendiente de comprobante",
    )


# ------------------------------------------------------------ facturación --

@router.post("/{id_pago}/comprobante", response_model=s.PagoOut)
async def subir_comprobante_pago(
    id_pago: int,
    payload: s.PagoComprobanteIn,
    usuario: m.Usuario = Depends(require_permiso("facturar_pago")),
    db: Session = Depends(get_db),
):
    """Con el comprobante el pago queda validado y recién ahí se aplica a la cuota."""
    pago = _cargar_pago(db, id_pago, usuario)
    if pago.estado != "pendiente_facturacion":
        raise _conflicto("Este pago no está pendiente de comprobante")
    docs = doc_svc.normalizar(payload, ("boleta", "factura", "recibo"))
    tipo = docs[0]["tipo"]
    numero = doc_svc.resumen_numero(docs)
    contrato = pago.contrato

    pago.factura_tipo = tipo
    pago.factura_numero = numero
    pago.factura_url = docs[0]["archivo_url"]
    pago.documentos_fact = docs
    pago.facturado_por = usuario.id
    pago.fecha_facturacion = sep_svc.ahora_utc()
    pago.estado = "validado"
    aud.registrar(
        db, usuario, "pago", pago.id, "facturar",
        {"id_contrato": contrato.id, "tipo": tipo, "numero": numero, "monto": str(pago.monto)},
    )
    # Recién ahora el pago cuenta en las cuotas (una o varias, en orden). La inicial y el contado no tocan cuotas.
    if pago.tipo in ("cuota", "cuotas") and pago.cuota_desde:
        cuotas = (
            db.query(m.CronogramaPago)
            .filter(
                m.CronogramaPago.id_contrato == contrato.id,
                m.CronogramaPago.requiere_pago.is_(True),
                m.CronogramaPago.estado != m.EstadoCuotaEnum.pagada,
                m.CronogramaPago.numero_cuota >= pago.cuota_desde,
                m.CronogramaPago.numero_cuota <= (pago.cuota_hasta or pago.cuota_desde),
            )
            .order_by(m.CronogramaPago.numero_cuota)
            .all()
        )
        total_falta = sum((q.monto_cuota - (q.monto_pagado or Decimal("0")) for q in cuotas), Decimal("0"))
        if pago.monto > total_falta:
            raise _conflicto(f"El pago (S/ {pago.monto:,.2f}) supera lo que falta cobrar (S/ {total_falta:,.2f})")
        restante = pago.monto
        for cuota in cuotas:
            if restante <= 0:
                break
            falta = cuota.monto_cuota - (cuota.monto_pagado or Decimal("0"))
            aplicar = min(restante, falta)
            cuota.monto_pagado = (cuota.monto_pagado or Decimal("0")) + aplicar
            restante -= aplicar
            if cuota.monto_pagado >= cuota.monto_cuota:
                cuota.estado = m.EstadoCuotaEnum.pagada
                cuota.fecha_pago_real = pago.fecha_pago
            else:
                cuota.estado = m.EstadoCuotaEnum.parcial

    elif pago.tipo == "cancelacion":
        # Cancelación total: deja el crédito en cero y cierra el contrato (si algo no cuadra no se guarda nada)
        amort_svc.aplicar_cancelacion(db, m, contrato, pago)


    elif pago.tipo == "amortizacion":
        # Abono a capital: aquí se reescribe el cronograma pendiente.
        # Si algo no cuadra lanza error y NO se guarda nada.
        amort_svc.aplicar_amortizacion(db, m, contrato, pago)


    
    # Contado con saldo: al pagarse la última cuota, el contrato queda cancelado
    if contrato.forma_pago == m.FormaPagoEnum.contado and contrato.estado == m.EstadoContratoEnum.vigente:
        db.flush()
        faltan = (
            db.query(m.CronogramaPago.id)
            .filter(
                m.CronogramaPago.id_contrato == contrato.id,
                m.CronogramaPago.requiere_pago.is_(True),
                m.CronogramaPago.estado != m.EstadoCuotaEnum.pagada,
            )
            .first()
        )
        if faltan is None:
            contrato.estado = m.EstadoContratoEnum.cancelado

    destinatarios = sep_svc.unicos(
        sep_svc.usuarios_por_roles(db, contrato.id_empresa, contrato.id_proyecto, ["cobranza", "admin"])
        + [pago.registrador],
        excluir_id=usuario.id,
    )
    notifs = sep_svc.crear_notificaciones(
        db, contrato.id_empresa, destinatarios,
        "pago_aplicado",
        f"{_concepto(pago)} con comprobante emitido",
        f"Contrato {contrato.numero_contrato}: {tipo} {numero} por S/ {pago.monto:,.2f} ({_concepto(pago)}).",
        {"id_pago": pago.id, "id_contrato": contrato.id, "id_proyecto": contrato.id_proyecto, "estado": "validado"},
    )
    db.commit()

    await _emitir(pago, contrato, notifs)
    # Refresca los cronogramas abiertos en Contratos y Cobranza
    await notificar_pago_registrado(contrato.id, contrato.id_proyecto, contrato.id_empresa)
    return pago


# ------------------------------------------------------------ correcciones --
# Caja y Facturación corrigen lo que subieron. Siempre con motivo, auditado,
# notificado (socket + push, mismo mecanismo que validar/rechazar) y refrescado en vivo.

def _exigir_rol(usuario: m.Usuario, roles: tuple, area: str) -> None:
    """Ya no filtra por rol: cada endpoint exige su permiso (facturar_pago o validar_pago) con require_permiso."""
    return None


def _avisar_correccion(
    db: Session, usuario: m.Usuario, id_empresa: int, id_proyecto: int,
    roles: list, extra: list, tipo: str, titulo: str, mensaje: str, data: dict,
):
    destinatarios = sep_svc.unicos(
        sep_svc.usuarios_por_roles(db, id_empresa, id_proyecto, roles) + [u for u in extra if u],
        excluir_id=usuario.id,
    )
    return sep_svc.crear_notificaciones(db, id_empresa, destinatarios, tipo, titulo, mensaje, data)


def _nuevos_comprobante(payload: s.CorreccionComprobanteIn, con_tipo: bool) -> dict:
    nuevo: dict = {}
    if con_tipo and payload.tipo is not None:
        tipo = payload.tipo.strip().lower()
        if tipo not in ("boleta", "factura", "recibo"):
            raise HTTPException(status_code=422, detail="El tipo debe ser boleta, factura o recibo")
        nuevo["tipo"] = tipo
    if payload.numero is not None:
        numero = payload.numero.strip()
        if not numero:
            raise HTTPException(status_code=422, detail="El número no puede quedar vacío")
        nuevo["numero"] = numero
    if payload.archivo_url:
        nuevo["archivo_url"] = payload.archivo_url
    return nuevo


@router.post("/{id_pago}/corregir-comprobante", response_model=s.PagoOut)
async def corregir_comprobante_pago(
    id_pago: int,
    payload: s.CorreccionComprobanteIn,
    usuario: m.Usuario = Depends(require_permiso("facturar_pago")),
    db: Session = Depends(get_db),
):
    _exigir_rol(usuario, ("admin", "facturacion"), "Facturación")
    pago = _cargar_pago(db, id_pago, usuario)
    if pago.estado != "validado" or not pago.factura_numero:
        raise _conflicto("Solo se puede corregir un comprobante ya emitido")
    docs = doc_svc.normalizar(payload, ("boleta", "factura", "recibo"))
    antes = pago.documentos_fact or [
        {"tipo": pago.factura_tipo, "numero": pago.factura_numero, "archivo_url": pago.factura_url}
    ]
    if docs == antes:
        raise HTTPException(status_code=422, detail="No hay cambios que guardar")

    contrato = pago.contrato
    motivo = payload.motivo.strip()
    aud.registrar(
        db, usuario, "pago", pago.id, "corregir_comprobante",
        {"id_contrato": contrato.id, "motivo": motivo, "documentos_antes": antes, "documentos_despues": docs},
    )
    pago.factura_tipo = docs[0]["tipo"]
    pago.factura_numero = doc_svc.resumen_numero(docs)
    pago.factura_url = docs[0]["archivo_url"]
    pago.documentos_fact = docs

    notifs = _avisar_correccion(
        db, usuario, contrato.id_empresa, contrato.id_proyecto,
        ["cobranza", "caja", "admin"], [pago.registrador, contrato.registrador],
        "pago_comprobante_corregido",
        f"Comprobante corregido: {_concepto(pago)}",
        f"{usuario.nombre} corrigió el comprobante del contrato {contrato.numero_contrato} "
        f"({_concepto(pago)}, S/ {pago.monto:,.2f}). Motivo: {motivo}.",
        {"id_pago": pago.id, "id_contrato": contrato.id, "id_proyecto": contrato.id_proyecto, "estado": pago.estado},
    )
    db.commit()
    await _emitir(pago, contrato, notifs)
    return pago


@router.post("/{id_pago}/corregir-voucher", response_model=s.PagoOut)
async def corregir_voucher_pago(
    id_pago: int,
    payload: s.CorreccionVoucherDevolucionIn,
    usuario: m.Usuario = Depends(require_permiso("validar_pago")),
    db: Session = Depends(get_db),
):
    """Caja corrige el voucher de un pago ya validado. No toca monto, cuotas, estado ni la boleta."""
    pago = _cargar_pago(db, id_pago, usuario)
    if pago.estado != "validado":
        raise _conflicto("Aquí solo se corrige el voucher de un pago ya validado. Si sigue en Caja o Facturación, edítalo o revierte la validación")
    nuevo: dict = {}
    if payload.metodo_pago is not None and payload.metodo_pago.strip():
        nuevo["metodo_pago"] = payload.metodo_pago.strip()
    if payload.numero_operacion is not None:
        if not payload.numero_operacion.strip():
            raise HTTPException(status_code=422, detail="El N° de operación no puede quedar vacío")
        nuevo["numero_operacion"] = payload.numero_operacion.strip()
    if payload.voucher_url:
        nuevo["comprobante_url"] = payload.voucher_url
    cambios = aud.diferencias({k: getattr(pago, k) for k in nuevo}, nuevo)
    if not cambios:
        raise HTTPException(status_code=422, detail="No hay cambios que guardar")

    contrato = pago.contrato
    motivo = payload.motivo.strip()
    aud.registrar(db, usuario, "pago", pago.id, "corregir_voucher",
                  {"id_contrato": contrato.id, "motivo": motivo, **cambios})
    for k, v in nuevo.items():
        setattr(pago, k, v)

    notifs = _avisar_correccion(
        db, usuario, contrato.id_empresa, contrato.id_proyecto,
        ["facturacion", "cobranza", "admin"], [pago.registrador, contrato.registrador],
        "pago_voucher_corregido",
        f"Voucher corregido: {_concepto(pago)}",
        f"{usuario.nombre} corrigió el voucher del contrato {contrato.numero_contrato} "
        f"({_concepto(pago)}, S/ {pago.monto:,.2f}). Motivo: {motivo}.",
        {"id_pago": pago.id, "id_contrato": contrato.id, "id_proyecto": contrato.id_proyecto, "estado": pago.estado},
    )
    db.commit()
    await _emitir(pago, contrato, notifs)
    return pago




@router.post("/corregir-separacion/{id_separacion}/comprobante")
async def corregir_comprobante_separacion(
    id_separacion: int,
    payload: s.CorreccionComprobanteIn,
    usuario: m.Usuario = Depends(require_permiso("facturar_pago")),
    db: Session = Depends(get_db),
):
    _exigir_rol(usuario, ("admin", "facturacion"), "Facturación")
    sep = (
        db.query(m.Separacion)
        .options(selectinload(m.Separacion.comprobantes), joinedload(m.Separacion.ejecutivo), joinedload(m.Separacion.lote))
        .filter(m.Separacion.id == id_separacion, m.Separacion.id_empresa == usuario.id_empresa)
        .first()
    )
    if not sep:
        raise HTTPException(status_code=404, detail="Separación no encontrada")
    venta_svc.validar_acceso_proyecto(db, usuario, sep.id_proyecto)
    comp = sep.comprobantes[-1] if sep.comprobantes else None
    if comp is None:
        raise _conflicto("Esta separación aún no tiene comprobante que corregir")

    docs = doc_svc.normalizar(payload, ("boleta", "factura", "recibo"))
    existentes = sorted(sep.comprobantes, key=lambda c: c.id)
    antes = [{"tipo": c.tipo, "numero": c.numero, "archivo_url": c.archivo_url} for c in existentes]
    if docs == antes:
        raise HTTPException(status_code=422, detail="No hay cambios que guardar")

    motivo = payload.motivo.strip()
    aud.registrar(
        db, usuario, "separacion", sep.id, "corregir_comprobante",
        {"motivo": motivo, "documentos_antes": antes, "documentos_despues": docs},
    )
    for fila, d in zip(existentes, docs):
        fila.tipo, fila.numero, fila.archivo_url = d["tipo"], d["numero"], d["archivo_url"]
    for fila in existentes[len(docs):]:
        db.delete(fila)
    for d in docs[len(existentes):]:
        db.add(m.ComprobantePago(id_separacion=sep.id, emitido_por=comp.emitido_por, **d))

    est = sep.estado.value if hasattr(sep.estado, "value") else str(sep.estado)
    notifs = _avisar_correccion(
        db, usuario, sep.id_empresa, sep.id_proyecto,
        ["caja", "admin"], [sep.ejecutivo],
        "separacion_comprobante_corregido",
        f"Comprobante de Separación #{sep.id} corregido",
        f"{usuario.nombre} corrigió el comprobante de la separación #{sep.id} (lote {sep.lote.codigo if sep.lote else '—'}). Motivo: {motivo}.",
        {"id_separacion": sep.id, "id_proyecto": sep.id_proyecto, "estado": est},
    )
    db.commit()
    await notificar_pago(
        "separacion:actualizada", {"id": sep.id, "estado": est}, sep.id_proyecto,
        sep_svc.notificaciones_a_dict(notifs), sep.id_empresa,
    )
    return {"ok": True}


def _cargar_devolucion(db: Session, id_devolucion: int, usuario: m.Usuario) -> m.Devolucion:
    d = (
        db.query(m.Devolucion)
        .join(m.Separacion, m.Separacion.id == m.Devolucion.id_separacion)
        .options(joinedload(m.Devolucion.separacion).joinedload(m.Separacion.ejecutivo))
        .filter(m.Devolucion.id == id_devolucion, m.Separacion.id_empresa == usuario.id_empresa)
        .first()
    )
    if not d:
        raise HTTPException(status_code=404, detail="Devolución no encontrada")
    venta_svc.validar_acceso_proyecto(db, usuario, d.separacion.id_proyecto)
    return d


@router.post("/corregir-devolucion/{id_devolucion}/nota-credito")
async def corregir_nota_credito(
    id_devolucion: int,
    payload: s.CorreccionComprobanteIn,
    usuario: m.Usuario = Depends(require_permiso("facturar_pago")),
    db: Session = Depends(get_db),
):
    _exigir_rol(usuario, ("admin", "facturacion"), "Facturación")
    d = _cargar_devolucion(db, id_devolucion, usuario)
    if not d.nota_credito_numero:
        raise _conflicto("Esta devolución aún no tiene nota de crédito que corregir")
    docs = doc_svc.normalizar(payload, ("nota_credito",), "nota_credito")
    antes = d.documentos_fact or [
        {"tipo": "nota_credito", "numero": d.nota_credito_numero, "archivo_url": d.nota_credito_url}
    ]
    if docs == antes:
        raise HTTPException(status_code=422, detail="No hay cambios que guardar")

    sep = d.separacion
    motivo = payload.motivo.strip()
    aud.registrar(
        db, usuario, "devolucion", d.id, "corregir_nota_credito",
        {"id_separacion": sep.id, "motivo": motivo, "documentos_antes": antes, "documentos_despues": docs},
    )
    d.nota_credito_numero = doc_svc.resumen_numero(docs)
    d.nota_credito_url = docs[0]["archivo_url"]
    d.documentos_fact = docs

    notifs = _avisar_correccion(
        db, usuario, sep.id_empresa, sep.id_proyecto,
        ["caja", "admin", "gerencia"], [sep.ejecutivo],
        "devolucion_nota_credito_corregida",
        f"Nota de crédito corregida (Separación #{sep.id})",
        f"{usuario.nombre} corrigió la nota de crédito de la devolución de la separación #{sep.id}. Motivo: {motivo}.",
        {"id_separacion": sep.id, "id_devolucion": d.id, "id_proyecto": sep.id_proyecto},
    )
    db.commit()
    await notificar_pago(
        "separacion:actualizada", {"id": sep.id}, sep.id_proyecto,
        sep_svc.notificaciones_a_dict(notifs), sep.id_empresa,
    )
    return {"ok": True}


@router.post("/corregir-devolucion/{id_devolucion}/voucher")
async def corregir_voucher_devolucion(
    id_devolucion: int,
    payload: s.CorreccionVoucherDevolucionIn,
    usuario: m.Usuario = Depends(require_permiso("validar_pago")),
    db: Session = Depends(get_db),
):
    _exigir_rol(usuario, ("admin", "caja"), "Caja")
    d = _cargar_devolucion(db, id_devolucion, usuario)
    if not d.voucher_url:
        raise _conflicto("Esta devolución aún no fue ejecutada por Caja")
    nuevo: dict = {}
    if payload.metodo_pago is not None and payload.metodo_pago.strip():
        nuevo["metodo_pago"] = payload.metodo_pago.strip()
    if payload.numero_operacion is not None:
        if not payload.numero_operacion.strip():
            raise HTTPException(status_code=422, detail="El N° de operación no puede quedar vacío")
        nuevo["numero_operacion"] = payload.numero_operacion.strip()
    if payload.voucher_url:
        nuevo["voucher_url"] = payload.voucher_url
    cambios = aud.diferencias({k: getattr(d, k) for k in nuevo}, nuevo)
    if not cambios:
        raise HTTPException(status_code=422, detail="No hay cambios que guardar")

    sep = d.separacion
    motivo = payload.motivo.strip()
    aud.registrar(db, usuario, "devolucion", d.id, "corregir_voucher", {"id_separacion": sep.id, "motivo": motivo, **cambios})
    for k, v in nuevo.items():
        setattr(d, k, v)

    notifs = _avisar_correccion(
        db, usuario, sep.id_empresa, sep.id_proyecto,
        ["facturacion", "admin", "gerencia"], [sep.ejecutivo],
        "devolucion_voucher_corregido",
        f"Voucher de devolución corregido (Separación #{sep.id})",
        f"{usuario.nombre} corrigió el voucher/operación de la devolución de la separación #{sep.id}. Motivo: {motivo}.",
        {"id_separacion": sep.id, "id_devolucion": d.id, "id_proyecto": sep.id_proyecto},
    )
    db.commit()
    await notificar_pago(
        "separacion:actualizada", {"id": sep.id}, sep.id_proyecto,
        sep_svc.notificaciones_a_dict(notifs), sep.id_empresa,
    )
    return {"ok": True}


@router.post("/{id_pago}/rehacer", response_model=s.PagoOut)
async def rehacer_pago(
    id_pago: int,
    payload: s.RehacerPagoIn,
    usuario: m.Usuario = Depends(require_permiso("aprobar_autorizacion")),
    db: Session = Depends(get_db),
):
    """Un pago ya validado tiene monto o fecha mal: se anula y nace uno nuevo que vuelve a Caja y Facturación."""
    pago = _cargar_pago(db, id_pago, usuario)
    contrato = pago.contrato
    if pago.estado != "validado":
        raise _conflicto("Solo se rehace un pago ya validado. Si sigue en Caja o Facturación, edítalo desde Contratos")
    if pago.tipo in ("amortizacion", "cancelacion"):
        raise _conflicto("Las amortizaciones y cancelaciones de crédito no se rehacen automáticamente")
    if contrato.estado == m.EstadoContratoEnum.anulado:
        raise _conflicto("El contrato está anulado")
    if contrato.estado == m.EstadoContratoEnum.cancelado and contrato.forma_pago != m.FormaPagoEnum.contado:
        raise _conflicto("El crédito ya está cancelado; este pago no se puede rehacer automáticamente")
    venta = db.query(m.Venta).filter(m.Venta.id_contrato == contrato.id).first()
    if venta and venta.estado == m.EstadoVentaEnum.anulada:
        raise _conflicto("La venta está anulada")
    if db.query(m.DevolucionVenta.id).filter(m.DevolucionVenta.id_pago == pago.id).first():
        raise _conflicto("Este pago ya tiene una devolución registrada")
    if pago.tipo in ("cuota", "cuotas") and db.query(m.Auditoria.id).filter(
        m.Auditoria.entidad == "contrato", m.Auditoria.id_entidad == contrato.id,
        m.Auditoria.accion == "regenerar_cronograma",
    ).first():
        raise _conflicto("El cronograma de este contrato fue regenerado; este pago de cuota no se puede rehacer automáticamente")

    monto = payload.monto if payload.monto is not None else pago.monto
    fecha = payload.fecha_pago or pago.fecha_pago
    metodo = (payload.metodo_pago or "").strip() or pago.metodo_pago
    operacion = (payload.numero_operacion or "").strip() or pago.numero_operacion
    voucher = payload.voucher_url or pago.comprobante_url
    if (monto, fecha, metodo, operacion, voucher) == (pago.monto, pago.fecha_pago, pago.metodo_pago, pago.numero_operacion, pago.comprobante_url):
        raise HTTPException(status_code=422, detail="No hay cambios: indica el monto, la fecha, el voucher o el N° de operación correctos")
    motivo = payload.motivo.strip()

    # 1) El dinero de las cuotas vuelve al cronograma (del final hacia el principio del rango)
    if pago.tipo in ("cuota", "cuotas") and pago.cuota_desde:
        cuotas = (
            db.query(m.CronogramaPago)
            .filter(
                m.CronogramaPago.id_contrato == contrato.id,
                m.CronogramaPago.requiere_pago.is_(True),
                m.CronogramaPago.numero_cuota >= pago.cuota_desde,
                m.CronogramaPago.numero_cuota <= (pago.cuota_hasta or pago.cuota_desde),
            )
            .order_by(m.CronogramaPago.numero_cuota.desc())
            .all()
        )
        restante = pago.monto
        for q in cuotas:
            if restante <= 0:
                break
            pagado = q.monto_pagado or Decimal("0")
            quitar = min(restante, pagado)
            if quitar <= 0:
                continue
            q.monto_pagado = pagado - quitar
            restante -= quitar
            if q.monto_pagado <= 0:
                q.estado = m.EstadoCuotaEnum.pendiente
                q.fecha_pago_real = None
            else:
                q.estado = m.EstadoCuotaEnum.parcial
                q.fecha_pago_real = None
        if restante > 0:
            db.rollback()
            raise _conflicto("Las cuotas no tienen registrado todo el monto de este pago; revisa el cronograma antes de rehacerlo")

    # 2) Un contado anulado deja el contrato vigente hasta que el nuevo pago se valide
    if contrato.estado == m.EstadoContratoEnum.cancelado and contrato.forma_pago == m.FormaPagoEnum.contado:
        contrato.estado = m.EstadoContratoEnum.vigente

    # 3) Pago nuevo, de vuelta a Caja
    ref = f"{pago.factura_tipo or 'comprobante'} {pago.factura_numero}" if pago.factura_numero else "sin comprobante"
    nuevo = m.Pago(
        id_cuota=pago.id_cuota, id_contrato=contrato.id, monto=monto, fecha_pago=fecha,
        metodo_pago=metodo, numero_operacion=operacion, comprobante_url=voucher,
        registrado_por=pago.registrado_por, estado="pendiente_caja", tipo=pago.tipo,
        cuota_desde=pago.cuota_desde, cuota_hasta=pago.cuota_hasta, modalidad=pago.modalidad,
        observacion=f"Reemplaza al pago #{pago.id} ({ref}). Motivo: {motivo}"[:300],
    )
    db.add(nuevo)
    db.flush()

    # 4) El pago viejo queda como historial, con su boleta a la vista
    pago.estado = "anulado"
    pago.observacion = f"Anulado y rehecho en el pago #{nuevo.id}. {ref}: pedir nota de crédito. Motivo: {motivo}"[:300]

    aud.registrar(
        db, usuario, "pago", pago.id, "rehacer_pago",
        {
            "id_contrato": contrato.id, "motivo": motivo, "id_pago_nuevo": nuevo.id, "comprobante_anterior": ref,
            "monto": {"antes": str(pago.monto), "despues": str(monto)},
            "fecha_pago": {"antes": str(pago.fecha_pago), "despues": str(fecha)},
            "numero_operacion": {"antes": pago.numero_operacion, "despues": operacion},
            "voucher_cambiado": voucher != pago.comprobante_url,
        },
    )
    notifs = _avisar_correccion(
        db, usuario, contrato.id_empresa, contrato.id_proyecto,
        ["facturacion", "caja", "cobranza", "admin"], [nuevo.registrador if hasattr(nuevo, "registrador") else None],
        "pago_rehecho",
        f"Pago rehecho: {_concepto(nuevo)}",
        f"{usuario.nombre} anuló el pago #{pago.id} del contrato {contrato.numero_contrato} (S/ {pago.monto:,.2f}, {ref}) "
        f"y creó el pago #{nuevo.id} por S/ {monto:,.2f}. Motivo: {motivo}. "
        f"Pasa por Caja y Facturación; el comprobante anterior requiere nota de crédito.",
        {"id_pago": nuevo.id, "id_contrato": contrato.id, "id_proyecto": contrato.id_proyecto, "estado": "pendiente_caja"},
    )
    db.commit()
    await _emitir(nuevo, contrato, notifs)
    return nuevo


@router.post("/{id_pago}/revertir-validacion", response_model=s.PagoOut)
async def revertir_validacion_caja(
    id_pago: int,
    payload: s.ReversionValidacionIn,
    usuario: m.Usuario = Depends(require_permiso("validar_pago")),
    db: Session = Depends(get_db),
):
    """Caja se equivocó al validar: el pago vuelve a su cola, solo si Facturación aún no emitió comprobante."""
    _exigir_rol(usuario, ("admin", "caja"), "Caja")
    pago = _cargar_pago(db, id_pago, usuario)
    if pago.estado != "pendiente_facturacion" or pago.factura_numero:
        raise _conflicto("Solo se puede revertir mientras Facturación no haya emitido el comprobante")

    contrato = pago.contrato
    motivo = payload.motivo.strip()
    aud.registrar(
        db, usuario, "pago", pago.id, "revertir_validacion_caja",
        {
            "id_contrato": contrato.id,
            "motivo": motivo,
            "monto": str(pago.monto),
            "validado_por_previo": pago.validado_por,
            "fecha_validacion_previa": str(pago.fecha_validacion) if pago.fecha_validacion else None,
        },
    )
    pago.estado = "pendiente_caja"
    pago.validado_por = None
    pago.fecha_validacion = None
    pago.motivo_rechazo = None

    notifs = _avisar_correccion(
        db, usuario, contrato.id_empresa, contrato.id_proyecto,
        ["facturacion", "caja", "admin"], [pago.registrador],
        "pago_validacion_revertida",
        f"Validación revertida: {_concepto(pago)}",
        f"{usuario.nombre} revirtió la validación de Caja del contrato {contrato.numero_contrato} "
        f"({_concepto(pago)}, S/ {pago.monto:,.2f}). Motivo: {motivo}. Vuelve a Caja.",
        {"id_pago": pago.id, "id_contrato": contrato.id, "id_proyecto": contrato.id_proyecto, "estado": "pendiente_caja"},
    )
    db.commit()
    await _emitir(pago, contrato, notifs)
    return pago





@router.get("/contrato/{id_contrato}/historial", response_model=list[s.PagoHistorialOut])
def historial_pagos_contrato(
    id_contrato: int,
    usuario: m.Usuario = Depends(require_modulo("contratos")),
    db: Session = Depends(get_db),
):
    """Historial de pagos de un contrato con voucher, comprobante emitido, horas y responsables."""
    contrato = (
        db.query(m.Contrato)
        .filter(m.Contrato.id == id_contrato, m.Contrato.id_empresa == usuario.id_empresa)
        .first()
    )
    if not contrato:
        raise HTTPException(status_code=404, detail="Contrato no encontrado")
    venta_svc.validar_acceso_proyecto(db, usuario, contrato.id_proyecto)

    pagos = (
        db.query(m.Pago)
        .options(joinedload(m.Pago.registrador), joinedload(m.Pago.validador))
        .filter(m.Pago.id_contrato == id_contrato)
        .order_by(m.Pago.created_at.desc(), m.Pago.id.desc())
        .all()
    )
    facturadores = _nombres_usuarios(db, [p.facturado_por for p in pagos])
    correctores = _ultima_correccion(db, "pago", [p.id for p in pagos], ("corregir_comprobante",))
    vouchers = _ultimo_cambio_voucher(db, [p.id for p in pagos])

    salida = []
    for p in pagos:
        d = s.PagoHistorialOut.model_validate(p)
        d.registrado_por_nombre = p.registrador.nombre if p.registrador else None
        d.validado_por_nombre = p.validador.nombre if p.validador else None
        d.validado_at = p.fecha_validacion
        d.facturado_por_nombre = facturadores.get(p.facturado_por)
        d.facturado_at = p.fecha_facturacion
        d.corregido_por_nombre = correctores.get(p.id)
        cv = vouchers.get(p.id)
        if cv:
            d.voucher_corregido_por_nombre, d.voucher_corregido_at, d.voucher_corregido_motivo = cv
        salida.append(d)
    return salida