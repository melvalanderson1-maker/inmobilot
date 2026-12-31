from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, exists, func, or_, select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.core.database import get_db
from app.core.busqueda import ilike_u
from app.deps import require_permiso, get_ids_proyectos_usuario
from app.models import models as m
from app.schemas import schemas as s

from app.services import auditoria as aud


router = APIRouter(prefix="/clientes", tags=["clientes"])


# Roles que solo ven sus propios clientes. Para sumar otro rol, agrégalo aquí (ej. "supervisor").
ROLES_SOLO_PROPIOS = {"ejecutivo_ventas"}


def _solo_propios(usuario: m.Usuario) -> bool:
    return usuario.rol.clave in ROLES_SOLO_PROPIOS


def _condicion_suyo(usuario: m.Usuario):
    """Cliente suyo = lo registró él, o es el cliente de una separación suya."""
    return or_(
        m.Cliente.id_usuario_registro == usuario.id,
        exists().where(m.Separacion.id_cliente == m.Cliente.id, m.Separacion.id_ejecutivo == usuario.id),
    )


def _es_suyo(db: Session, usuario: m.Usuario, id_cliente: int) -> bool:
    return db.query(m.Cliente.id).filter(m.Cliente.id == id_cliente, _condicion_suyo(usuario)).first() is not None


def _exigir_suyo(db: Session, usuario: m.Usuario, id_cliente: int) -> None:
    if _solo_propios(usuario) and not _es_suyo(db, usuario, id_cliente):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Este cliente pertenece a otro ejecutivo")


def _error_cliente_ajeno(cliente: m.Cliente) -> HTTPException:
    dueno = cliente.registrador.nombre if cliente.registrador else None
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail="Este cliente ya está registrado"
        + (f" por {dueno}" if dueno else "")
        + ". Pide a gerencia o admin que te lo reasigne.",
    )


CAMPOS_CONYUGE = ("nombres", "apellidos", "numero_documento", "telefono", "direccion", "dni_frente_url", "dni_reverso_url")


def _aplicar_conyuge(db: Session, cliente: m.Cliente, datos_conyuge: Optional[s.ClienteConyugeIn]) -> None:
    if datos_conyuge is None:
        return
    existente = db.query(m.ClienteConyuge).filter(m.ClienteConyuge.id_cliente == cliente.id).first()
    if existente:
        existente.nombres = datos_conyuge.nombres.strip()
        existente.apellidos = datos_conyuge.apellidos.strip()
        existente.numero_documento = datos_conyuge.numero_documento.strip()
        existente.telefono = datos_conyuge.telefono
        existente.direccion = datos_conyuge.direccion
        existente.dni_frente_url = datos_conyuge.dni_frente_url
        existente.dni_reverso_url = datos_conyuge.dni_reverso_url
    else:
        db.add(m.ClienteConyuge(
            id_cliente=cliente.id,
            nombres=datos_conyuge.nombres.strip(),
            apellidos=datos_conyuge.apellidos.strip(),
            numero_documento=datos_conyuge.numero_documento.strip(),
            telefono=datos_conyuge.telefono,
            direccion=datos_conyuge.direccion,
            dni_frente_url=datos_conyuge.dni_frente_url,
            dni_reverso_url=datos_conyuge.dni_reverso_url,
        ))

@router.get("/buscar", response_model=Optional[s.ClienteOut])
def buscar_cliente_por_documento(
    documento: str,
    usuario: m.Usuario = Depends(require_permiso("ver_clientes")),
    db: Session = Depends(get_db),
):
    """Devuelve el cliente, o null si no existe (usado por el formulario de separación)."""
    cliente = (
        db.query(m.Cliente)
        .options(joinedload(m.Cliente.conyuge))
        .filter(
            m.Cliente.id_empresa == usuario.id_empresa,
            m.Cliente.numero_documento == documento.strip(),
        )
        .first()
    )
    if cliente and _solo_propios(usuario) and not _es_suyo(db, usuario, cliente.id):
        raise _error_cliente_ajeno(cliente)
    return cliente



def _coincidencia(db: Session, usuario: m.Usuario, c: m.Cliente) -> dict:
    puede_ver = (not _solo_propios(usuario)) or _es_suyo(db, usuario, c.id)
    if c.tipo_persona == "juridica":
        nombre = c.razon_social or c.nombres
    else:
        nombre = f"{c.nombres} {c.apellidos}".strip()
    return {
        "id": c.id,
        "nombre": nombre,
        "tipo_documento": c.tipo_documento,
        "numero_documento": c.numero_documento,
        "registrado_por": c.registrador.nombre if c.registrador else None,
        "activo": c.activo,
        "puede_ver": puede_ver,
    }


