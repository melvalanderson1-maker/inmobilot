from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import and_, case, exists, func, or_
from sqlalchemy.orm import Session, joinedload, selectinload

from app.core.database import get_db
from app.deps import require_permiso
from app.models import models as m
from app.schemas import schemas as s
from app.services import venta_service as venta_svc
from app.services.separacion_service import hoy_peru
from app.sockets import notificar_pago_registrado, notificar_venta

from app.services import auditoria as aud

router = APIRouter(prefix="/cobranza", tags=["cobranza"])

Q2 = Decimal("0.01")
CERO = Decimal("0")


def _total_pagado(db: Session, id_contrato: int) -> Decimal:
    total = (
        db.query(func.coalesce(func.sum(m.Pago.monto), 0))
        .filter(
            m.Pago.id_contrato == id_contrato,
            m.Pago.estado == "validado",
            m.Pago.tipo.notin_(["inicial", "contado"]),
        )
        .scalar()
    )
    return Decimal(str(total))


def _total_amortizado(db: Session, id_contrato: int) -> Decimal:
    """Abonos a capital ya validados. El cronograma pendiente se recalcula SIN ellos, así que se suman al total a cobrar."""
    total = (
        db.query(func.coalesce(func.sum(m.Pago.monto), 0))
        .filter(m.Pago.id_contrato == id_contrato, m.Pago.estado == "validado", m.Pago.tipo == "amortizacion")
        .scalar()
    )
    return Decimal(str(total))


def _total_a_cobrar(contrato: m.Contrato) -> Decimal:
    """Suma de las cuotas (incluye interés, si lo hay)."""
    return sum((q.monto_cuota for q in contrato.cronograma if q.requiere_pago), CERO)


def _cargar_contrato(db: Session, id_contrato: int, usuario: m.Usuario) -> m.Contrato:
    contrato = (
        db.query(m.Contrato)
        .options(selectinload(m.Contrato.cronograma))
        .filter(m.Contrato.id == id_contrato, m.Contrato.id_empresa == usuario.id_empresa)
        .first()
    )
    if not contrato:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contrato no encontrado")
    venta_svc.validar_acceso_proyecto(db, usuario, contrato.id_proyecto)
    return contrato


def _conflicto(detalle: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detalle)




def _estado_visible(c: m.Contrato, cuotas: list, pendientes: list) -> str:
    """Estado que se muestra en Cobranza: un contrato con todas sus cuotas pagadas figura como
    cancelado aunque aún no se haya cerrado formalmente."""
    if c.estado == m.EstadoContratoEnum.cancelado:
        return "cancelado"
    if c.estado in (m.EstadoContratoEnum.vigente, m.EstadoContratoEnum.moroso) and cuotas and not pendientes:
        return "cancelado"
    return c.estado.value
# ---------------------------------------------------------------- resumen --

