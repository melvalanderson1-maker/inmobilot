"""Reportes / Dashboard. Va en: app/routers/reportes.py"""
from datetime import date, timedelta
from typing import Literal, Optional

from dateutil.relativedelta import relativedelta
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import Date, cast, func, literal_column, or_
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.deps import get_ids_proyectos_usuario, require_modulo
from app.models import models as m
from app.services.separacion_service import hoy_peru

router = APIRouter(prefix="/reportes", tags=["reportes"])

Agrupar = Literal["dia", "semana", "mes", "anio"]
UNIDAD = {"dia": "day", "semana": "week", "mes": "month", "anio": "year"}
SEP = m.EstadoSeparacionEnum
VENTAS_NULAS = [m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada]


def _inicio(d: date, agrupar: str) -> date:
    if agrupar == "semana":
        return d - timedelta(days=d.weekday())
    if agrupar == "mes":
        return d.replace(day=1)
    if agrupar == "anio":
        return d.replace(month=1, day=1)
    return d


def _periodos(desde: date, hasta: date, agrupar: str) -> list[date]:
    paso = {
        "dia": relativedelta(days=1), "semana": relativedelta(weeks=1),
        "mes": relativedelta(months=1), "anio": relativedelta(years=1),
    }[agrupar]
    salida, actual = [], _inicio(desde, agrupar)
    while actual <= hasta:
        salida.append(actual)
        actual += paso
    return salida


def _serie(query, columna, monto, agrupar, desde, hasta) -> list[dict]:
    """Cantidad y monto por periodo, rellenando con 0 los periodos vacíos."""
    periodo = cast(func.date_trunc(literal_column(f"'{UNIDAD[agrupar]}'"), columna), Date)
    filas = (
        query.filter(columna >= desde, columna < hasta + timedelta(days=1))
        .with_entities(periodo, func.count(), func.coalesce(func.sum(monto), 0))
        .group_by(periodo)
        .all()
    )
    datos = {p: (n, float(total)) for p, n, total in filas}
    return [
        {"periodo": p.isoformat(), "cantidad": datos.get(p, (0, 0))[0], "monto": datos.get(p, (0, 0.0))[1]}
        for p in _periodos(desde, hasta, agrupar)
    ]


def _suma(query, columna) -> float:
    return float(query.with_entities(func.coalesce(func.sum(columna), 0)).scalar() or 0)


def _valor(x):
    return getattr(x, "value", x)