@router.get("/verificar")
def verificar_duplicado(
    documento: Optional[str] = None,
    nombres: Optional[str] = None,
    apellidos: Optional[str] = None,
    excluir_id: Optional[int] = None,
    usuario: m.Usuario = Depends(require_permiso("ver_clientes")),
    db: Session = Depends(get_db),
):
    """Aviso temprano mientras se registra un cliente: ¿ya existe ese documento o uno con nombre parecido?"""
    base = db.query(m.Cliente).filter(m.Cliente.id_empresa == usuario.id_empresa)
    if excluir_id:
        base = base.filter(m.Cliente.id != excluir_id)

    por_documento = None
    doc = (documento or "").strip()
    if len(doc) >= 6:
        existente = base.filter(m.Cliente.numero_documento == doc).first()
        if existente:
            por_documento = _coincidencia(db, usuario, existente)

    por_nombre: list[dict] = []
    nom = (nombres or "").strip()
    ape = (apellidos or "").strip()
    if len(nom) >= 3:
        q = base
        for palabra in nom.split():
            q = q.filter(or_(ilike_u(m.Cliente.nombres, palabra), ilike_u(m.Cliente.razon_social, palabra)))
        for palabra in ape.split():
            q = q.filter(ilike_u(m.Cliente.apellidos, palabra))
        if por_documento:
            q = q.filter(m.Cliente.id != por_documento["id"])
        filas = q.order_by(m.Cliente.created_at.desc()).limit(5).all()
        por_nombre = [_coincidencia(db, usuario, c) for c in filas]

    return {"por_documento": por_documento, "por_nombre": por_nombre}

VENTA_NULA = [m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada]
SEP_ACTIVA = [
    m.EstadoSeparacionEnum.vigente,
    m.EstadoSeparacionEnum.pendiente_caja,
    m.EstadoSeparacionEnum.pendiente_facturacion,
]
# Separaciones que no cuentan en el contador del cliente
SEP_NULA = [
    m.EstadoSeparacionEnum.rechazada,
    m.EstadoSeparacionEnum.anulada,
    m.EstadoSeparacionEnum.vencida,
    m.EstadoSeparacionEnum.devuelta,
]
SITUACIONES = ("cancelado", "con_deuda", "pagando", "separacion_vigente", "con_compra", "sin_operaciones")


def _venta_valida(*extra):
    """El cliente es comprador de una venta que no está cancelada ni anulada (+ condiciones extra)."""
    return exists().where(
        m.VentaCliente.id_cliente == m.Cliente.id,
        m.Venta.id == m.VentaCliente.id_venta,
        m.Venta.estado.notin_(VENTA_NULA),
        *extra,
    )


def _contrato_pagado():
    """Contrato pagado en su totalidad: cerrado (cancelado) o con todas sus cuotas pagadas aunque no lo hayan cerrado."""
    cuota_a_pagar = and_(
        m.CronogramaPago.id_contrato == m.Contrato.id,
        m.CronogramaPago.requiere_pago.is_(True),
    )
    hay_cuotas = exists().where(cuota_a_pagar)
    hay_pendientes = exists().where(cuota_a_pagar, m.CronogramaPago.estado != m.EstadoCuotaEnum.pagada)
    return or_(
        m.Contrato.estado == m.EstadoContratoEnum.cancelado,
        and_(
            m.Contrato.estado.in_([m.EstadoContratoEnum.vigente, m.EstadoContratoEnum.moroso]),
            hay_cuotas,
            ~hay_pendientes,
        ),
    )


def _fecha_cancelacion():
    """Fecha en que se completó el pago del contrato: último pago validado (o la fecha del contrato)."""
    ultimo = (
        select(func.max(m.Pago.fecha_pago))
        .where(m.Pago.id_contrato == m.Contrato.id, m.Pago.estado == "validado")
        .correlate(m.Contrato)
        .scalar_subquery()
    )
    return func.coalesce(ultimo, m.Contrato.fecha_contrato)


def _extra_cancelacion(c_desde, c_hasta):
    extra = []
    if c_desde:
        extra.append(_fecha_cancelacion() >= c_desde)
    if c_hasta:
        extra.append(_fecha_cancelacion() <= c_hasta)
    return extra


def _cond_situacion(situacion: str, c_desde=None, c_hasta=None):
    hoy = date.today()
    vigentes = [m.EstadoContratoEnum.vigente, m.EstadoContratoEnum.moroso]
    if situacion == "cancelado":  # ya pagó todo (los desistimientos no cuentan)
        extra = _extra_cancelacion(c_desde, c_hasta)
        pagado = _venta_valida(m.Contrato.id == m.Venta.id_contrato, _contrato_pagado(), *extra)
        if extra:
            return pagado
        return or_(_venta_valida(m.Venta.estado == m.EstadoVentaEnum.finalizada), pagado)
    if situacion == "pagando":
        return _venta_valida(
            m.Contrato.id == m.Venta.id_contrato,
            m.Contrato.estado.in_(vigentes),
            ~_contrato_pagado(),
        )
    if situacion == "con_deuda":
        return _venta_valida(
            m.Contrato.id == m.Venta.id_contrato,
            m.Contrato.estado.in_(vigentes),
            m.CronogramaPago.id_contrato == m.Contrato.id,
            m.CronogramaPago.requiere_pago.is_(True),
            m.CronogramaPago.estado.in_([m.EstadoCuotaEnum.pendiente, m.EstadoCuotaEnum.parcial, m.EstadoCuotaEnum.vencida]),
            m.CronogramaPago.fecha_pago_programada < hoy,
        )
    if situacion == "separacion_vigente":
        return exists().where(m.Separacion.id_cliente == m.Cliente.id, m.Separacion.estado.in_(SEP_ACTIVA))
    if situacion == "con_compra":
        return _venta_valida()
    if situacion == "sin_operaciones":
        return and_(~_venta_valida(), ~_cond_situacion("separacion_vigente"))
    raise HTTPException(status_code=422, detail="Situación no válida")