@router.get("/resumen", response_model=list[s.CobranzaFilaOut])
def resumen_cobranza(
    id_proyecto: int,
    usuario: m.Usuario = Depends(require_permiso("ver_cobranza")),
    db: Session = Depends(get_db),
):
    venta_svc.validar_acceso_proyecto(db, usuario, id_proyecto)
    hoy = hoy_peru()

    contratos = (
        db.query(m.Contrato)
        .options(
            joinedload(m.Contrato.lote),
            joinedload(m.Contrato.registrador),
            selectinload(m.Contrato.clientes_rel).joinedload(m.ContratoCliente.cliente),
            selectinload(m.Contrato.cronograma),
        )
        .filter(
            m.Contrato.id_empresa == usuario.id_empresa,
            m.Contrato.id_proyecto == id_proyecto,
            m.Contrato.estado != m.EstadoContratoEnum.anulado,
            or_(m.Contrato.forma_pago == m.FormaPagoEnum.credito, m.Contrato.saldo_financiado > 0),
        )
        .all()
    )
    ids = [c.id for c in contratos]
    pagado: dict = {}
    ventas: dict = {}
    amortizado: dict = {}
    iniciales: dict = {}
    if ids:
        pagado = dict(
            db.query(m.Pago.id_contrato, func.sum(m.Pago.monto))
            .filter(
                m.Pago.id_contrato.in_(ids),
                m.Pago.estado == "validado",
                m.Pago.tipo.notin_(["inicial", "contado"]),
            )
            .group_by(m.Pago.id_contrato)
            .all()
        )
        ventas = dict(db.query(m.Venta.id_contrato, m.Venta.id).filter(m.Venta.id_contrato.in_(ids)).all())
        amortizado = dict(
            db.query(m.Pago.id_contrato, func.sum(m.Pago.monto))
            .filter(m.Pago.id_contrato.in_(ids), m.Pago.estado == "validado", m.Pago.tipo == "amortizacion")
            .group_by(m.Pago.id_contrato)
            .all()
        )
        iniciales = dict(
            db.query(m.Pago.id_contrato, func.sum(m.Pago.monto))
            .filter(
                m.Pago.id_contrato.in_(ids),
                m.Pago.estado == "validado",
                m.Pago.tipo.in_(["inicial", "contado"]),
            )
            .group_by(m.Pago.id_contrato)
            .all()
        )

    filas: list[s.CobranzaFilaOut] = []
    for c in contratos:
        cuotas = sorted((q for q in c.cronograma if q.requiere_pago), key=lambda q: q.numero_cuota)
        pendientes = [q for q in cuotas if q.estado != m.EstadoCuotaEnum.pagada]
        vencidas = [q for q in pendientes if q.fecha_pago_programada < hoy]
        monto_vencido = sum((q.monto_cuota - (q.monto_pagado or CERO) for q in vencidas), CERO)
        proxima = pendientes[0] if pendientes else None

        titular = next((vc.cliente for vc in c.clientes_rel if vc.rol == m.RolClienteContratoEnum.titular), None)
        if titular is None and c.clientes_rel:
            titular = c.clientes_rel[0].cliente
        if titular is None:
            continue
        nombre = (titular.razon_social or titular.nombres) if titular.tipo_persona == "juridica" else f"{titular.nombres} {titular.apellidos}"
        documento = titular.ruc if titular.tipo_persona == "juridica" else titular.numero_documento

        total_pagado = Decimal(str(pagado.get(c.id, 0)))
        filas.append(s.CobranzaFilaOut(
            id_contrato=c.id,
            numero_contrato=c.numero_contrato,
            id_venta=ventas.get(c.id),
            lote_codigo=c.lote.codigo if c.lote else None,
            cliente_nombre=nombre or "",
            cliente_documento=documento or "",
            cliente_telefono=titular.telefono,
            cliente_representante=titular.representante_legal if titular.tipo_persona == "juridica" else None,
            precio_total=c.precio_total,
            inicial_abonado=c.inicial_abonado or CERO,
            total_pagado=total_pagado,
            inicial_pagado=Decimal(str(iniciales.get(c.id, 0))),
            ejecutivo_nombre=c.registrador.nombre if c.registrador else None,
            saldo_pendiente=max(sum((q.monto_cuota for q in cuotas), CERO) + Decimal(str(amortizado.get(c.id, 0))) - total_pagado, CERO),
            monto_vencido=monto_vencido,
            cuotas_total=len(cuotas),
            cuotas_pagadas=len(cuotas) - len(pendientes),
            cuotas_vencidas=len(vencidas),
            proxima_fecha=proxima.fecha_pago_programada if proxima else None,
            proxima_monto=(proxima.monto_cuota - (proxima.monto_pagado or CERO)) if proxima else None,
            dias_atraso=(hoy - vencidas[0].fecha_pago_programada).days if vencidas else 0,
            estado=_estado_visible(c, cuotas, pendientes),
            falta_cerrar=(
                c.estado != m.EstadoContratoEnum.cancelado
                and _estado_visible(c, cuotas, pendientes) == "cancelado"
            ),
        ))

    filas.sort(key=lambda f: -f.dias_atraso)
    return filas


# ------------------------------------------------------------- paginado --

