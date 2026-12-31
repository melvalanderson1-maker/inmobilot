from datetime import date
from dateutil.relativedelta import relativedelta
from decimal import Decimal, ROUND_HALF_UP
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from typing import Optional
from sqlalchemy import String, case, cast, exists, func, literal, null, or_
from sqlalchemy.orm import Session, aliased, joinedload, selectinload

from app.core.busqueda import ilike_u, ramas_estado, ramas_numericas
from app.core.database import get_db
from app.deps import require_modulo, require_permiso, get_ids_proyectos_usuario
from app.services import separacion_service as sep_svc
from app.services import amortizacion_service as amort_svc
from app.models import models as m
from app.schemas import schemas as s
from app.sockets import notificar_cambio_estado_lote, notificar_nuevo_contrato, notificar_pago_registrado, notificar_pago
from app.services import auditoria as aud
from app.services import reglas_venta as reglas

router = APIRouter(prefix="/contratos", tags=["contratos"])

Q2 = Decimal("0.01")


def _validar_acceso_proyecto(db: Session, usuario: m.Usuario, id_proyecto: int):
    ids_permitidos = get_ids_proyectos_usuario(db, usuario)
    if ids_permitidos is not None and id_proyecto not in ids_permitidos:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="No tienes acceso a este proyecto")


def _generar_cronograma(contrato: m.Contrato) -> list[m.CronogramaPago]:
    """
    Genera el cronograma de cuotas.

    - Sin interés (o plazo <= 24 meses, regla de negocio): se reparte el saldo
      en partes iguales, con pago en cada cuota según la frecuencia elegida
      (mensual o anual).
    - Con interés y frecuencia mensual: amortización francesa clásica, cuota
      fija cada mes.
    - Con interés y frecuencia anual: el interés se acumula MES A MES (TEM),
      pero el cliente solo paga una vez al año. Las filas intermedias
      (requiere_pago=False) solo muestran el interés acumulado de ese mes;
      la fila de la fecha de pago (requiere_pago=True) es la que salda el
      interés acumulado del periodo + amortiza capital.
    """
    saldo = contrato.saldo_financiado or Decimal("0")
    n = contrato.numero_cuotas or 0
    if n <= 0 or saldo <= 0:
        return []

    fecha_base = contrato.fecha_abono or contrato.fecha_contrato
    frecuencia = contrato.frecuencia_cuota or "mensual"
    meses_por_cuota = 12 if frecuencia == "anual" else 1
    cuotas: list[m.CronogramaPago] = []

    # ---- Sin interés: reparto igual, pago según frecuencia elegida ----
    if not contrato.tiene_interes or not contrato.tem:
        monto_cuota = (saldo / n).quantize(Q2, rounding=ROUND_HALF_UP)
        saldo_restante = saldo
        for i in range(1, n + 1):
            amortizacion = monto_cuota if i < n else saldo_restante
            saldo_restante -= amortizacion
            cuotas.append(
                m.CronogramaPago(
                    numero_cuota=i,
                    fecha_pago_programada=fecha_base + relativedelta(months=i * meses_por_cuota),
                    capital=saldo_restante,
                    amortizacion=amortizacion,
                    interes_mensual=Decimal("0"),
                    interes_acumulado=Decimal("0"),
                    monto_cuota=amortizacion,
                    requiere_pago=True,
                )
            )
        return cuotas

    tem = Decimal(contrato.tem) / Decimal("100")

    # ---- Con interés, frecuencia mensual: francés clásico mes a mes ----
    if frecuencia == "mensual":
        factor = (1 + tem) ** n
        cuota_fija = (saldo * tem * factor) / (factor - 1)
        cuota_fija = cuota_fija.quantize(Q2, rounding=ROUND_HALF_UP)

        saldo_restante = saldo
        interes_acumulado = Decimal("0")
        for i in range(1, n + 1):
            interes_mes = (saldo_restante * tem).quantize(Q2, rounding=ROUND_HALF_UP)
            amortizacion = (cuota_fija - interes_mes).quantize(Q2, rounding=ROUND_HALF_UP)
            if i == n:
                amortizacion = saldo_restante
                cuota_fija_i = amortizacion + interes_mes
            else:
                cuota_fija_i = cuota_fija
            saldo_restante -= amortizacion
            interes_acumulado += interes_mes

            cuotas.append(
                m.CronogramaPago(
                    numero_cuota=i,
                    fecha_pago_programada=fecha_base + relativedelta(months=i),
                    capital=saldo_restante,
                    amortizacion=amortizacion,
                    interes_mensual=interes_mes,
                    interes_acumulado=interes_acumulado,
                    monto_cuota=cuota_fija_i,
                    requiere_pago=True,
                )
            )
        return cuotas

    # ---- Con interés, frecuencia anual: interés mensual acumulado, pago 1 vez al año ----
    tasa_periodo = (1 + tem) ** meses_por_cuota - 1
    factor = (1 + tasa_periodo) ** n
    cuota_fija = (saldo * tasa_periodo * factor) / (factor - 1)
    cuota_fija = cuota_fija.quantize(Q2, rounding=ROUND_HALF_UP)

    saldo_restante = saldo
    numero_fila = 0
    for periodo in range(1, n + 1):
        interes_periodo_acumulado = Decimal("0")
        for mes_en_periodo in range(1, meses_por_cuota + 1):
            numero_fila += 1
            interes_mes = (saldo_restante * tem).quantize(Q2, rounding=ROUND_HALF_UP)
            interes_periodo_acumulado += interes_mes
            fecha_fila = fecha_base + relativedelta(months=numero_fila)
            es_fecha_pago = mes_en_periodo == meses_por_cuota

            if es_fecha_pago:
                if periodo == n:
                    amortizacion = saldo_restante
                    monto_pago = amortizacion + interes_periodo_acumulado
                else:
                    monto_pago = cuota_fija
                    amortizacion = (monto_pago - interes_periodo_acumulado).quantize(Q2, rounding=ROUND_HALF_UP)
                saldo_restante -= amortizacion

                cuotas.append(
                    m.CronogramaPago(
                        numero_cuota=numero_fila,
                        fecha_pago_programada=fecha_fila,
                        capital=saldo_restante,
                        amortizacion=amortizacion,
                        interes_mensual=interes_mes,
                        interes_acumulado=interes_periodo_acumulado,
                        monto_cuota=monto_pago,
                        requiere_pago=True,
                    )
                )
            else:
                cuotas.append(
                    m.CronogramaPago(
                        numero_cuota=numero_fila,
                        fecha_pago_programada=fecha_fila,
                        capital=saldo_restante,
                        amortizacion=Decimal("0"),
                        interes_mensual=interes_mes,
                        interes_acumulado=interes_periodo_acumulado,
                        monto_cuota=Decimal("0"),
                        requiere_pago=False,
                    )
                )

    return cuotas

@router.get("", response_model=list[s.ContratoOut])
def listar_contratos(
    id_proyecto: int,
    usuario: m.Usuario = Depends(require_modulo("contratos")),
    db: Session = Depends(get_db),
):
    _validar_acceso_proyecto(db, usuario, id_proyecto)
    contratos = (
        db.query(m.Contrato)
        .options(
            joinedload(m.Contrato.lote),
            joinedload(m.Contrato.registrador),
            joinedload(m.Contrato.clientes_rel).joinedload(m.ContratoCliente.cliente),
            selectinload(m.Contrato.venta).selectinload(m.Venta.ubicaciones),
        )
        .filter(m.Contrato.id_proyecto == id_proyecto)
        .order_by(m.Contrato.fecha_contrato.desc())
        .all()
    )
    ids_sep = {c.venta.id_separacion for c in contratos if c.venta and c.venta.id_separacion}
    ejec_sep: dict = {}
    if ids_sep:
        ejec_sep = {
            sp.id: sp.ejecutivo.nombre
            for sp in db.query(m.Separacion)
            .options(joinedload(m.Separacion.ejecutivo))
            .filter(m.Separacion.id.in_(ids_sep))
            .all()
            if sp.ejecutivo
        }
    salida = []
    for c in contratos:
        out = s.ContratoOut.desde_contrato(c)
        if c.venta and c.venta.id_separacion:
            out.separacion_ejecutivo_nombre = ejec_sep.get(c.venta.id_separacion)
        salida.append(out)
    return salida