def _ultima_cancelacion_cliente():
    """Fecha de la cancelación más reciente del cliente (para ordenar)."""
    return (
        select(func.max(_fecha_cancelacion()))
        .select_from(m.VentaCliente)
        .join(m.Venta, m.Venta.id == m.VentaCliente.id_venta)
        .join(m.Contrato, m.Contrato.id == m.Venta.id_contrato)
        .where(
            m.VentaCliente.id_cliente == m.Cliente.id,
            m.Venta.estado.notin_(VENTA_NULA),
            _contrato_pagado(),
        )
        .correlate(m.Cliente)
        .scalar_subquery()
    )


def _condicion_de(id_usuario: int):
    """Cliente de un ejecutivo = lo registró él o tiene una separación con él."""
    return or_(
        m.Cliente.id_usuario_registro == id_usuario,
        exists().where(m.Separacion.id_cliente == m.Cliente.id, m.Separacion.id_ejecutivo == id_usuario),
    )


def _aplicar_filtros(query, busqueda, tipo_persona, activo, situacion, fecha_desde, fecha_hasta, c_desde=None, c_hasta=None):
    if tipo_persona:
        query = query.filter(m.Cliente.tipo_persona == tipo_persona)
    if activo is not None:
        query = query.filter(m.Cliente.activo == activo)
    if situacion:
        query = query.filter(_cond_situacion(situacion, c_desde, c_hasta))
    elif c_desde or c_hasta:
        query = query.filter(_cond_situacion("cancelado", c_desde, c_hasta))
    if fecha_desde:
        query = query.filter(func.date(m.Cliente.created_at) >= fecha_desde)
    if fecha_hasta:
        query = query.filter(func.date(m.Cliente.created_at) <= fecha_hasta)
    if busqueda:
        for palabra in busqueda.strip().split():
            texto = f"%{palabra}%"
            query = query.filter(
                or_(
                    ilike_u(m.Cliente.nombres, palabra),
                    ilike_u(m.Cliente.apellidos, palabra),
                    m.Cliente.numero_documento.ilike(texto),
                    ilike_u(m.Cliente.razon_social, palabra),
                    m.Cliente.ruc.ilike(texto),
                    m.Cliente.telefono.ilike(texto),
                    ilike_u(m.Cliente.representante_legal, palabra),
                )
            )
    return query


def _situacion_por_cliente(db: Session, ids: list[int]) -> dict[int, str]:
    """Una insignia por cliente, en orden de importancia."""
    if not ids:
        return {}
    filas = (
        db.query(
            m.Cliente.id,
            _cond_situacion("con_deuda").label("deuda"),
            _cond_situacion("cancelado").label("cancelado"),
            _cond_situacion("pagando").label("pagando"),
            _cond_situacion("separacion_vigente").label("sep"),
            _cond_situacion("con_compra").label("compra"),
        )
        .filter(m.Cliente.id.in_(ids))
        .all()
    )
    out = {}
    for f in filas:
        if f.deuda:
            out[f.id] = "con_deuda"
        elif f.cancelado:
            out[f.id] = "cancelado"
        elif f.pagando:
            out[f.id] = "pagando"
        elif f.sep:
            out[f.id] = "separacion_vigente"
        elif f.compra:
            out[f.id] = "con_compra"
        else:
            out[f.id] = "sin_operaciones"
    return out