def _filas_cobranza(db: Session, contratos: list, hoy) -> list[s.CobranzaFilaOut]:
    """Arma las filas de solo los contratos de la página (carga su cronograma, no el de todo el proyecto)."""
    if not contratos:
        return []
    ids = [c.id for c in contratos]
    pagado = dict(
        db.query(m.Pago.id_contrato, func.sum(m.Pago.monto))
        .filter(m.Pago.id_contrato.in_(ids), m.Pago.estado == "validado", m.Pago.tipo.notin_(["inicial", "contado"]))
        .group_by(m.Pago.id_contrato)
        .all()
    )
    ventas = dict(db.query(m.Venta.id_contrato, m.Venta.id).filter(m.Venta.id_contrato.in_(ids)).all())
    amortizado = dict(
        db.query(m.Pago.id_contrato, func.sum(m.Pago.monto))
        .filter(m.Pago.id_contrato.in_(ids), m.Pago.estado == "validado", m.Pago.tipo == "amortizacion")
        .group_by(m.Pago.id_contrato)
        .all()
    )
    iniciales = dict(
        db.query(m.Pago.id_contrato, func.sum(m.Pago.monto))
        .filter(m.Pago.id_contrato.in_(ids), m.Pago.estado == "validado", m.Pago.tipo.in_(["inicial", "contado"]))
        .group_by(m.Pago.id_contrato)
        .all()
    )

    filas: list[s.CobranzaFilaOut] = []
    for c in contratos:
        cuotas = sorted((q for q in c.cronograma if q.requiere_pago), key=lambda q: q.numero_cuota)
        pendientes = [q for q in cuotas if q.estado != m.EstadoCuotaEnum.pagada]
        vencidas = [q for q in pendientes if q.fecha_pago_programada < hoy]
        monto_vencido = sum((q.monto_cuota - (q.monto_pagado or CERO) for q in vencidas), CERO)
        proxima = pendientes[0] if pendientes else None

        titular = next((vc.cliente for vc in c.clientes_rel if vc.rol == m.RolClienteContratoEnum.titular), None)
        if titular is None and c.clientes_rel:
            titular = c.clientes_rel[0].cliente
        nombre = documento = ""
        telefono = representante = None
        if titular is not None:
            if titular.tipo_persona == "juridica":
                nombre = titular.razon_social or titular.nombres or ""
                documento = titular.ruc or ""
                representante = titular.representante_legal
            else:
                nombre = f"{titular.nombres} {titular.apellidos}"
                documento = titular.numero_documento or ""
            telefono = titular.telefono

        total_pagado = Decimal(str(pagado.get(c.id, 0)))
        filas.append(s.CobranzaFilaOut(
            id_contrato=c.id,
            numero_contrato=c.numero_contrato,
            id_venta=ventas.get(c.id),
            lote_codigo=c.lote.codigo if c.lote else None,
            cliente_nombre=nombre,
            cliente_documento=documento,
            cliente_telefono=telefono,
            cliente_representante=representante,
            precio_total=c.precio_total,
            inicial_abonado=c.inicial_abonado or CERO,
            total_pagado=total_pagado,
            inicial_pagado=Decimal(str(iniciales.get(c.id, 0))),
            ejecutivo_nombre=c.registrador.nombre if c.registrador else None,
            saldo_pendiente=max(sum((q.monto_cuota for q in cuotas), CERO) + Decimal(str(amortizado.get(c.id, 0))) - total_pagado, CERO),
            monto_vencido=monto_vencido,
            cuotas_total=len(cuotas),
            cuotas_pagadas=len(cuotas) - len(pendientes),
            cuotas_vencidas=len(vencidas),
            proxima_fecha=proxima.fecha_pago_programada if proxima else None,
            proxima_monto=(proxima.monto_cuota - (proxima.monto_pagado or CERO)) if proxima else None,
            dias_atraso=(hoy - vencidas[0].fecha_pago_programada).days if vencidas else 0,
            estado=_estado_visible(c, cuotas, pendientes),
            falta_cerrar=(
                c.estado != m.EstadoContratoEnum.cancelado
                and _estado_visible(c, cuotas, pendientes) == "cancelado"
            ),
        ))
    return filas