def _fase_sql():
    """Misma lógica que _fase_venta (schemas.py), pero calculada en la base de datos."""
    V = m.Venta

    def tiene(col):
        return func.coalesce(col, "") != ""

    def txt(valor: str):
        return literal(valor, String)

    return case(
        (V.id.is_(None), null()),
        (
            V.estado.in_([m.EstadoVentaEnum.finalizada, m.EstadoVentaEnum.cancelada, m.EstadoVentaEnum.anulada]),
            cast(V.estado, String),
        ),
        (tiene(V.titulo_url), txt("titulada")),
        (or_(tiene(V.escritura_url), V.estado == m.EstadoVentaEnum.escriturada), txt("escriturada")),
        (tiene(V.documento_firmado_url), txt("documento_firmado")),
        (tiene(V.documento_generado_url), txt("documento_generado")),
        else_=txt("iniciada"),
    )


@router.get("/paginado")
def listar_contratos_paginado(
    id_proyecto: int,
    q: Optional[str] = None,
    fase: str = "todas",
    forma: str = "todas",
    estado: str = "vivos",
    id_ejecutivo: Optional[int] = None,
    pagina: int = 1,
    por_pagina: int = 20,
    usuario: m.Usuario = Depends(require_modulo("contratos")),
    db: Session = Depends(get_db),
):
    _validar_acceso_proyecto(db, usuario, id_proyecto)
    por_pagina = max(1, min(por_pagina, 100))
    V = m.Venta
    fase_sql = _fase_sql()

    # ---- contadores del proyecto (no dependen de los filtros) ----
    sub = (
        db.query(
            m.Contrato.id.label("id"),
            m.Contrato.forma_pago.label("forma"),
            m.Contrato.id_usuario_registro.label("ej"),
            fase_sql.label("fase"),
        )
        .outerjoin(V, V.id_contrato == m.Contrato.id)
        .filter(
            m.Contrato.id_empresa == usuario.id_empresa,
            m.Contrato.id_proyecto == id_proyecto,
            m.Contrato.estado != m.EstadoContratoEnum.anulado,
        )
        .subquery()
    )
    todas = db.query(func.count()).select_from(sub).scalar() or 0
    anulados = (
        db.query(func.count(m.Contrato.id))
        .filter(
            m.Contrato.id_empresa == usuario.id_empresa,
            m.Contrato.id_proyecto == id_proyecto,
            m.Contrato.estado == m.EstadoContratoEnum.anulado,
        )
        .scalar()
        or 0
    )
    por_forma = {getattr(f, "value", f): n for f, n in db.query(sub.c.forma, func.count()).group_by(sub.c.forma).all()}
    por_fase = {f: n for f, n in db.query(sub.c.fase, func.count()).group_by(sub.c.fase).all() if f}
    ejecutivos = [
        {"id": i, "nombre": nombre or "Sin nombre", "total": n}
        for i, nombre, n in (
            db.query(sub.c.ej, m.Usuario.nombre, func.count())
            .join(m.Usuario, m.Usuario.id == sub.c.ej)
            .group_by(sub.c.ej, m.Usuario.nombre)
            .order_by(func.count().desc())
            .all()
        )
    ]

    # ---- consulta filtrada ----
    Reg = aliased(m.Usuario)
    Sep = aliased(m.Separacion)
    SepEj = aliased(m.Usuario)
    base = (
        db.query(m.Contrato.id)
        .join(m.Lote, m.Lote.id == m.Contrato.id_lote)
        .outerjoin(V, V.id_contrato == m.Contrato.id)
        .outerjoin(Reg, Reg.id == m.Contrato.id_usuario_registro)
        .outerjoin(Sep, Sep.id == V.id_separacion)
        .outerjoin(SepEj, SepEj.id == Sep.id_ejecutivo)
        .filter(m.Contrato.id_empresa == usuario.id_empresa, m.Contrato.id_proyecto == id_proyecto)
    )
    if estado == "anulados":
        base = base.filter(m.Contrato.estado == m.EstadoContratoEnum.anulado)
    else:
        base = base.filter(m.Contrato.estado != m.EstadoContratoEnum.anulado)
    if fase == "sin_venta":
        base = base.filter(V.id.is_(None))
    elif fase != "todas":
        base = base.filter(fase_sql == fase)
    if forma in ("contado", "credito"):
        base = base.filter(m.Contrato.forma_pago == m.FormaPagoEnum(forma))
    if id_ejecutivo:
        base = base.filter(m.Contrato.id_usuario_registro == id_ejecutivo)
    for palabra in (q or "").split():
        t = f"%{palabra}%"
        cliente_ok = exists().where(
            m.ContratoCliente.id_contrato == m.Contrato.id,
            m.Cliente.id == m.ContratoCliente.id_cliente,
            or_(
                ilike_u(m.Cliente.nombres, palabra),
                ilike_u(m.Cliente.apellidos, palabra),
                m.Cliente.numero_documento.ilike(t),
                ilike_u(m.Cliente.razon_social, palabra),
                m.Cliente.ruc.ilike(t),
                ilike_u(m.Cliente.representante_legal, palabra),
            ),
        )
        base = base.filter(
            or_(
                m.Contrato.numero_contrato.ilike(t),
                m.Lote.codigo.ilike(t),
                ilike_u(Reg.nombre, palabra),
                ilike_u(SepEj.nombre, palabra),
                *ramas_estado(palabra, m.Contrato.estado, m.EstadoContratoEnum),
                *ramas_numericas(palabra, m.Contrato.precio_total, m.Contrato.fecha_contrato),
                cliente_ok,
            )
        )
    total = base.count()
    paginas = max(1, -(-total // por_pagina))
    pagina = min(max(1, pagina), paginas)
    ids = [
        r[0]
        for r in base.order_by(m.Contrato.fecha_contrato.desc(), m.Contrato.id.desc())
        .offset((pagina - 1) * por_pagina)
        .limit(por_pagina)
        .all()
    ]

    items = []
    if ids:
        contratos = (
            db.query(m.Contrato)
            .options(
                joinedload(m.Contrato.lote),
                joinedload(m.Contrato.registrador),
                joinedload(m.Contrato.clientes_rel).joinedload(m.ContratoCliente.cliente),
                selectinload(m.Contrato.venta).selectinload(m.Venta.ubicaciones),
            )
            .filter(m.Contrato.id.in_(ids))
            .all()
        )
        orden = {i: n for n, i in enumerate(ids)}
        contratos.sort(key=lambda c: orden[c.id])
        ids_sep = {c.venta.id_separacion for c in contratos if c.venta and c.venta.id_separacion}
        ejec_sep: dict = {}
        if ids_sep:
            ejec_sep = {
                sp.id: sp.ejecutivo.nombre
                for sp in db.query(m.Separacion)
                .options(joinedload(m.Separacion.ejecutivo))
                .filter(m.Separacion.id.in_(ids_sep))
                .all()
                if sp.ejecutivo
            }
        for c in contratos:
            out = s.ContratoOut.desde_contrato(c)
            if c.venta and c.venta.id_separacion:
                out.separacion_ejecutivo_nombre = ejec_sep.get(c.venta.id_separacion)
            items.append(out.model_dump(mode="json"))

    return {
        "items": items,
        "total": total,
        "pagina": pagina,
        "por_pagina": por_pagina,
        "facetas": {
            "todas": todas,
            "anulados": anulados,
            "minuta": por_forma.get("contado", 0),
            "preparatorio": por_forma.get("credito", 0),
            "fases": por_fase,
            "ejecutivos": ejecutivos,
        },
    }


@router.get("/{id_contrato}", response_model=s.ContratoOut)
def obtener_contrato(
    id_contrato: int,
    usuario: m.Usuario = Depends(require_modulo("contratos")),
    db: Session = Depends(get_db),
):
    contrato = (
        db.query(m.Contrato)
        .options(
            joinedload(m.Contrato.lote),
            joinedload(m.Contrato.registrador),
            joinedload(m.Contrato.clientes_rel).joinedload(m.ContratoCliente.cliente),
        )
        .filter(m.Contrato.id == id_contrato)
        .first()
    )
    if not contrato:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contrato no encontrado")
    _validar_acceso_proyecto(db, usuario, contrato.id_proyecto)
    return s.ContratoOut.desde_contrato(contrato)


@router.post("", response_model=s.ContratoOut, status_code=status.HTTP_201_CREATED)
async def crear_contrato(
    payload: s.ContratoCreate,
    usuario: m.Usuario = Depends(require_modulo("contratos")),
    db: Session = Depends(get_db),
):
    lote = db.query(m.Lote).filter(m.Lote.id == payload.id_lote).first()
    if not lote:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lote no encontrado")
    _validar_acceso_proyecto(db, usuario, lote.id_proyecto)

    if lote.estado == m.EstadoLoteEnum.vendido:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El lote ya está vendido")

    existe = (
        db.query(m.Contrato)
        .filter(m.Contrato.id_empresa == usuario.id_empresa, m.Contrato.numero_contrato == payload.numero_contrato)
        .first()
    )
    if existe:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Ya existe un contrato con ese número")

    if not payload.clientes:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Debe indicar al menos un cliente")

    meses_por_cuota_calc = 12 if payload.frecuencia_cuota == "anual" else 1
    plazo_total_meses = payload.numero_cuotas * meses_por_cuota_calc
    tiene_interes_final = payload.tiene_interes and plazo_total_meses > 24

    contrato = m.Contrato(
        numero_contrato=payload.numero_contrato,
        id_lote=lote.id,
        id_proyecto=lote.id_proyecto,
        id_empresa=usuario.id_empresa,
        fecha_contrato=payload.fecha_contrato,
        precio_total=payload.precio_total,
        inicial_abonado=payload.inicial_abonado,
        fecha_abono=payload.fecha_abono,
        tiene_interes=tiene_interes_final,
        forma_pago=payload.forma_pago,
        frecuencia_cuota=payload.frecuencia_cuota,
        saldo_financiado=payload.saldo_financiado,
        numero_cuotas=payload.numero_cuotas,
        tea=payload.tea,
        tcea=payload.tcea,
        tem=payload.tem,
        fecha_inicio_interes=payload.fecha_inicio_interes,
        tipo_contrato=payload.tipo_contrato,
        observaciones=payload.observaciones,
        id_usuario_registro=usuario.id,
    )
    db.add(contrato)
    db.flush()  # para obtener contrato.id sin cerrar la transacción

    # ---- Clientes del contrato (titular, cónyuge, copropietario) ----
    for item in payload.clientes:
        if item.id_cliente:
            cliente = db.query(m.Cliente).filter(m.Cliente.id == item.id_cliente, m.Cliente.id_empresa == usuario.id_empresa).first()
            if not cliente:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Cliente {item.id_cliente} no encontrado")
        elif item.cliente_nuevo:
            cliente = (
                db.query(m.Cliente)
                .filter(m.Cliente.id_empresa == usuario.id_empresa, m.Cliente.numero_documento == item.cliente_nuevo.numero_documento)
                .first()
            )
            if not cliente:
                cliente = m.Cliente(id_empresa=usuario.id_empresa, **item.cliente_nuevo.model_dump())
                db.add(cliente)
                db.flush()
        else:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Cada cliente requiere id_cliente o cliente_nuevo")

        db.add(m.ContratoCliente(id_contrato=contrato.id, id_cliente=cliente.id, rol=item.rol))

    # ---- Cronograma automático ----
    for cuota in _generar_cronograma(contrato):
        cuota.id_contrato = contrato.id
        db.add(cuota)

    # ---- Lote pasa a vendido ----
    estado_anterior = lote.estado
    lote.estado = m.EstadoLoteEnum.vendido
    db.add(
        m.LoteEstadoHistorial(
            id_lote=lote.id,
            estado_anterior=estado_anterior,
            estado_nuevo=m.EstadoLoteEnum.vendido,
            id_usuario=usuario.id,
            observacion=f"Vendido mediante contrato {contrato.numero_contrato}",
        )
    )
    db.add(
        m.Notificacion(
            id_empresa=usuario.id_empresa,
            id_usuario_destino=None,
            tipo="cambio_estado_lote",
            titulo=f"Lote {lote.codigo} vendido",
            mensaje=f"Contrato {contrato.numero_contrato}",
            data={"id_lote": lote.id, "id_proyecto": lote.id_proyecto, "estado": "vendido"},
        )
    )

    db.commit()
    db.refresh(contrato)

    await notificar_cambio_estado_lote(
        s.LoteOut.model_validate(lote).model_dump(mode="json"),
        id_proyecto=lote.id_proyecto,
        id_empresa=usuario.id_empresa,
    )

    contrato_completo = (
        db.query(m.Contrato)
        .options(
            joinedload(m.Contrato.lote),
            joinedload(m.Contrato.clientes_rel).joinedload(m.ContratoCliente.cliente),
        )
        .filter(m.Contrato.id == contrato.id)
        .first()
    )
    contrato_out = s.ContratoOut.desde_contrato(contrato_completo)

    await notificar_nuevo_contrato(
        contrato_out.model_dump(mode="json"),
        id_proyecto=contrato.id_proyecto,
        id_empresa=usuario.id_empresa,
    )

    return contrato_out


@router.get("/{id_contrato}/cronograma", response_model=list[s.CronogramaOut])
def ver_cronograma(
    id_contrato: int,
    usuario: m.Usuario = Depends(require_modulo("contratos")),
    db: Session = Depends(get_db),
):
    contrato = db.query(m.Contrato).filter(m.Contrato.id == id_contrato).first()
    if not contrato:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contrato no encontrado")
    _validar_acceso_proyecto(db, usuario, contrato.id_proyecto)

    filas = (
        db.query(m.CronogramaPago)
        .filter(m.CronogramaPago.id_contrato == id_contrato)
        .order_by(m.CronogramaPago.numero_cuota.asc())
        .all()
    )
    salida, n = [], 0
    for q in filas:
        fila = s.CronogramaOut.model_validate(q)
        if q.requiere_pago:
            n += 1
            fila.numero_pago = n  # "Cuota 1, 2, 3..." como lo ve el cliente (en anual el N° interno es el del mes)
        salida.append(fila)
    return salida




class RegenerarCronogramaIn(BaseModel):
    motivo: Optional[str] = None
    frecuencia_cuota: str = "mensual"
    plazo_meses: Optional[int] = None
    tea: Optional[Decimal] = None
    fecha_base: Optional[date] = None
    cuotas_personalizadas: Optional[list[s.CuotaPersonalizadaIn]] = None
    solo_simular: bool = True


@router.post("/{id_contrato}/regenerar-cronograma")
async def regenerar_cronograma(
    id_contrato: int,
    payload: RegenerarCronogramaIn,
    usuario: m.Usuario = Depends(require_permiso("aprobar_autorizacion")),
    db: Session = Depends(get_db),
):
    """Reprograma el saldo pendiente con las mismas reglas del formulario de ventas
    (mensual, bimestral, trimestral, semestral, anual, único y personalizado).
    Lo ya pagado se conserva como crédito y se aplica a las primeras cuotas nuevas."""
    contrato = _cargar_contrato_pago(db, id_contrato, usuario)

    if contrato.estado != m.EstadoContratoEnum.vigente:
        raise HTTPException(status_code=409, detail="Solo se puede regenerar el cronograma de un contrato vigente")
    if contrato.forma_pago == m.FormaPagoEnum.contado:
        raise HTTPException(status_code=409, detail="Un contrato al contado tiene una sola cuota de saldo; no se reprograma")
    saldo = Decimal(str(contrato.saldo_financiado or 0))
    if saldo <= 0:
        raise HTTPException(status_code=409, detail="El contrato no tiene saldo financiado")

    motivo = (payload.motivo or "").strip()
    if not payload.solo_simular and len(motivo) < 5:
        raise HTTPException(status_code=422, detail="Indica el motivo (mínimo 5 caracteres)")

    pagos = db.query(m.Pago).filter(m.Pago.id_contrato == contrato.id).all()
    for p in pagos:
        if p.tipo in ("amortizacion", "cancelacion") and p.estado in ("pendiente_caja", "pendiente_facturacion", "validado"):
            raise HTTPException(status_code=409, detail="El contrato tiene amortizaciones o cancelaciones; no se puede regenerar el cronograma")
        if p.tipo in ("cuota", "cuotas") and p.estado in ("pendiente_caja", "pendiente_facturacion"):
            raise HTTPException(status_code=409, detail=f"Hay un pago de cuota pendiente (#{p.id}). Resuélvelo en Caja/Facturación antes de regenerar")

    frecuencia = payload.frecuencia_cuota
    if frecuencia not in reglas.FRECUENCIAS:
        raise HTTPException(status_code=422, detail="Frecuencia no válida")

    fecha_base = payload.fecha_base or contrato.fecha_abono or contrato.fecha_contrato
    cuotas_pers = None
    if frecuencia == "personalizado":
        cuotas_pers = [{"fecha": c.fecha, "monto": c.monto} for c in (payload.cuotas_personalizadas or [])]

    dc = {
        "inicial_monto": max(Decimal(str(contrato.inicial_abonado or 0)), Decimal("0.01")),
        "fecha_deposito": fecha_base,
        "frecuencia_cuota": frecuencia,
        "cuotas_personalizadas": cuotas_pers,
    }
    if frecuencia != "personalizado":
        if not payload.plazo_meses:
            raise HTTPException(status_code=422, detail="Indica el plazo en meses")
        dc["plazo_meses"] = payload.plazo_meses

    reglas.validar_estructura(contrato.forma_pago, contrato.precio_total, dc)
    plazo = reglas.plazo_meses_de(dc)
    tea_ind = payload.tea if payload.tea is not None else contrato.tea
    tea = reglas.tea_aplicable(plazo, tea_ind)
    filas = reglas.construir_cronograma(saldo, frecuencia, plazo, tea, fecha_base, cuotas_pers)
    if not filas:
        raise HTTPException(status_code=422, detail="Con esos datos no se genera ninguna cuota")

    # ---- crédito ya pagado (lo que aplicó el cronograma anterior) ----
    viejas = (
        db.query(m.CronogramaPago)
        .filter(m.CronogramaPago.id_contrato == contrato.id)
        .order_by(m.CronogramaPago.numero_cuota.asc())
        .all()
    )
    credito = sum((Decimal(str(q.monto_pagado or 0)) for q in viejas), Decimal("0"))
    if credito > 0 and (tea > 0 or contrato.tiene_interes):
        raise HTTPException(
            status_code=409,
            detail="Hay cuotas pagadas y el cronograma tiene interés: no se puede reprogramar automáticamente. Usa amortización o desistimiento.",
        )
    fecha_real = date.today()
    ult = [p.fecha_pago for p in pagos if p.tipo in ("cuota", "cuotas") and p.estado == "validado"]
    if ult:
        fecha_real = max(ult)

    nuevas, restante, n_pago = [], credito, 0
    for f in filas:
        monto = Decimal(str(f["monto"]))
        req = f.get("requiere_pago", True)
        pagado, est = Decimal("0"), m.EstadoCuotaEnum.pendiente
        if req and restante > 0 and monto > 0:
            if restante >= monto:
                pagado, est = monto, m.EstadoCuotaEnum.pagada
            else:
                pagado, est = restante, m.EstadoCuotaEnum.parcial
            restante -= pagado
        if req:
            n_pago += 1
        nuevas.append({"f": f, "pagado": pagado, "estado": est, "numero_pago": n_pago if req else None})
    if restante > 0:
        raise HTTPException(
            status_code=409,
            detail=f"Lo ya pagado (S/ {credito:,.2f}) supera el nuevo cronograma. Reduce el plazo o ajusta las cuotas.",
        )

    n_cuotas = sum(1 for f in filas if f.get("requiere_pago", True))
    interes_total = getattr(filas, "interes_exacto", None)
    if interes_total is None:
        interes_total = sum((Decimal(str(f["interes"])) for f in filas), Decimal("0"))

    resultado = {
        "guardado": False,
        "credito_aplicado": str(credito),
        "frecuencia_cuota": frecuencia,
        "plazo_meses": plazo,
        "numero_cuotas": n_cuotas,
        "tea": str(tea),
        "interes_total": str(Decimal(str(interes_total)).quantize(Q2)),
        "monto_financiar": str(saldo),
        "cuotas": [
            {
                "numero_pago": x["numero_pago"],
                "fecha": x["f"]["fecha"].isoformat(),
                "monto_cuota": str(x["f"]["monto"]),
                "amortizacion": str(x["f"]["amortizacion"]),
                "interes": str(x["f"]["interes"]),
                "monto_pagado": str(x["pagado"]),
                "estado": x["estado"].value,
            }
            for x in nuevas if x["f"].get("requiere_pago", True)
        ],
    }
    if payload.solo_simular:
        return resultado

    # ---------------------------- guardar ----------------------------
    antes = {
        "frecuencia_cuota": contrato.frecuencia_cuota,
        "numero_cuotas": contrato.numero_cuotas,
        "tea": str(contrato.tea) if contrato.tea is not None else None,
        "cuotas": [
            {"n": q.numero_cuota, "fecha": q.fecha_pago_programada.isoformat(), "monto": str(q.monto_cuota)}
            for q in viejas if q.requiere_pago
        ],
    }

    for p in pagos:
        if p.id_cuota is not None:
            p.id_cuota = None
    db.flush()
    db.query(m.CronogramaPago).filter(m.CronogramaPago.id_contrato == contrato.id).delete(synchronize_session=False)
    db.flush()

    for x in nuevas:
        f = x["f"]
        db.add(m.CronogramaPago(
            id_contrato=contrato.id,
            numero_cuota=f["numero"],
            fecha_pago_programada=f["fecha"],
            capital=f["capital"],
            amortizacion=f["amortizacion"],
            interes_mensual=f["interes"],
            interes_acumulado=f["acumulado"],
            monto_cuota=f["monto"],
            requiere_pago=f.get("requiere_pago", True),
            estado=x["estado"],
            monto_pagado=x["pagado"],
            fecha_pago_real=fecha_real if x["pagado"] > 0 else None,
        ))

    tem = None
    if tea > 0:
        tem = Decimal(str(((1 + float(tea) / 100) ** (1 / 12) - 1) * 100)).quantize(Decimal("0.001"))
    contrato.frecuencia_cuota = "custom" if frecuencia == "personalizado" else frecuencia
    contrato.numero_cuotas = n_cuotas
    contrato.tiene_interes = tea > 0
    contrato.tea = tea if tea > 0 else None
    contrato.tem = tem
    contrato.fecha_inicio_interes = fecha_base if tea > 0 else None
    if payload.fecha_base:
        contrato.fecha_abono = payload.fecha_base

    venta = contrato.venta
    if venta is not None:
        dcv = dict(venta.datos_credito or {})
        dcv["frecuencia_cuota"] = frecuencia
        dcv["tea_financiamiento"] = str(tea) if tea > 0 else None
        if frecuencia == "personalizado":
            dcv.pop("plazo_meses", None)
            dcv["cuotas_personalizadas"] = [
                {"fecha": c["fecha"].isoformat(), "monto": str(c["monto"]) if c["monto"] is not None else None}
                for c in cuotas_pers
            ]
        else:
            dcv["plazo_meses"] = plazo
            dcv["cuotas_personalizadas"] = None
        if payload.fecha_base:
            dcv["fecha_deposito"] = payload.fecha_base.isoformat()
        venta.datos_credito = dcv

    aud.registrar(db, usuario, "contrato", contrato.id, "regenerar_cronograma", {
        "motivo": motivo,
        "antes": antes,
        "despues": {
            "frecuencia_cuota": contrato.frecuencia_cuota,
            "numero_cuotas": n_cuotas,
            "plazo_meses": plazo,
            "tea": str(tea),
            "cuotas": [
                {"n": c["numero_pago"], "fecha": c["fecha"], "monto": c["monto_cuota"]}
                for c in resultado["cuotas"]
            ],
        },
        "credito_aplicado": str(credito),
    })

    destinatarios = sep_svc.unicos(
        sep_svc.usuarios_por_roles(db, usuario.id_empresa, contrato.id_proyecto, ["cobranza", "facturacion", "caja", "admin"]),
        excluir_id=usuario.id,
    )
    notifs = sep_svc.crear_notificaciones(
        db, usuario.id_empresa, destinatarios,
        "cronograma_regenerado",
        f"Cronograma reprogramado: {contrato.numero_contrato}",
        f"{usuario.nombre} regeneró el cronograma ({n_cuotas} cuotas, {resultado['frecuencia_cuota']}). Motivo: {motivo}",
        {"id_contrato": contrato.id, "id_proyecto": contrato.id_proyecto},
    )
    db.commit()

    await notificar_pago(
        "contrato:cronograma_regenerado",
        {"id_contrato": contrato.id, "numero_contrato": contrato.numero_contrato},
        contrato.id_proyecto,
        sep_svc.notificaciones_a_dict(notifs),
        contrato.id_empresa,
    )
    await notificar_pago_registrado(contrato.id, contrato.id_proyecto, contrato.id_empresa)

    resultado["guardado"] = True
    return resultado


@router.get("/{id_contrato}/pagos", response_model=list[s.PagoOut])
def listar_pagos(
    id_contrato: int,
    usuario: m.Usuario = Depends(require_modulo("contratos")),
    db: Session = Depends(get_db),
):
    contrato = db.query(m.Contrato).filter(m.Contrato.id == id_contrato).first()
    if not contrato:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contrato no encontrado")
    _validar_acceso_proyecto(db, usuario, contrato.id_proyecto)

    return (
        db.query(m.Pago)
        .filter(m.Pago.id_contrato == id_contrato)
        .order_by(m.Pago.fecha_pago.desc())
        .all()
    )


def _cargar_contrato_pago(db: Session, id_contrato: int, usuario: m.Usuario) -> m.Contrato:
    contrato = (
        db.query(m.Contrato)
        .filter(m.Contrato.id == id_contrato, m.Contrato.id_empresa == usuario.id_empresa)
        .first()
    )
    if not contrato:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contrato no encontrado")
    _validar_acceso_proyecto(db, usuario, contrato.id_proyecto)
    return contrato



def _n_pago(db: Session, id_contrato: int, numero: int) -> int:
    """N° de cuota como lo ve el cliente (posición entre las filas que se pagan)."""
    total = (
        db.query(m.CronogramaPago)
        .filter(
            m.CronogramaPago.id_contrato == id_contrato,
            m.CronogramaPago.requiere_pago.is_(True),
            m.CronogramaPago.numero_cuota <= numero,
        )
        .count()
    )
    return total or numero


def _cotizar(db: Session, contrato: m.Contrato, monto: Decimal, fecha_pago: date, modalidad: str) -> dict:
    cuotas = (
        db.query(m.CronogramaPago)
        .filter(m.CronogramaPago.id_contrato == contrato.id)
        .order_by(m.CronogramaPago.numero_cuota)
        .all()
    )
    previas = [
        p.detalle_amortizacion
        for p in db.query(m.Pago).filter(
            m.Pago.id_contrato == contrato.id, m.Pago.tipo == "amortizacion", m.Pago.estado == "validado"
        ).all()
    ]
    return amort_svc.cotizar(contrato, cuotas, monto, fecha_pago, modalidad, previas)


@router.get("/{id_contrato}/cotizar-amortizacion", response_model=s.CotizacionAmortizacionOut)
def cotizar_amortizacion(
    id_contrato: int,
    monto: Decimal,
    fecha_pago: date,
    modalidad: str,
    usuario: m.Usuario = Depends(require_permiso("registrar_pago")),
    db: Session = Depends(get_db),
):
    """Simula cómo queda el cronograma si el cliente abona `monto` a capital. No guarda nada."""
    contrato = _cargar_contrato_pago(db, id_contrato, usuario)
    if contrato.estado in (m.EstadoContratoEnum.cancelado, m.EstadoContratoEnum.anulado):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El contrato ya está cerrado")
    return _cotizar(db, contrato, monto, fecha_pago, modalidad)


def _cotizar_cancelacion(db: Session, contrato: m.Contrato, fecha_pago: date) -> dict:
    cuotas = (
        db.query(m.CronogramaPago)
        .filter(m.CronogramaPago.id_contrato == contrato.id)
        .order_by(m.CronogramaPago.numero_cuota)
        .all()
    )
    previas = [
        p.detalle_amortizacion
        for p in db.query(m.Pago).filter(
            m.Pago.id_contrato == contrato.id, m.Pago.tipo == "amortizacion", m.Pago.estado == "validado"
        ).all()
    ]
    return amort_svc.cotizar_cancelacion(contrato, cuotas, fecha_pago, previas)


@router.get("/{id_contrato}/cotizar-cancelacion", response_model=s.CotizacionCancelacionOut)
def cotizar_cancelacion(
    id_contrato: int,
    fecha_pago: date,
    usuario: m.Usuario = Depends(require_permiso("registrar_pago")),
    db: Session = Depends(get_db),
):
    """Cuánto cuesta cancelar el crédito hoy: cuotas vencidas + capital + interés hasta la fecha. No guarda nada."""
    contrato = _cargar_contrato_pago(db, id_contrato, usuario)
    if contrato.estado in (m.EstadoContratoEnum.cancelado, m.EstadoContratoEnum.anulado):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El contrato ya está cerrado")
    return _cotizar_cancelacion(db, contrato, fecha_pago)



class CorreccionFechaIn(BaseModel):
    nueva_fecha: date
    motivo: str


def _contrato_para_correccion(db: Session, usuario: m.Usuario, id_contrato: int, motivo: str, nueva: date) -> m.Contrato:
    if usuario.rol.clave not in ("admin", "gerencia"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Solo administración o gerencia puede corregir fechas")
    if len((motivo or "").strip()) < 10:
        raise HTTPException(status_code=422, detail="Escribe el motivo de la corrección (mínimo 10 caracteres)")
    if nueva.year < 2000 or nueva > date.today() + relativedelta(years=15):
        raise HTTPException(status_code=422, detail="La fecha no es válida")
    contrato = (
        db.query(m.Contrato)
        .filter(m.Contrato.id == id_contrato, m.Contrato.id_empresa == usuario.id_empresa)
        .with_for_update()
        .first()
    )
    if not contrato:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contrato no encontrado")
    _validar_acceso_proyecto(db, usuario, contrato.id_proyecto)
    if contrato.estado == m.EstadoContratoEnum.anulado:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El contrato está anulado")
    return contrato


@router.post("/{id_contrato}/cuotas/{id_cuota}/fecha")
def corregir_fecha_cuota(
    id_contrato: int,
    id_cuota: int,
    payload: CorreccionFechaIn,
    usuario: m.Usuario = Depends(require_modulo("contratos")),
    db: Session = Depends(get_db),
):
    """Corrige la fecha de vencimiento de UNA cuota (error de digitación). Auditado."""
    motivo = (payload.motivo or "").strip()
    contrato = _contrato_para_correccion(db, usuario, id_contrato, motivo, payload.nueva_fecha)
    if contrato.tiene_interes:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este contrato tiene interés: cambiar vencimientos alteraría el cálculo. Usa «Regenerar cronograma»",
        )

    cuota = (
        db.query(m.CronogramaPago)
        .filter(m.CronogramaPago.id == id_cuota, m.CronogramaPago.id_contrato == id_contrato)
        .with_for_update()
        .first()
    )
    if not cuota:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cuota no encontrada")

    nueva = payload.nueva_fecha
    anterior = cuota.fecha_pago_programada
    if nueva == anterior:
        raise HTTPException(status_code=422, detail="La fecha nueva es igual a la actual")

    prev = (
        db.query(m.CronogramaPago)
        .filter(m.CronogramaPago.id_contrato == id_contrato, m.CronogramaPago.numero_cuota < cuota.numero_cuota)
        .order_by(m.CronogramaPago.numero_cuota.desc())
        .first()
    )
    sig = (
        db.query(m.CronogramaPago)
        .filter(m.CronogramaPago.id_contrato == id_contrato, m.CronogramaPago.numero_cuota > cuota.numero_cuota)
        .order_by(m.CronogramaPago.numero_cuota.asc())
        .first()
    )
    if prev and nueva <= prev.fecha_pago_programada:
        raise HTTPException(
            status_code=422,
            detail=f"La fecha debe ser posterior a la cuota {prev.numero_cuota} ({prev.fecha_pago_programada:%d/%m/%Y})",
        )
    if sig and nueva >= sig.fecha_pago_programada:
        raise HTTPException(
            status_code=422,
            detail=f"La fecha debe ser anterior a la cuota {sig.numero_cuota} ({sig.fecha_pago_programada:%d/%m/%Y})",
        )

    cuota.fecha_pago_programada = nueva
    # Si aún no se paga, el estado depende de la fecha (vencida o pendiente)
    if cuota.estado in (m.EstadoCuotaEnum.pendiente, m.EstadoCuotaEnum.vencida):
        cuota.estado = m.EstadoCuotaEnum.vencida if nueva < date.today() else m.EstadoCuotaEnum.pendiente

    aud.registrar(
        db, usuario, "contrato", contrato.id, "corregir_fecha_cuota",
        {
            "numero_contrato": contrato.numero_contrato,
            "numero_cuota": cuota.numero_cuota,
            "fecha_anterior": anterior.isoformat(),
            "fecha_nueva": nueva.isoformat(),
            "motivo": motivo,
        },
    )
    db.commit()
    return {"mensaje": f"Cuota {cuota.numero_cuota}: vencimiento {anterior:%d/%m/%Y} → {nueva:%d/%m/%Y}"}


@router.post("/{id_contrato}/pagos/{id_pago}/fecha-pago")
def corregir_fecha_pago(
    id_contrato: int,
    id_pago: int,
    payload: CorreccionFechaIn,
    usuario: m.Usuario = Depends(require_modulo("contratos")),
    db: Session = Depends(get_db),
):
    """Corrige la fecha de un pago YA VALIDADO sin volver a pasar por Caja/Facturación. Auditado."""
    motivo = (payload.motivo or "").strip()
    nueva = payload.nueva_fecha
    contrato = _contrato_para_correccion(db, usuario, id_contrato, motivo, nueva)

    pago = (
        db.query(m.Pago)
        .filter(m.Pago.id == id_pago, m.Pago.id_contrato == id_contrato)
        .with_for_update()
        .first()
    )
    if not pago:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pago no encontrado")
    if pago.estado != "validado":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Solo se corrige aquí un pago ya validado. Los demás se editan con «Editar / Corregir»",
        )
    if nueva > date.today():
        raise HTTPException(status_code=422, detail="La fecha de pago no puede ser futura")
    anterior = pago.fecha_pago
    if nueva == anterior:
        raise HTTPException(status_code=422, detail="La fecha nueva es igual a la actual")

    # Las cuotas que ESTE pago dejó pagadas guardan la misma fecha: se corrigen juntas
    consulta = db.query(m.CronogramaPago).filter(
        m.CronogramaPago.id_contrato == id_contrato,
        m.CronogramaPago.estado == m.EstadoCuotaEnum.pagada,
        m.CronogramaPago.fecha_pago_real == anterior,
    )
    if pago.id_cuota:
        consulta = consulta.filter(m.CronogramaPago.id == pago.id_cuota)
    elif pago.cuota_desde and pago.cuota_hasta:
        consulta = consulta.filter(m.CronogramaPago.numero_cuota.between(pago.cuota_desde, pago.cuota_hasta))
    else:
        consulta = None
    cuotas_tocadas: list[int] = []
    if consulta is not None:
        for q in consulta.all():
            q.fecha_pago_real = nueva
            cuotas_tocadas.append(q.numero_cuota)

    pago.fecha_pago = nueva

    # Si es la inicial, la venta y el contrato guardan copias de esa fecha: se mantienen iguales
    if pago.tipo == "inicial":
        venta_ini = db.query(m.Venta).filter(m.Venta.id_contrato == id_contrato).first()
        if venta_ini and venta_ini.datos_credito:
            nuevo_dc = dict(venta_ini.datos_credito)
            nuevo_dc["fecha_deposito"] = nueva.isoformat()
            venta_ini.datos_credito = nuevo_dc
        if contrato.fecha_inicio_interes is None:
            contrato.fecha_abono = nueva

    advertencia = None
    if contrato.fecha_contrato and nueva < contrato.fecha_contrato:
        advertencia = (
            f"Ojo: la fecha del pago es anterior a la fecha del contrato ({contrato.fecha_contrato:%d/%m/%Y}). "
            "Revisa si también hay que corregir la fecha del contrato."
        )

    aud.registrar(
        db, usuario, "pago", pago.id, "corregir_fecha_pago",
        {
            "id_contrato": contrato.id,
            "numero_contrato": contrato.numero_contrato,
            "monto": str(pago.monto),
            "fecha_anterior": anterior.isoformat(),
            "fecha_nueva": nueva.isoformat(),
            "cuotas_actualizadas": cuotas_tocadas,
            "motivo": motivo,
        },
    )
    db.commit()
    mensaje = f"Pago corregido: {anterior:%d/%m/%Y} → {nueva:%d/%m/%Y}"
    return {"mensaje": mensaje + (f". {advertencia}" if advertencia else ""), "advertencia": advertencia}

class AjusteCuotaIn(BaseModel):
    id_cuota: int
    nuevo_monto: Decimal
    motivo: str


@router.post("/{id_contrato}/ajustar-cuota")
def ajustar_cuota(
    id_contrato: int,
    payload: AjusteCuotaIn,
    usuario: m.Usuario = Depends(require_modulo("contratos")),
    db: Session = Depends(get_db),
):
    """Descuento (p. ej. por pronto pago) sobre UNA cuota pendiente. Solo baja el monto.
    Deja auditoría y una nota en la cuota. No cambia el precio total firmado."""
    if usuario.rol.clave not in ("admin", "gerencia"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Solo administración o gerencia puede aplicar descuentos")

    contrato = (
        db.query(m.Contrato)
        .filter(m.Contrato.id == id_contrato, m.Contrato.id_empresa == usuario.id_empresa)
        .with_for_update()
        .first()
    )
    if not contrato:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contrato no encontrado")
    _validar_acceso_proyecto(db, usuario, contrato.id_proyecto)

    if contrato.estado in (m.EstadoContratoEnum.cancelado, m.EstadoContratoEnum.anulado):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El contrato ya está cerrado")
    if contrato.tiene_interes:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este contrato tiene interés: usa «Amortizar capital» o «Cancelar crédito»",
        )

    motivo = (payload.motivo or "").strip()
    if len(motivo) < 10:
        raise HTTPException(status_code=422, detail="Escribe el motivo del descuento (mínimo 10 caracteres)")

    cuota = (
        db.query(m.CronogramaPago)
        .filter(m.CronogramaPago.id == payload.id_cuota, m.CronogramaPago.id_contrato == id_contrato)
        .with_for_update()
        .first()
    )
    if not cuota:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cuota no encontrada")
    if not cuota.requiere_pago or cuota.estado == m.EstadoCuotaEnum.pagada:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Solo se puede ajustar una cuota pendiente")

    en_proceso = (
        db.query(m.Pago.id)
        .filter(m.Pago.id_contrato == id_contrato, m.Pago.estado.in_(["pendiente_caja", "pendiente_facturacion"]))
        .first()
    )
    if en_proceso:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Hay un pago esperando a Caja/Facturación. Espera que se valide antes de ajustar",
        )

    nuevo = payload.nuevo_monto.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    actual = Decimal(cuota.monto_cuota)
    pagado = Decimal(cuota.monto_pagado or 0)
    if nuevo <= 0:
        raise HTTPException(status_code=422, detail="El nuevo monto debe ser mayor a cero")
    if nuevo >= actual:
        raise HTTPException(status_code=422, detail="El nuevo monto debe ser menor al actual (solo se permiten descuentos)")
    if nuevo <= pagado:
        raise HTTPException(status_code=422, detail=f"El nuevo monto debe ser mayor a lo ya abonado (S/ {pagado})")

    descuento = actual - nuevo

    cuota.monto_cuota = nuevo
    cuota.amortizacion = nuevo
    if cuota.capital is not None:
        cuota.capital = Decimal(cuota.capital) - descuento
    nota = f"Descuento S/ {descuento}: cuota {actual} → {nuevo}. {motivo}"
    cuota.observacion = nota[:300]

    posteriores = (
        db.query(m.CronogramaPago)
        .filter(m.CronogramaPago.id_contrato == id_contrato, m.CronogramaPago.numero_cuota > cuota.numero_cuota)
        .all()
    )
    for q in posteriores:
        if q.capital is not None:
            q.capital = Decimal(q.capital) - descuento

    saldo_antes = Decimal(contrato.saldo_financiado or 0)
    contrato.saldo_financiado = max(Decimal("0"), saldo_antes - descuento)

    aud.registrar(
        db,
        usuario,
        "contrato",
        contrato.id,
        "ajustar_cuota",
        {
            "numero_contrato": contrato.numero_contrato,
            "numero_cuota": cuota.numero_cuota,
            "monto_anterior": str(actual),
            "monto_nuevo": str(nuevo),
            "descuento": str(descuento),
            "saldo_financiado_anterior": str(saldo_antes),
            "saldo_financiado_nuevo": str(contrato.saldo_financiado),
            "motivo": motivo,
        },
    )
    db.commit()
    return {
        "mensaje": f"Cuota {cuota.numero_cuota} ajustada: S/ {actual} → S/ {nuevo} (descuento S/ {descuento})",
        "descuento": str(descuento),
    }