def _operaciones_por_cliente(db: Session, usuario: m.Usuario, ids: list[int]) -> dict[int, dict]:
    """Ventas y separaciones de cada cliente de la página, con contadores, cancelaciones y si el usuario puede abrirlas."""
    out = {
        i: {"ventas": [], "separaciones": [], "n_ventas": 0, "n_separaciones": 0, "n_cancelados": 0, "ultima_cancelacion": None}
        for i in ids
    }
    if not ids:
        return out
    ids_proy = get_ids_proyectos_usuario(db, usuario)
    solo_propios = _solo_propios(usuario)
    vigentes = (m.EstadoContratoEnum.vigente, m.EstadoContratoEnum.moroso)

    filas_v = (
        db.query(
            m.VentaCliente.id_cliente,
            m.Venta.id,
            m.Venta.estado,
            m.Venta.created_at,
            m.Venta.id_contrato,
            m.Venta.id_proyecto,
            m.Lote.codigo.label("lote"),
            m.Contrato.estado.label("est_contrato"),
            m.Contrato.numero_contrato,
            m.Contrato.fecha_contrato,
        )
        .join(m.Venta, m.Venta.id == m.VentaCliente.id_venta)
        .join(m.Lote, m.Lote.id == m.Venta.id_lote)
        .outerjoin(m.Contrato, m.Contrato.id == m.Venta.id_contrato)
        .filter(m.VentaCliente.id_cliente.in_(ids))
        .order_by(m.Venta.created_at.desc(), m.Venta.id.desc())
        .all()
    )
    ids_ct = [f.id_contrato for f in filas_v if f.id_contrato]
    cuotas, ult_pago = {}, {}
    if ids_ct:
        for r in (
            db.query(
                m.CronogramaPago.id_contrato,
                func.count().label("total"),
                func.count().filter(m.CronogramaPago.estado != m.EstadoCuotaEnum.pagada).label("pend"),
            )
            .filter(m.CronogramaPago.id_contrato.in_(ids_ct), m.CronogramaPago.requiere_pago.is_(True))
            .group_by(m.CronogramaPago.id_contrato)
            .all()
        ):
            cuotas[r.id_contrato] = (r.total, r.pend)
        for r in (
            db.query(m.Pago.id_contrato, func.max(m.Pago.fecha_pago).label("ult"))
            .filter(m.Pago.id_contrato.in_(ids_ct), m.Pago.estado == "validado")
            .group_by(m.Pago.id_contrato)
            .all()
        ):
            ult_pago[r.id_contrato] = r.ult

    for f in filas_v:
        nula = f.estado in VENTA_NULA
        pagado = False
        if not nula:
            total, pend = cuotas.get(f.id_contrato, (0, 0))
            pagado = (
                f.estado == m.EstadoVentaEnum.finalizada
                or f.est_contrato == m.EstadoContratoEnum.cancelado
                or (f.est_contrato in vigentes and total > 0 and pend == 0)
            )
        fecha_c = (ult_pago.get(f.id_contrato) or f.fecha_contrato) if pagado else None
        o = out[f.id_cliente]
        o["ventas"].append({
            "tipo": "venta",
            "id": f.id,
            "codigo": f.numero_contrato or f"V-{f.id:06d}",
            "lote": f.lote,
            "estado": f.estado.value,
            "fecha": f.created_at.date().isoformat() if f.created_at else None,
            "id_contrato": f.id_contrato,
            "cancelado": pagado,
            "fecha_cancelacion": fecha_c.isoformat() if fecha_c else None,
            "nula": nula,
            "puede_abrir": ids_proy is None or f.id_proyecto in ids_proy,
        })
        if not nula:
            o["n_ventas"] += 1
        if pagado:
            o["n_cancelados"] += 1
            if fecha_c and (o["ultima_cancelacion"] is None or fecha_c.isoformat() > o["ultima_cancelacion"]):
                o["ultima_cancelacion"] = fecha_c.isoformat()

    filas_s = (
        db.query(
            m.Separacion.id_cliente,
            m.Separacion.id,
            m.Separacion.estado,
            m.Separacion.fecha_inicio,
            m.Separacion.id_ejecutivo,
            m.Separacion.id_proyecto,
            m.Lote.codigo.label("lote"),
        )
        .join(m.Lote, m.Lote.id == m.Separacion.id_lote)
        .filter(m.Separacion.id_cliente.in_(ids))
        .order_by(m.Separacion.fecha_inicio.desc(), m.Separacion.id.desc())
        .all()
    )
    for f in filas_s:
        nula = f.estado in SEP_NULA
        o = out[f.id_cliente]
        ajena = solo_propios and f.id_ejecutivo != usuario.id
        o["separaciones"].append({
            "tipo": "separacion",
            "id": f.id,
            "codigo": f"Sep. {f.id}",
            "lote": f.lote,
            "estado": f.estado.value,
            "fecha": f.fecha_inicio.isoformat() if f.fecha_inicio else None,
            "id_contrato": None,
            "cancelado": False,
            "fecha_cancelacion": None,
            "nula": nula,
            "puede_abrir": (not ajena) and (ids_proy is None or f.id_proyecto in ids_proy),
        })
        if not nula:
            o["n_separaciones"] += 1
    return out