@router.get("/paginado")
def resumen_cobranza_paginado(
    id_proyecto: int,
    filtro: str = "todos",
    vence_desde: Optional[date] = None,
    vence_hasta: Optional[date] = None,
    incluir_atrasadas: bool = False,
    solo_cancelan: bool = False,
    q: Optional[str] = None,
    pagina: int = 1,
    por_pagina: int = 20,
    usuario: m.Usuario = Depends(require_permiso("ver_cobranza")),
    db: Session = Depends(get_db),
):
    venta_svc.validar_acceso_proyecto(db, usuario, id_proyecto)
    hoy = hoy_peru()
    por_pagina = max(1, min(por_pagina, 100))
    C = m.CronogramaPago

    # Agregados en SQL: nada de cargar todos los cronogramas
    venc = (
        db.query(
            C.id_contrato.label("id_contrato"),
            func.count(C.id).label("n_venc"),
            func.sum(C.monto_cuota - func.coalesce(C.monto_pagado, 0)).label("monto_venc"),
            func.min(C.fecha_pago_programada).label("primera"),
        )
        .filter(C.requiere_pago.is_(True), C.estado != m.EstadoCuotaEnum.pagada, C.fecha_pago_programada < hoy)
        .group_by(C.id_contrato)
        .subquery()
    )
    cuotas_sum = (
        db.query(C.id_contrato.label("id_contrato"), func.sum(C.monto_cuota).label("s"))
        .filter(C.requiere_pago.is_(True))
        .group_by(C.id_contrato)
        .subquery()
    )
    pagado_sum = (
        db.query(m.Pago.id_contrato.label("id_contrato"), func.sum(m.Pago.monto).label("s"))
        .filter(m.Pago.estado == "validado", m.Pago.tipo.notin_(["inicial", "contado"]))
        .group_by(m.Pago.id_contrato)
        .subquery()
    )
    amort_sum = (
        db.query(m.Pago.id_contrato.label("id_contrato"), func.sum(m.Pago.monto).label("s"))
        .filter(m.Pago.estado == "validado", m.Pago.tipo == "amortizacion")
        .group_by(m.Pago.id_contrato)
        .subquery()
    )

    # ---- Periodo: contratos con alguna cuota pendiente que vence entre vence_desde y vence_hasta ----
    rango = None
    despues = None
    if vence_hasta:
        if vence_desde and vence_desde > vence_hasta:
            raise HTTPException(status_code=422, detail="La fecha inicial no puede ser mayor a la final")
        falta_c = C.monto_cuota - func.coalesce(C.monto_pagado, 0)
        cond_rango = [
            C.requiere_pago.is_(True),
            C.estado != m.EstadoCuotaEnum.pagada,
            C.fecha_pago_programada <= vence_hasta,
        ]
        if vence_desde and not incluir_atrasadas:
            cond_rango.append(C.fecha_pago_programada >= vence_desde)
        rango = (
            db.query(
                C.id_contrato.label("id_contrato"),
                func.count(C.id).label("n"),
                func.sum(falta_c).label("monto"),
                func.min(C.fecha_pago_programada).label("primera"),
            )
            .filter(*cond_rango)
            .group_by(C.id_contrato)
            .subquery()
        )
        # Cuotas pendientes DESPUÉS del periodo: si no hay ninguna, el cliente cancela el lote en este periodo
        despues = (
            db.query(C.id_contrato.label("id_contrato"))
            .filter(
                C.requiere_pago.is_(True),
                C.estado != m.EstadoCuotaEnum.pagada,
                C.fecha_pago_programada > vence_hasta,
            )
            .group_by(C.id_contrato)
            .subquery()
        )

    condiciones = [
        m.Contrato.id_empresa == usuario.id_empresa,
        m.Contrato.id_proyecto == id_proyecto,
        m.Contrato.estado != m.EstadoContratoEnum.anulado,
        or_(m.Contrato.forma_pago == m.FormaPagoEnum.credito, m.Contrato.saldo_financiado > 0),
    ]
    # Pagado del todo = cancelado, o con todas sus cuotas pagadas (aunque no se haya cerrado)
    tiene_cuotas = exists().where(C.id_contrato == m.Contrato.id, C.requiere_pago.is_(True))
    hay_pendientes = exists().where(
        C.id_contrato == m.Contrato.id,
        C.requiere_pago.is_(True),
        C.estado != m.EstadoCuotaEnum.pagada,
    )
    pagado_total = or_(
        m.Contrato.estado == m.EstadoContratoEnum.cancelado,
        and_(tiene_cuotas, ~hay_pendientes),
    )
    activo = ~pagado_total

    # ---- KPIs de todo el proyecto ----
    saldo = func.greatest(
        func.coalesce(cuotas_sum.c.s, 0) + func.coalesce(amort_sum.c.s, 0) - func.coalesce(pagado_sum.c.s, 0), 0
    )
    k = (
        db.query(
            func.coalesce(func.sum(case((activo, saldo), else_=0)), 0),
            func.coalesce(func.sum(venc.c.monto_venc), 0),
            func.count(case((venc.c.n_venc > 0, 1))),
            func.count(case((activo, 1))),
        )
        .select_from(m.Contrato)
        .outerjoin(venc, venc.c.id_contrato == m.Contrato.id)
        .outerjoin(cuotas_sum, cuotas_sum.c.id_contrato == m.Contrato.id)
        .outerjoin(pagado_sum, pagado_sum.c.id_contrato == m.Contrato.id)
        .outerjoin(amort_sum, amort_sum.c.id_contrato == m.Contrato.id)
        .filter(*condiciones)
        .one()
    )

    periodo = None
    if rango is not None:
        p = (
            db.query(
                func.count(),
                func.coalesce(func.sum(rango.c.monto), 0),
                func.count(case((despues.c.id_contrato.is_(None), 1))),
                func.coalesce(func.sum(case((despues.c.id_contrato.is_(None), rango.c.monto), else_=0)), 0),
            )
            .select_from(m.Contrato)
            .join(rango, rango.c.id_contrato == m.Contrato.id)
            .outerjoin(despues, despues.c.id_contrato == m.Contrato.id)
            .filter(*condiciones, activo)
            .one()
        )
        periodo = {
            "n_contratos": p[0],
            "monto": float(p[1] or 0),
            "n_cancelan": p[2],
            "monto_cancelan": float(p[3] or 0),
            "desde": vence_desde,
            "hasta": vence_hasta,
            "incluir_atrasadas": incluir_atrasadas,
        }

    # ---- lista filtrada ----
    lista = (
        db.query(m.Contrato.id)
        .join(m.Lote, m.Lote.id == m.Contrato.id_lote)
        .outerjoin(m.Usuario, m.Usuario.id == m.Contrato.id_usuario_registro)
        .outerjoin(venc, venc.c.id_contrato == m.Contrato.id)
        .filter(*condiciones)
    )
    if filtro == "vencidos":
        lista = lista.filter(venc.c.n_venc > 0)
    elif filtro == "al_dia":
        lista = lista.filter(venc.c.n_venc.is_(None), activo)
    elif filtro == "cancelados":
        lista = lista.filter(pagado_total)
    if rango is not None:
        lista = (
            lista.join(rango, rango.c.id_contrato == m.Contrato.id)
            .outerjoin(despues, despues.c.id_contrato == m.Contrato.id)
            .filter(activo)
        )
        if solo_cancelan:
            lista = lista.filter(despues.c.id_contrato.is_(None))
    for palabra in (q or "").split():
        t = f"%{palabra}%"
        cliente_ok = exists().where(
            m.ContratoCliente.id_contrato == m.Contrato.id,
            m.Cliente.id == m.ContratoCliente.id_cliente,
            or_(
                m.Cliente.nombres.ilike(t),
                m.Cliente.apellidos.ilike(t),
                m.Cliente.numero_documento.ilike(t),
                m.Cliente.razon_social.ilike(t),
                m.Cliente.ruc.ilike(t),
                m.Cliente.telefono.ilike(t),
                m.Cliente.representante_legal.ilike(t),
            ),
        )
        lista = lista.filter(
            or_(m.Contrato.numero_contrato.ilike(t), m.Lote.codigo.ilike(t), m.Usuario.nombre.ilike(t), cliente_ok)
        )

    orden_sql = (
        (rango.c.primera.asc(), m.Contrato.id.desc())
        if rango is not None
        else (venc.c.primera.asc().nullslast(), m.Contrato.id.desc())
    )
    total = lista.count()
    paginas = max(1, -(-total // por_pagina))
    pagina = min(max(1, pagina), paginas)
    ids = [
        r[0]
        for r in lista.order_by(*orden_sql)
        .offset((pagina - 1) * por_pagina)
        .limit(por_pagina)
        .all()
    ]

    contratos = []
    if ids:
        contratos = (
            db.query(m.Contrato)
            .options(
                joinedload(m.Contrato.lote),
                joinedload(m.Contrato.registrador),
                selectinload(m.Contrato.clientes_rel).joinedload(m.ContratoCliente.cliente),
                selectinload(m.Contrato.cronograma),
            )
            .filter(m.Contrato.id.in_(ids))
            .all()
        )
        orden = {i: n for n, i in enumerate(ids)}
        contratos.sort(key=lambda c: orden[c.id])

    items = _filas_cobranza(db, contratos, hoy)
    if vence_hasta:
        por_id = {c.id: c for c in contratos}
        for f in items:
            c = por_id.get(f.id_contrato)
            if not c:
                continue
            pend = [q for q in c.cronograma if q.requiere_pago and q.estado != m.EstadoCuotaEnum.pagada]
            en_rango = [
                q for q in pend
                if q.fecha_pago_programada <= vence_hasta
                and (incluir_atrasadas or not vence_desde or q.fecha_pago_programada >= vence_desde)
            ]
            if en_rango:
                f.periodo_monto = sum((q.monto_cuota - (q.monto_pagado or CERO) for q in en_rango), CERO)
                f.periodo_cuotas = len(en_rango)
                f.cancela_en_periodo = all(q.fecha_pago_programada <= vence_hasta for q in pend)

    return {
        "periodo": periodo,
        "items": items,
        "total": total,
        "pagina": pagina,
        "por_pagina": por_pagina,
        "kpis": {
            "por_cobrar": k[0],
            "vencido": k[1],
            "con_atraso": k[2],
            "activos": k[3],
        },
    }


# ------------------------------------------------------ recálculo de cuotas --

@router.post("/contratos/{id_contrato}/recalcular-cuotas")
async def recalcular_cuotas(
    id_contrato: int,
    usuario: m.Usuario = Depends(require_permiso("gestionar_cobranza")),
    db: Session = Depends(get_db),
):
    """Reparte el saldo real entre las cuotas pendientes (tras un pago adelantado o de más)."""
    contrato = _cargar_contrato(db, id_contrato, usuario)
    if contrato.forma_pago != m.FormaPagoEnum.credito:
        raise _conflicto("Solo los contratos a crédito tienen cuotas")
    if contrato.estado in (m.EstadoContratoEnum.cancelado, m.EstadoContratoEnum.anulado):
        raise _conflicto("El contrato ya está cerrado")
    if contrato.tiene_interes:
        raise HTTPException(status_code=422, detail="Los contratos con interés aún no se recalculan automáticamente")

    pendientes = sorted(
        (q for q in contrato.cronograma if q.requiere_pago and q.estado != m.EstadoCuotaEnum.pagada),
        key=lambda q: q.numero_cuota,
    )
    if not pendientes:
        raise _conflicto("No hay cuotas pendientes que recalcular")

    saldo = contrato.saldo_financiado - _total_pagado(db, contrato.id)
    if saldo <= 0:
        raise _conflicto("El saldo ya está cubierto: usa 'Cancelar contrato'")

    n = len(pendientes)
    base = (saldo / n).quantize(Q2, rounding=ROUND_HALF_UP)
    restante = saldo
    for i, q in enumerate(pendientes, start=1):
        parte = base if i < n else restante
        restante -= parte
        ya_pagado = q.monto_pagado or CERO
        q.amortizacion = parte
        q.monto_cuota = ya_pagado + parte
        q.capital = restante
        q.estado = m.EstadoCuotaEnum.parcial if ya_pagado > 0 else m.EstadoCuotaEnum.pendiente
        aud.registrar(db, usuario, "contrato", contrato.id, "recalcular_cuotas",
            {"saldo": str(saldo), "cuotas": n, "numero_contrato": contrato.numero_contrato})
    db.commit()

    await notificar_pago_registrado(contrato.id, contrato.id_proyecto, usuario.id_empresa)
    return {"mensaje": f"{n} cuota(s) recalculadas con un saldo de S/ {saldo:,.2f}"}


# ---------------------------------------------------------------- cancelar --

@router.post("/contratos/{id_contrato}/cancelar")
async def cancelar_contrato(
    id_contrato: int,
    usuario: m.Usuario = Depends(require_permiso("gestionar_cobranza")),
    db: Session = Depends(get_db),
):
    """Cierra el contrato cuando el cliente ya pagó todo el saldo."""
    contrato = _cargar_contrato(db, id_contrato, usuario)
    if contrato.estado in (m.EstadoContratoEnum.cancelado, m.EstadoContratoEnum.anulado):
        raise _conflicto("El contrato ya está cerrado")

    en_tramite = (
        db.query(m.Pago.id)
        .filter(m.Pago.id_contrato == contrato.id, m.Pago.estado.in_(["pendiente_caja", "pendiente_facturacion"]))
        .first()
    )
    if en_tramite:
        raise _conflicto("Hay pagos pendientes de Caja o Facturación. Espera a que se apliquen antes de cancelar")

    saldo = _total_a_cobrar(contrato) + _total_amortizado(db, contrato.id) - _total_pagado(db, contrato.id)
    if saldo > 0:
        raise _conflicto(f"Aún falta cobrar S/ {saldo:,.2f}. Registra el pago antes de cancelar el contrato")

    hoy = hoy_peru()
    for q in contrato.cronograma:
        if q.requiere_pago and q.estado != m.EstadoCuotaEnum.pagada:
            q.monto_cuota = q.monto_pagado or CERO
            q.estado = m.EstadoCuotaEnum.pagada
            q.fecha_pago_real = hoy
            q.observacion = "Cerrada por cancelación del contrato"
    contrato.estado = m.EstadoContratoEnum.cancelado
    aud.registrar(db, usuario, "contrato", contrato.id, "cancelar_contrato",
                  {"numero_contrato": contrato.numero_contrato})
    db.commit()

    await notificar_pago_registrado(contrato.id, contrato.id_proyecto, usuario.id_empresa)
    return {"mensaje": "Contrato cancelado"}


# ------------------------------------------------------------- finalizar --

@router.post("/ventas/{id_venta}/finalizar", response_model=s.VentaOut)
async def finalizar_venta(
    id_venta: int,
    usuario: m.Usuario = Depends(require_permiso("gestionar_cobranza")),
    db: Session = Depends(get_db),
):
    """Según el PDF: solo con el depósito subido al sistema y el contrato cancelado."""
    venta = venta_svc.cargar_venta(db, id_venta, usuario)
    if venta.estado == m.EstadoVentaEnum.finalizada:
        raise _conflicto("La venta ya está finalizada")
    if venta.estado in (m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada):
        raise _conflicto("La venta está anulada o cancelada")
    if not venta.id_contrato:
        raise _conflicto("La venta aún no tiene contrato registrado")

    contrato = db.query(m.Contrato).filter(m.Contrato.id == venta.id_contrato).first()
    if not contrato or contrato.estado != m.EstadoContratoEnum.cancelado:
        raise _conflicto("El contrato debe estar cancelado (pagado en su totalidad) para finalizar la venta")

    tiene_deposito = (
        db.query(m.Pago.id)
        .filter(m.Pago.id_contrato == contrato.id, m.Pago.comprobante_url.isnot(None), m.Pago.estado == "validado")
        .first()
        is not None
    )
    if not tiene_deposito and venta.id_separacion:
        sep = db.query(m.Separacion).filter(m.Separacion.id == venta.id_separacion).first()
        tiene_deposito = bool(sep and sep.voucher_url)
    if not tiene_deposito:
        raise _conflicto("Falta subir el depósito (voucher) al sistema")

    venta.estado = m.EstadoVentaEnum.finalizada
    aud.registrar(db, usuario, "venta", venta.id, "finalizar_venta",
                  {"id_contrato": venta.id_contrato})
    db.commit()

    await notificar_venta(
        "venta:actualizada",
        {"id": venta.id, "id_lote": venta.id_lote, "estado": "finalizada"},
        id_proyecto=venta.id_proyecto,
    )
    await notificar_pago_registrado(contrato.id, contrato.id_proyecto, usuario.id_empresa)
    return s.VentaOut.desde_venta(venta_svc.cargar_venta(db, id_venta, usuario))