@router.post("/{id_contrato}/pagos", response_model=s.PagoOut, status_code=status.HTTP_201_CREATED)
async def registrar_pago(
    id_contrato: int,
    payload: s.PagoCreate,
    usuario: m.Usuario = Depends(require_permiso("registrar_pago")),
    db: Session = Depends(get_db),
):
    """El pago NO se aplica todavía: queda pendiente de Caja y luego de Facturación.
    Puede ser una cuota (id_cuota) o las N primeras cuotas pendientes (cantidad_cuotas)."""
    contrato = (
        db.query(m.Contrato)
        .filter(m.Contrato.id == id_contrato, m.Contrato.id_empresa == usuario.id_empresa)
        .first()
    )
    if not contrato:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contrato no encontrado")
    _validar_acceso_proyecto(db, usuario, contrato.id_proyecto)

    if contrato.estado in (m.EstadoContratoEnum.cancelado, m.EstadoContratoEnum.anulado):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El contrato ya está cerrado")
    if payload.monto <= 0:
        raise HTTPException(status_code=422, detail="El monto debe ser mayor a cero")

    en_proceso = (
        db.query(m.Pago)
        .filter(
            m.Pago.id_contrato == id_contrato,
            m.Pago.estado.in_(["pendiente_caja", "pendiente_facturacion"]),
            m.Pago.tipo.in_(["cuota", "cuotas", "amortizacion", "cancelacion"]),
        )
        .all()
    )

    tipo = "cuota"
    id_cuota = None
    cuota_desde = cuota_hasta = None

    if payload.modalidad == "cancelar":
        # ---- Cancelación total del crédito (cualquier frecuencia, con o sin interés) ----
        if payload.cantidad_cuotas or payload.id_cuota:
            raise HTTPException(status_code=422, detail="La cancelación del crédito no se asocia a cuotas")
        if en_proceso:
            raise HTTPException(
                status_code=409,
                detail="Ya hay un pago de cuotas, amortización o cancelación en Caja o Facturación. Espera a que se aplique antes de registrar otro",
            )
        cot = _cotizar_cancelacion(db, contrato, payload.fecha_pago)
        if abs(Decimal(str(payload.monto)) - cot["monto_total"]) > Decimal("0.05"):
            raise HTTPException(
                status_code=422,
                detail=f"El monto para cancelar el crédito al {payload.fecha_pago:%d/%m/%Y} es S/ {cot['monto_total']:,.2f}. Vuelve a calcular",
            )
        tipo = "cancelacion"
        concepto = "Cancelación de crédito"
        if cot["_cubiertas"]:
            cuota_desde = cot["_cubiertas"][0].numero_cuota
            cuota_hasta = cot["_cubiertas"][-1].numero_cuota
    elif payload.modalidad != "adelanto":
        # ---- Amortización a capital (solo contratos con interés) ----
        if payload.cantidad_cuotas or payload.id_cuota:
            raise HTTPException(status_code=422, detail="La amortización a capital no se asocia a cuotas")
        if en_proceso:
            raise HTTPException(
                status_code=409,
                detail="Ya hay un pago de cuotas o una amortización en Caja o Facturación. Espera a que se aplique antes de registrar otro",
            )
        cot = _cotizar(db, contrato, payload.monto, payload.fecha_pago, payload.modalidad)  # valida que sea posible
        tipo = "amortizacion"
        concepto = (
            "Amortización a capital (baja la cuota)"
            if payload.modalidad == "amortizar_cuota"
            else "Amortización a capital (reduce el plazo)"
        )
        if cot["_cubiertas"]:  # el mismo pago cubre antes las cuotas ya vencidas
            cuota_desde = cot["_cubiertas"][0].numero_cuota
            cuota_hasta = cot["_cubiertas"][-1].numero_cuota
            d_, h_ = cot["cuotas_cubiertas"][0], cot["cuotas_cubiertas"][-1]
            concepto = f"{'Cuota ' + str(d_) if d_ == h_ else 'Cuotas ' + str(d_) + ' a ' + str(h_)} + {concepto}"
    elif payload.abono_libre:
        # ---- Abono libre: el monto se reparte en cascada entre las cuotas pendientes, en orden ----
        if payload.id_cuota or payload.cantidad_cuotas:
            raise HTTPException(status_code=422, detail="El abono se reparte solo: no indiques cuota ni cantidad de cuotas")
        if en_proceso:
            raise HTTPException(
                status_code=409,
                detail="Ya hay un pago en Caja o Facturación. Espera a que se aplique antes de registrar otro abono",
            )
        pendientes = (
            db.query(m.CronogramaPago)
            .filter(
                m.CronogramaPago.id_contrato == id_contrato,
                m.CronogramaPago.requiere_pago.is_(True),
                m.CronogramaPago.estado != m.EstadoCuotaEnum.pagada,
            )
            .order_by(m.CronogramaPago.numero_cuota)
            .all()
        )
        if not pendientes:
            raise HTTPException(status_code=409, detail="No hay cuotas pendientes en este contrato")

        if contrato.tiene_interes:
            # Con interés: solo cuotas vencidas + la próxima. Adelantar capital se hace con "Amortizar capital".
            n_vencidas = sum(1 for q in pendientes if q.fecha_pago_programada <= payload.fecha_pago)
            elegibles = pendientes[: n_vencidas + 1]
        else:
            elegibles = pendientes

        total_falta = sum((q.monto_cuota - (q.monto_pagado or Decimal("0")) for q in elegibles), Decimal("0"))
        if payload.monto > total_falta:
            extra = (
                " Para adelantar capital usa «Amortizar capital»; para liquidar todo usa «Cancelar crédito»."
                if contrato.tiene_interes
                else " Para liquidar todo usa «Cancelar crédito»."
            )
            raise HTTPException(
                status_code=409,
                detail=f"El abono (S/ {payload.monto:,.2f}) supera lo que se puede cubrir ahora (S/ {total_falta:,.2f}).{extra}",
            )

        restante = payload.monto
        tocadas = []
        for q in elegibles:
            if restante <= 0:
                break
            falta_q = q.monto_cuota - (q.monto_pagado or Decimal("0"))
            restante -= min(restante, falta_q)
            tocadas.append(q)

        cuota_desde, cuota_hasta = tocadas[0].numero_cuota, tocadas[-1].numero_cuota
        d_ = _n_pago(db, id_contrato, cuota_desde)
        h_ = _n_pago(db, id_contrato, cuota_hasta)
        if len(tocadas) == 1:
            id_cuota = tocadas[0].id
            concepto = f"Abono a la cuota {d_}"
        else:
            tipo = "cuotas"
            concepto = f"Abono a las cuotas {d_} a {h_}"
    elif payload.cantidad_cuotas:
        # ---- Varias cuotas: las N primeras pendientes, en orden ----
        if en_proceso:
            raise HTTPException(
                status_code=409,
                detail="Ya hay un pago de cuotas en Caja o Facturación. Espera a que se aplique antes de registrar otro",
            )
        pendientes = (
            db.query(m.CronogramaPago)
            .filter(
                m.CronogramaPago.id_contrato == id_contrato,
                m.CronogramaPago.requiere_pago.is_(True),
                m.CronogramaPago.estado != m.EstadoCuotaEnum.pagada,
            )
            .order_by(m.CronogramaPago.numero_cuota)
            .all()
        )
        if len(pendientes) < payload.cantidad_cuotas:
            raise HTTPException(status_code=422, detail=f"Solo hay {len(pendientes)} cuota(s) pendiente(s)")
        elegidas = pendientes[: payload.cantidad_cuotas]
        esperado = sum((q.monto_cuota - (q.monto_pagado or Decimal("0")) for q in elegidas), Decimal("0"))
        if abs(payload.monto - esperado) > Q2:
            raise HTTPException(
                status_code=422,
                detail=f"El monto de esas {len(elegidas)} cuota(s) es S/ {esperado:,.2f}, pero se indicó S/ {payload.monto:,.2f}",
            )
        cuota_desde, cuota_hasta = elegidas[0].numero_cuota, elegidas[-1].numero_cuota
        if len(elegidas) == 1:
            id_cuota = elegidas[0].id
        else:
            tipo = "cuotas"
        d_ = _n_pago(db, id_contrato, cuota_desde)
        h_ = _n_pago(db, id_contrato, cuota_hasta)
        concepto = f"Cuotas {d_} a {h_}" if d_ != h_ else f"Cuota {d_}"
    elif payload.id_cuota:
        # ---- Una sola cuota ----
        cuota = (
            db.query(m.CronogramaPago)
            .filter(m.CronogramaPago.id == payload.id_cuota, m.CronogramaPago.id_contrato == id_contrato)
            .first()
        )
        if not cuota:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="La cuota no pertenece a este contrato")
        if cuota.estado == m.EstadoCuotaEnum.pagada:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Esa cuota ya está pagada")

        if not cuota.requiere_pago:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Esa fila es solo el detalle mensual del interés y no se paga por separado",
            )
            
        if any(p.tipo in ("amortizacion", "cancelacion") for p in en_proceso):
            raise HTTPException(status_code=409, detail="Hay una amortización a capital en Caja o Facturación. Espera a que se aplique")
        for p in en_proceso:
            if p.id_cuota == cuota.id or (
                p.tipo == "cuotas" and p.cuota_desde <= cuota.numero_cuota <= p.cuota_hasta
            ):
                raise HTTPException(status_code=409, detail="Esa cuota ya tiene un pago en Caja o Facturación")
        falta = cuota.monto_cuota - (cuota.monto_pagado or Decimal("0"))
        if payload.monto > falta + Q2:
            raise HTTPException(
                status_code=409,
                detail=f"El monto (S/ {payload.monto:,.2f}) supera lo que falta de esta cuota (S/ {falta:,.2f})",
            )
        id_cuota = cuota.id
        cuota_desde = cuota_hasta = cuota.numero_cuota
        concepto = f"Cuota {_n_pago(db, id_contrato, cuota.numero_cuota)}"
    else:
        raise HTTPException(status_code=422, detail="Indica la cuota o cuántas cuotas va a pagar")

    pago = m.Pago(
        id_cuota=id_cuota,
        id_contrato=id_contrato,
        monto=payload.monto,
        fecha_pago=payload.fecha_pago,
        metodo_pago=payload.metodo_pago,
        numero_operacion=payload.numero_operacion,
        comprobante_url=payload.comprobante_url,
        registrado_por=usuario.id,
        observacion=payload.observacion,
        tipo=tipo,
        cuota_desde=cuota_desde,
        cuota_hasta=cuota_hasta,
        modalidad=payload.modalidad,
        estado="pendiente_caja",
    )
    db.add(pago)
    db.flush()

    aud.registrar(
        db, usuario, "pago", pago.id, "registrar_pago",
        {
            "id_contrato": contrato.id, "concepto": concepto, "tipo": tipo,
            "monto": str(payload.monto), "fecha_pago": payload.fecha_pago.isoformat(),
            "metodo_pago": payload.metodo_pago, "numero_operacion": payload.numero_operacion,
        },
    )

    destinatarios = sep_svc.usuarios_por_roles(
        db, usuario.id_empresa, contrato.id_proyecto, ["caja", "admin"], excluir_id=usuario.id
    )
    notifs = sep_svc.crear_notificaciones(
        db, usuario.id_empresa, destinatarios,
        "pago_pendiente_caja",
        f"{concepto}: pago por validar",
        f"{usuario.nombre} registró {concepto} por S/ {payload.monto:,.2f} (contrato {contrato.numero_contrato})",
        {"id_pago": pago.id, "id_contrato": contrato.id, "id_proyecto": contrato.id_proyecto, "estado": "pendiente_caja"},
    )
    db.commit()
    db.refresh(pago)

    await notificar_pago(
        "pago:actualizado",
        {"id": pago.id, "id_contrato": contrato.id, "estado": pago.estado,
         "concepto": concepto, "numero_contrato": contrato.numero_contrato},
        contrato.id_proyecto,
        sep_svc.notificaciones_a_dict(notifs),
        contrato.id_empresa,
    )
    return pago