@router.get("/paginado")
def listar_clientes_paginado(
    busqueda: Optional[str] = None,
    tipo_persona: Optional[str] = None,
    activo: Optional[bool] = None,
    id_usuario: Optional[int] = None,
    solo_mios: bool = False,
    situacion: Optional[str] = None,
    fecha_desde: Optional[date] = None,
    fecha_hasta: Optional[date] = None,
    cancel_desde: Optional[date] = None,
    cancel_hasta: Optional[date] = None,
    orden: str = "recientes",
    pagina: int = 1,
    por_pagina: int = 20,
    usuario: m.Usuario = Depends(require_permiso("ver_clientes")),
    db: Session = Depends(get_db),
):
    query = db.query(m.Cliente).filter(m.Cliente.id_empresa == usuario.id_empresa)
    # Todos ven todos los clientes; el ejecutivo es solo un filtro
    if solo_mios:
        query = query.filter(_condicion_de(usuario.id))
    elif id_usuario:
        query = query.filter(_condicion_de(id_usuario))
    query = _aplicar_filtros(query, busqueda, tipo_persona, activo, situacion, fecha_desde, fecha_hasta, cancel_desde, cancel_hasta)

    total = query.count()
    por_pagina = max(1, min(por_pagina, 100))
    paginas = max(1, -(-total // por_pagina))
    pagina = min(max(1, pagina), paginas)

    if orden == "antiguos":
        orden_sql = (m.Cliente.created_at.asc(), m.Cliente.id.asc())
    elif orden == "nombre":
        orden_sql = (func.lower(m.Cliente.apellidos), func.lower(m.Cliente.nombres), m.Cliente.id.asc())
    elif orden == "cancelacion":
        orden_sql = (_ultima_cancelacion_cliente().desc().nulls_last(), m.Cliente.id.desc())
    else:
        orden_sql = (m.Cliente.created_at.desc(), m.Cliente.id.desc())

    filas = (
        query.options(joinedload(m.Cliente.conyuge), joinedload(m.Cliente.registrador))
        .order_by(*orden_sql)
        .offset((pagina - 1) * por_pagina)
        .limit(por_pagina)
        .all()
    )
    ids = [c.id for c in filas]
    sit = _situacion_por_cliente(db, ids)
    ops = _operaciones_por_cliente(db, usuario, ids)
    items = []
    for c in filas:
        d = s.ClienteOut.model_validate(c).model_dump(mode="json")
        d["situacion"] = sit.get(c.id)
        d.update(ops[c.id])
        items.append(d)
    return {"items": items, "total": total, "pagina": pagina, "por_pagina": por_pagina}


@router.get("/resumen")
def resumen_clientes(
    busqueda: Optional[str] = None,
    tipo_persona: Optional[str] = None,
    activo: Optional[bool] = None,
    id_usuario: Optional[int] = None,
    situacion: Optional[str] = None,
    fecha_desde: Optional[date] = None,
    fecha_hasta: Optional[date] = None,
    cancel_desde: Optional[date] = None,
    cancel_hasta: Optional[date] = None,
    usuario: m.Usuario = Depends(require_permiso("ver_clientes")),
    db: Session = Depends(get_db),
):
    """Contadores de los botones: por ejecutivo (respeta los demás filtros) y por situación (respeta el ejecutivo)."""
    base = db.query(m.Cliente).filter(m.Cliente.id_empresa == usuario.id_empresa)

    # --- por ejecutivo: todos los filtros menos el ejecutivo ---
    q_ej = _aplicar_filtros(base, busqueda, tipo_persona, activo, situacion, fecha_desde, fecha_hasta, cancel_desde, cancel_hasta)
    total = q_ej.count()
    ids_sel = select(q_ej.with_entities(m.Cliente.id).subquery().c.id)
    a = db.query(m.Cliente.id_usuario_registro.label("u"), m.Cliente.id.label("c")).filter(
        m.Cliente.id.in_(ids_sel), m.Cliente.id_usuario_registro.isnot(None)
    )
    b = db.query(m.Separacion.id_ejecutivo.label("u"), m.Separacion.id_cliente.label("c")).filter(
        m.Separacion.id_cliente.in_(ids_sel), m.Separacion.id_ejecutivo.isnot(None)
    )
    pares = a.union(b).subquery()
    filas = (
        db.query(m.Usuario.id, m.Usuario.nombre, func.count().label("n"))
        .select_from(pares)
        .join(m.Usuario, m.Usuario.id == pares.c.u)
        .group_by(m.Usuario.id, m.Usuario.nombre)
        .order_by(func.count().desc(), m.Usuario.nombre)
        .all()
    )

    # --- por situación: todos los filtros menos la situación, con el ejecutivo elegido ---
    q_sit = _aplicar_filtros(base, busqueda, tipo_persona, activo, None, fecha_desde, fecha_hasta)
    if id_usuario:
        q_sit = q_sit.filter(_condicion_de(id_usuario))
    situaciones = {"todos": q_sit.count()}
    for clave in SITUACIONES:
        situaciones[clave] = q_sit.filter(_cond_situacion(clave, cancel_desde, cancel_hasta)).count()

    # Lotes (no personas) con contrato pagado, dentro del rango de fechas si lo hay
    ids_cli = select(q_sit.with_entities(m.Cliente.id).subquery().c.id)
    extra = _extra_cancelacion(cancel_desde, cancel_hasta)
    cond_pagado = (
        and_(_contrato_pagado(), *extra)
        if extra
        else or_(m.Venta.estado == m.EstadoVentaEnum.finalizada, _contrato_pagado())
    )
    lotes_cancelados = (
        db.query(func.count(func.distinct(m.Venta.id)))
        .select_from(m.Venta)
        .join(m.VentaCliente, m.VentaCliente.id_venta == m.Venta.id)
        .join(m.Contrato, m.Contrato.id == m.Venta.id_contrato)
        .filter(
            m.VentaCliente.id_cliente.in_(ids_cli),
            m.Venta.estado.notin_(VENTA_NULA),
            cond_pagado,
        )
        .scalar()
    ) or 0

    # --- por tipo de persona: todos los filtros menos el tipo, con el ejecutivo elegido ---
    q_tipo = _aplicar_filtros(base, busqueda, None, activo, situacion, fecha_desde, fecha_hasta, cancel_desde, cancel_hasta)
    if id_usuario:
        q_tipo = q_tipo.filter(_condicion_de(id_usuario))
    tipos = {
        "todos": q_tipo.count(),
        "natural": q_tipo.filter(m.Cliente.tipo_persona == "natural").count(),
        "juridica": q_tipo.filter(m.Cliente.tipo_persona == "juridica").count(),
    }

    return {
        "total": total,
        "por_ejecutivo": [{"id": i, "nombre": n, "total": c} for i, n, c in filas],
        "situaciones": situaciones,
        "tipos": tipos,
        "lotes_cancelados": lotes_cancelados,
    }

@router.get("/asignables")
def listar_asignables(
    usuario: m.Usuario = Depends(require_permiso("reasignar_cliente")),
    db: Session = Depends(get_db),
):
    """Usuarios a quienes se puede reasignar un cliente. Requiere el permiso reasignar_cliente."""

    filas = (
        db.query(m.Usuario.id, m.Usuario.nombre)
        .join(m.Rol, m.Rol.id == m.Usuario.id_rol)
        .filter(
            m.Usuario.id_empresa == usuario.id_empresa,
            m.Usuario.activo.is_(True),
            m.Rol.clave.in_(["ejecutivo_ventas", "supervisor"]),
        )
        .order_by(m.Usuario.nombre)
        .all()
    )
    return [{"id": i, "nombre": n} for i, n in filas]


@router.get("/creadores")
def listar_creadores(
    usuario: m.Usuario = Depends(require_permiso("ver_clientes")),
    db: Session = Depends(get_db),
):
    """Usuarios que han registrado clientes (para el filtro de la lista)."""
    filas = (
        db.query(m.Usuario.id, m.Usuario.nombre)
        .join(m.Cliente, m.Cliente.id_usuario_registro == m.Usuario.id)
        .filter(m.Cliente.id_empresa == usuario.id_empresa)
        .distinct()
        .order_by(m.Usuario.nombre)
        .all()
    )
    return [{"id": i, "nombre": n} for i, n in filas]


@router.get("", response_model=list[s.ClienteOut])
def listar_clientes(
    busqueda: Optional[str] = None,
    tipo_persona: Optional[str] = None,
    activo: Optional[bool] = None,
    id_usuario: Optional[int] = None,
    solo_mios: bool = False,
    limite: int = 200,
    usuario: m.Usuario = Depends(require_permiso("ver_clientes")),
    db: Session = Depends(get_db),
):
    query = (
        db.query(m.Cliente)
        .options(joinedload(m.Cliente.conyuge), joinedload(m.Cliente.registrador))
        .filter(m.Cliente.id_empresa == usuario.id_empresa)
    )

    if _solo_propios(usuario):
        query = query.filter(_condicion_suyo(usuario))
    elif solo_mios:
        query = query.filter(m.Cliente.id_usuario_registro == usuario.id)
    elif id_usuario:
        query = query.filter(m.Cliente.id_usuario_registro == id_usuario)
    if tipo_persona:
        query = query.filter(m.Cliente.tipo_persona == tipo_persona)
    if activo is not None:
        query = query.filter(m.Cliente.activo == activo)
    if busqueda:
        # Cada palabra debe aparecer en algún campo: "erick melendez" encuentra a "Erick Anderson Melendez"
        for palabra in busqueda.strip().split():
            texto = f"%{palabra}%"
            query = query.filter(
                (m.Cliente.nombres.ilike(texto))
                | (m.Cliente.apellidos.ilike(texto))
                | (m.Cliente.numero_documento.ilike(texto))
                | (m.Cliente.razon_social.ilike(texto))
                | (m.Cliente.representante_legal.ilike(texto))
                | (m.Cliente.ruc.ilike(texto))
                | (m.Cliente.telefono.ilike(texto))
            )

    return query.order_by(m.Cliente.created_at.desc()).limit(max(1, min(limite, 200))).all()


@router.get("/{id_cliente}", response_model=s.ClienteDetalleOut)
def obtener_cliente(
    id_cliente: int,
    usuario: m.Usuario = Depends(require_permiso("ver_clientes")),
    db: Session = Depends(get_db),
):
    cliente = (
        db.query(m.Cliente)
        .options(joinedload(m.Cliente.conyuge))
        .filter(m.Cliente.id == id_cliente, m.Cliente.id_empresa == usuario.id_empresa)
        .first()
    )
    if not cliente:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    es_editable = (not _solo_propios(usuario)) or _es_suyo(db, usuario, cliente.id)

    ids_proyectos = get_ids_proyectos_usuario(db, usuario)
    query_sep = (
        db.query(m.Separacion)
        .options(joinedload(m.Separacion.lote))
        .filter(m.Separacion.id_cliente == id_cliente)
    )
    if ids_proyectos is not None:
        query_sep = query_sep.filter(m.Separacion.id_proyecto.in_(ids_proyectos))
    separaciones = query_sep.order_by(m.Separacion.created_at.desc()).all()

    data = s.ClienteDetalleOut.model_validate(cliente)
    data.es_editable = es_editable
    data.separaciones = [
        s.ClienteHistorialSeparacionOut(
            id=sep.id,
            id_proyecto=sep.id_proyecto,
            estado=sep.estado,
            importe=sep.importe,
            created_at=sep.created_at,
            lote_codigo=sep.lote.codigo if sep.lote else None,
        )
        for sep in separaciones
    ]
    return data


@router.post("", response_model=s.ClienteOut, status_code=status.HTTP_201_CREATED)
def crear_cliente(
    payload: s.ClienteCreate,
    usuario: m.Usuario = Depends(require_permiso("crear_separacion")),
    db: Session = Depends(get_db),
):
    tipo = payload.tipo_documento.strip().upper()
    numero = payload.numero_documento.strip()

    if payload.tipo_persona == "natural" and tipo == "DNI" and not (numero.isdigit() and len(numero) == 8):
        raise HTTPException(status_code=422, detail="El DNI debe tener 8 dígitos")
    if not payload.telefono or not payload.telefono.strip():
        raise HTTPException(status_code=422, detail="El teléfono es obligatorio")
    if not payload.direccion or not payload.direccion.strip():
        raise HTTPException(status_code=422, detail="La dirección es obligatoria")

    existe = (
        db.query(m.Cliente)
        .filter(m.Cliente.id_empresa == usuario.id_empresa, m.Cliente.numero_documento == numero)
        .first()
    )
    if existe:
        if _solo_propios(usuario) and not _es_suyo(db, usuario, existe.id):
            raise _error_cliente_ajeno(existe)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Ya existe un cliente con ese documento")

    cliente = m.Cliente(
        id_empresa=usuario.id_empresa,
        id_usuario_registro=usuario.id,
        tipo_persona=payload.tipo_persona,
        tipo_documento=tipo,
        numero_documento=numero,
        nombres=(payload.razon_social or payload.nombres).strip() if payload.tipo_persona == "juridica" else payload.nombres.strip(),
        apellidos=payload.apellidos.strip(),
        correo=payload.correo,
        telefono=payload.telefono.strip(),
        direccion=payload.direccion.strip(),
        dni_frente_url=payload.dni_frente_url,
        dni_reverso_url=payload.dni_reverso_url,
        fecha_nacimiento=payload.fecha_nacimiento,
        estado_civil=payload.estado_civil,
        sexo=payload.sexo,
        segundo_contacto_nombre=payload.segundo_contacto_nombre,
        segundo_contacto_telefono=payload.segundo_contacto_telefono,
        ruc=payload.ruc,
        razon_social=payload.razon_social,
        representante_legal=payload.representante_legal,
        representante_tipo_documento=payload.representante_tipo_documento,
        representante_numero_documento=payload.representante_numero_documento,
    )
    db.add(cliente)
    db.flush()

    _aplicar_conyuge(db, cliente, payload.conyuge)

    db.commit()
    db.refresh(cliente)

    cliente_completo = (
        db.query(m.Cliente).options(joinedload(m.Cliente.conyuge)).filter(m.Cliente.id == cliente.id).first()
    )
    return cliente_completo


@router.patch("/{id_cliente}", response_model=s.ClienteOut)
def actualizar_cliente(
    id_cliente: int,
    payload: s.ClienteUpdate,
    usuario: m.Usuario = Depends(require_permiso("editar_cliente")),
    db: Session = Depends(get_db),
):
    cliente = (
        db.query(m.Cliente)
        .filter(m.Cliente.id == id_cliente, m.Cliente.id_empresa == usuario.id_empresa)
        .first()
    )
    if not cliente:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    _exigir_suyo(db, usuario, cliente.id)

    datos = payload.model_dump(exclude_unset=True, exclude={"conyuge"})

    for campo in ("nombres", "apellidos"):
        if campo in datos:
            valor = (datos[campo] or "").strip()
            if not valor:
                raise HTTPException(status_code=422, detail=f"El campo {campo} no puede quedar vacío")
            datos[campo] = valor

    if "tipo_documento" in datos:
        datos["tipo_documento"] = (datos["tipo_documento"] or "").strip().upper() or cliente.tipo_documento

    if "numero_documento" in datos:
        numero = (datos["numero_documento"] or "").strip()
        if not numero:
            raise HTTPException(status_code=422, detail="El número de documento no puede quedar vacío")
        repetido = (
            db.query(m.Cliente.id)
            .filter(
                m.Cliente.id_empresa == usuario.id_empresa,
                m.Cliente.numero_documento == numero,
                m.Cliente.id != id_cliente,
            )
            .first()
        )
        if repetido:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Ya existe otro cliente con ese documento")
        datos["numero_documento"] = numero

    if cliente.tipo_persona == "juridica" and (datos.get("razon_social") or "").strip():
        datos["nombres"] = datos["razon_social"].strip()

    # --- auditoría: lo que cambia en el cliente (antes de aplicar) ---
    cambios = aud.diferencias({c: getattr(cliente, c) for c in datos}, datos)

    for campo, valor in datos.items():
        setattr(cliente, campo, valor)

    # --- cónyuge ---
    conyuge_previo = db.query(m.ClienteConyuge).filter(m.ClienteConyuge.id_cliente == cliente.id).first()

    if "estado_civil" in datos and datos["estado_civil"] != "casado":
        # Dejó de ser casado: se elimina el cónyuge (queda guardado en la auditoría)
        if conyuge_previo:
            cambios["conyuge_eliminado"] = {c: getattr(conyuge_previo, c) for c in CAMPOS_CONYUGE}
            db.delete(conyuge_previo)
    elif "conyuge" in payload.model_fields_set and payload.conyuge is not None:
        nuevo = {
            c: (v.strip() if isinstance(v, str) else v)
            for c, v in ((c, getattr(payload.conyuge, c)) for c in CAMPOS_CONYUGE)
        }
        if conyuge_previo:
            antes = {c: getattr(conyuge_previo, c) for c in CAMPOS_CONYUGE}
            dif = aud.diferencias(antes, nuevo)
            if dif:
                cambios["conyuge"] = dif
        else:
            cambios["conyuge_agregado"] = nuevo
        _aplicar_conyuge(db, cliente, payload.conyuge)

    if cambios:
        aud.registrar(db, usuario, "cliente", cliente.id, "editar", cambios)

    db.commit()
    db.refresh(cliente)

    return (
        db.query(m.Cliente).options(joinedload(m.Cliente.conyuge)).filter(m.Cliente.id == cliente.id).first()
    )


@router.post("/{id_cliente}/conyuge-como-cliente", response_model=s.ClienteOut)
def conyuge_como_cliente(
    id_cliente: int,
    usuario: m.Usuario = Depends(require_permiso("crear_venta")),
    db: Session = Depends(get_db),
):
    """Convierte al cónyuge registrado en un Cliente propio, para que pueda ser
    titular o segundo comprador. Si ya existe como cliente, devuelve ese."""
    titular = (
        db.query(m.Cliente)
        .options(joinedload(m.Cliente.conyuge))
        .filter(m.Cliente.id == id_cliente, m.Cliente.id_empresa == usuario.id_empresa)
        .first()
    )
    if not titular:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    _exigir_suyo(db, usuario, titular.id)
    if not titular.conyuge:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Este cliente no tiene cónyuge registrado")

    cy = titular.conyuge
    documento = cy.numero_documento.strip()
    existente = (
        db.query(m.Cliente)
        .filter(m.Cliente.id_empresa == usuario.id_empresa, m.Cliente.numero_documento == documento)
        .first()
    )
    id_resultado = existente.id if existente else None

    if not existente:
        nuevo = m.Cliente(
            id_empresa=usuario.id_empresa,
            id_usuario_registro=usuario.id,
            tipo_persona="natural",
            tipo_documento="DNI",
            numero_documento=documento,
            nombres=cy.nombres,
            apellidos=cy.apellidos,
            telefono=cy.telefono or titular.telefono,
            direccion=cy.direccion or titular.direccion,
            dni_frente_url=cy.dni_frente_url,
            dni_reverso_url=cy.dni_reverso_url,
            estado_civil="casado",
        )
        db.add(nuevo)
        db.flush()
        # Cónyuge en espejo: ella queda casada con el titular (solo si el titular es persona natural)
        if titular.tipo_persona == "natural":
            db.add(m.ClienteConyuge(
                id_cliente=nuevo.id,
                nombres=titular.nombres,
                apellidos=titular.apellidos,
                numero_documento=titular.numero_documento,
                telefono=titular.telefono,
                direccion=titular.direccion,
                dni_frente_url=titular.dni_frente_url,
                dni_reverso_url=titular.dni_reverso_url,
            ))
        db.commit()
        id_resultado = nuevo.id

    return (
        db.query(m.Cliente)
        .options(joinedload(m.Cliente.conyuge))
        .filter(m.Cliente.id == id_resultado)
        .first()
    )



class ReasignarClienteIn(BaseModel):
    id_usuario: int
    motivo: str = Field(min_length=5, max_length=300)


@router.post("/{id_cliente}/reasignar", response_model=s.ClienteOut)
def reasignar_cliente(
    id_cliente: int,
    payload: ReasignarClienteIn,
    usuario: m.Usuario = Depends(require_permiso("reasignar_cliente")),
    db: Session = Depends(get_db),
):
    """Pasa el cliente a otro ejecutivo. Requiere el permiso reasignar_cliente. Queda en auditoría."""

    cliente = (
        db.query(m.Cliente)
        .filter(m.Cliente.id == id_cliente, m.Cliente.id_empresa == usuario.id_empresa)
        .first()
    )
    if not cliente:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    nuevo = (
        db.query(m.Usuario)
        .filter(
            m.Usuario.id == payload.id_usuario,
            m.Usuario.id_empresa == usuario.id_empresa,
            m.Usuario.activo.is_(True),
        )
        .first()
    )
    if not nuevo:
        raise HTTPException(status_code=404, detail="Usuario no encontrado")
    if cliente.id_usuario_registro == nuevo.id:
        raise HTTPException(status_code=409, detail="El cliente ya está asignado a ese usuario")

    aud.registrar(
        db, usuario, "cliente", cliente.id, "reasignar",
        {
            "ejecutivo_anterior": cliente.registrador.nombre if cliente.registrador else None,
            "ejecutivo_nuevo": nuevo.nombre,
            "motivo": payload.motivo.strip(),
        },
    )
    cliente.id_usuario_registro = nuevo.id
    db.commit()

    return (
        db.query(m.Cliente).options(joinedload(m.Cliente.conyuge)).filter(m.Cliente.id == cliente.id).first()
    )


@router.delete("/{id_cliente}", status_code=status.HTTP_204_NO_CONTENT)
def eliminar_cliente(
    id_cliente: int,
    usuario: m.Usuario = Depends(require_permiso("reasignar_cliente")),
    db: Session = Depends(get_db),
):
    cliente = (
        db.query(m.Cliente)
        .filter(m.Cliente.id == id_cliente, m.Cliente.id_empresa == usuario.id_empresa)
        .first()
    )
    if not cliente:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    _exigir_suyo(db, usuario, cliente.id)

    en_uso = (
        db.query(m.Separacion.id).filter(m.Separacion.id_cliente == id_cliente).first()
        or db.query(m.VentaCliente.id_venta).filter(m.VentaCliente.id_cliente == id_cliente).first()
        or db.query(m.ContratoCliente.id_contrato).filter(m.ContratoCliente.id_cliente == id_cliente).first()
        or db.query(m.Proforma.id).filter(m.Proforma.id_cliente == id_cliente).first()
    )
    if en_uso:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="El cliente ya tiene separaciones, ventas, contratos o proformas. No se puede eliminar; desactívalo.",
        )

    snapshot = {
        "tipo_documento": cliente.tipo_documento,
        "numero_documento": cliente.numero_documento,
        "nombres": cliente.nombres,
        "apellidos": cliente.apellidos,
        "razon_social": cliente.razon_social,
    }
    conyuge = db.query(m.ClienteConyuge).filter(m.ClienteConyuge.id_cliente == id_cliente).first()
    if conyuge:
        snapshot["conyuge"] = {c: getattr(conyuge, c) for c in CAMPOS_CONYUGE}
        db.delete(conyuge)   # explícito: la relación ORM no tiene cascade

    aud.registrar(db, usuario, "cliente", cliente.id, "eliminar", snapshot)
    db.delete(cliente)
    db.commit()