@router.get("/dashboard")
def dashboard(
    id_proyecto: int,
    desde: Optional[date] = None,
    hasta: Optional[date] = None,
    agrupar: Agrupar = "mes",
    id_ejecutivo: Optional[int] = None,
    usuario: m.Usuario = Depends(require_modulo("reportes")),
    db: Session = Depends(get_db),
):
    permitidos = get_ids_proyectos_usuario(db, usuario)
    if permitidos is not None and id_proyecto not in permitidos:
        raise HTTPException(status_code=403, detail="No tienes acceso a este proyecto")

    hoy = hoy_peru()
    hasta = hasta or hoy
    desde = desde or (hasta.replace(day=1) - relativedelta(months=11))
    if desde > hasta:
        raise HTTPException(status_code=422, detail="La fecha inicial no puede ser mayor a la final")
    if agrupar == "dia" and (hasta - desde).days > 370:
        raise HTTPException(status_code=422, detail="Por día, elige un rango de máximo un año")

    # Un ejecutivo solo ve lo suyo
    if usuario.rol.clave == "ejecutivo_ventas":
        id_ejecutivo = usuario.id
    emp = usuario.id_empresa

    # ------------------------------------------------ consultas base
    lotes = db.query(m.Lote).filter(m.Lote.id_proyecto == id_proyecto, m.Lote.activo.is_(True))

    seps = db.query(m.Separacion).filter(
        m.Separacion.id_empresa == emp, m.Separacion.id_proyecto == id_proyecto
    )
    # La venta es del ejecutivo que separó; si fue directa, de quien la registró
    vendedor = func.coalesce(m.Separacion.id_ejecutivo, m.Venta.id_usuario_registro)
    ventas = (
        db.query(m.Venta)
        .outerjoin(m.Separacion, m.Separacion.id == m.Venta.id_separacion)
        .filter(
            m.Venta.id_empresa == emp, m.Venta.id_proyecto == id_proyecto,
            m.Venta.estado.notin_(VENTAS_NULAS),
        )
    )
    contratos = db.query(m.Contrato).filter(
        m.Contrato.id_empresa == emp, m.Contrato.id_proyecto == id_proyecto,
        m.Contrato.estado != m.EstadoContratoEnum.anulado,
    )
    if id_ejecutivo:
        seps = seps.filter(m.Separacion.id_ejecutivo == id_ejecutivo)
        ventas = ventas.filter(vendedor == id_ejecutivo)
        contratos = contratos.filter(m.Contrato.id_usuario_registro == id_ejecutivo)

    seps_validas = seps.filter(m.Separacion.estado.notin_([SEP.rechazada, SEP.anulada]))
    ids_contratos = contratos.with_entities(m.Contrato.id)

    # ------------------------------------------------ inventario (foto actual)
    por_estado = {
        _valor(e): {"cantidad": n, "valor": float(v)}
        for e, n, v in lotes.with_entities(
            m.Lote.estado, func.count(), func.coalesce(func.sum(m.Lote.precio_total_contado), 0)
        ).group_by(m.Lote.estado).all()
    }
    inventario = {
        "total": sum(x["cantidad"] for x in por_estado.values()),
        **{e.value: por_estado.get(e.value, {"cantidad": 0, "valor": 0.0}) for e in m.EstadoLoteEnum},
    }

    # ------------------------------------------------ dinero (foto actual)
    pagos = db.query(m.Pago).filter(m.Pago.id_contrato.in_(ids_contratos))

    # Separaciones con dinero ya validado por Caja y aún sin convertir en venta
    seps_caja = seps.filter(m.Separacion.estado.in_([SEP.pendiente_facturacion, SEP.vigente, SEP.vencida]))
    devuelto = _suma(
        db.query(m.Devolucion).filter(
            m.Devolucion.id_separacion.in_(seps_caja.with_entities(m.Separacion.id)),
            m.Devolucion.estado.in_(["pendiente_facturacion", "completada"]),
        ),
        m.Devolucion.monto,
    )

    C = m.CronogramaPago
    abiertos = contratos.filter(
        m.Contrato.estado != m.EstadoContratoEnum.cancelado,
        or_(m.Contrato.forma_pago == m.FormaPagoEnum.credito, m.Contrato.saldo_financiado > 0),
    )
    cuotas = (
        db.query(C.id_contrato.label("id"), func.sum(C.monto_cuota).label("s"))
        .filter(C.requiere_pago.is_(True)).group_by(C.id_contrato).subquery()
    )
    pagado = (
        db.query(m.Pago.id_contrato.label("id"), func.sum(m.Pago.monto).label("s"))
        .filter(m.Pago.estado == "validado", m.Pago.tipo.notin_(["inicial", "contado"]))
        .group_by(m.Pago.id_contrato).subquery()
    )
    amort = (
        db.query(m.Pago.id_contrato.label("id"), func.sum(m.Pago.monto).label("s"))
        .filter(m.Pago.estado == "validado", m.Pago.tipo == "amortizacion")
        .group_by(m.Pago.id_contrato).subquery()
    )
    # Misma fórmula que /cobranza/paginado, para que los números cuadren
    saldo = func.greatest(
        func.coalesce(cuotas.c.s, 0) + func.coalesce(amort.c.s, 0) - func.coalesce(pagado.c.s, 0), 0
    )
    por_forma = {
        _valor(f): float(t or 0)
        for f, t in abiertos.outerjoin(cuotas, cuotas.c.id == m.Contrato.id)
        .outerjoin(pagado, pagado.c.id == m.Contrato.id)
        .outerjoin(amort, amort.c.id == m.Contrato.id)
        .with_entities(m.Contrato.forma_pago, func.sum(saldo))
        .group_by(m.Contrato.forma_pago).all()
    }

    pendientes = db.query(C).filter(
        C.id_contrato.in_(abiertos.with_entities(m.Contrato.id)),
        C.requiere_pago.is_(True), C.estado != m.EstadoCuotaEnum.pagada,
    )
    falta = C.monto_cuota - func.coalesce(C.monto_pagado, 0)
    validados = pagos.filter(m.Pago.estado == "validado")
    cobrado_pagos = _suma(validados, m.Pago.monto)
    cobrado_seps = _suma(seps_caja, m.Separacion.importe) - devuelto

    dinero = {
        "cobrado_total": cobrado_pagos + cobrado_seps,
        "cobrado_pagos": cobrado_pagos,
        "cobrado_separaciones": cobrado_seps,
        "en_caja": _suma(pagos.filter(m.Pago.estado == "pendiente_caja"), m.Pago.monto),
        "por_facturar": _suma(pagos.filter(m.Pago.estado == "pendiente_facturacion"), m.Pago.monto),
        "por_cobrar": sum(por_forma.values()),
        "en_financiamiento": por_forma.get("credito", 0.0),
        "saldo_contado": por_forma.get("contado", 0.0),
        "vencido": _suma(pendientes.filter(C.fecha_pago_programada < hoy), falta),
    }

    # ------------------------------------------------ series del periodo
    fecha_venta = func.timezone(
        literal_column("'America/Lima'"), func.timezone(literal_column("'UTC'"), m.Venta.created_at)
    )
    series = {
        "separaciones": _serie(seps_validas, m.Separacion.fecha_inicio, m.Separacion.importe, agrupar, desde, hasta),
        "ventas": _serie(ventas, fecha_venta, m.Venta.precio_total, agrupar, desde, hasta),
        "contratos": _serie(contratos, m.Contrato.fecha_contrato, m.Contrato.precio_total, agrupar, desde, hasta),
        "cobrado": _serie(validados, m.Pago.fecha_pago, m.Pago.monto, agrupar, desde, hasta),
    }
    # Lo que toca cobrar en los próximos 12 meses
    proyeccion = _serie(
        pendientes, C.fecha_pago_programada, falta, "mes", hoy, hoy + relativedelta(months=11, day=31)
    )

    # ------------------------------------------------ ranking de ejecutivos
    def por_usuario(query, columna, monto=None) -> dict:
        total = func.coalesce(func.sum(monto), 0) if monto is not None else literal_column("0")
        return {
            i: (n, float(t))
            for i, n, t in query.with_entities(columna, func.count(), total).group_by(columna).all()
            if i
        }

    clientes = db.query(m.Cliente).filter(m.Cliente.id_empresa == emp, m.Cliente.activo.is_(True))
    if id_ejecutivo:
        clientes = clientes.filter(m.Cliente.id_usuario_registro == id_ejecutivo)
    en_rango = lambda col: (col >= desde, col < hasta + timedelta(days=1))

    r_cli = por_usuario(clientes, m.Cliente.id_usuario_registro)
    r_sep = por_usuario(seps_validas.filter(*en_rango(m.Separacion.fecha_inicio)),
                        m.Separacion.id_ejecutivo, m.Separacion.importe)
    r_ven = por_usuario(ventas.filter(*en_rango(fecha_venta)), vendedor, m.Venta.precio_total)

    ids = set(r_cli) | set(r_sep) | set(r_ven)
    nombres = dict(db.query(m.Usuario.id, m.Usuario.nombre).filter(m.Usuario.id.in_(ids)).all()) if ids else {}
    ejecutivos = sorted(
        (
            {
                "id": i, "nombre": nombres.get(i, "Sin nombre"),
                "clientes": r_cli.get(i, (0, 0))[0],
                "separaciones": r_sep.get(i, (0, 0))[0],
                "ventas": r_ven.get(i, (0, 0))[0],
                "monto_vendido": r_ven.get(i, (0, 0.0))[1],
            }
            for i in ids
        ),
        key=lambda x: (-x["monto_vendido"], -x["separaciones"], -x["clientes"]),
    )

    return {
        "filtros": {"desde": desde, "hasta": hasta, "agrupar": agrupar, "id_ejecutivo": id_ejecutivo},
        "lotes": inventario,
        "dinero": dinero,
        "separaciones_por_estado": {
            _valor(e): n
            for e, n in seps.filter(*en_rango(m.Separacion.fecha_inicio))
            .with_entities(m.Separacion.estado, func.count())
            .group_by(m.Separacion.estado).all()
        },
        "series": series,
        "proyeccion_cobros": proyeccion,
        "ejecutivos": ejecutivos,
        "total_clientes": clientes.count(),
    }