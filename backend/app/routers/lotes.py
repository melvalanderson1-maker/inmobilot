from datetime import date
from decimal import Decimal

from sqlalchemy import func

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session, joinedload

from app.core.database import get_db
from app.deps import require_modulo, get_ids_proyectos_usuario
from app.core.permisos import tiene_permiso
from app.models import models as m
from app.schemas import schemas as s
from app.services import separacion_service as sep_svc
from app.sockets import notificar_nuevo_lote, notificar_cambio_estado_lote, notificar_actualizacion_lote

router = APIRouter(prefix="/lotes", tags=["lotes"])


def _validar_acceso_proyecto(db: Session, usuario: m.Usuario, id_proyecto: int):
    ids_permitidos = get_ids_proyectos_usuario(db, usuario)
    if ids_permitidos is not None and id_proyecto not in ids_permitidos:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="No tienes acceso a este proyecto")


def _exigir(db: Session, usuario: m.Usuario, *claves: str):
    """Basta con tener uno de los permisos indicados."""
    if not any(tiene_permiso(db, usuario, c) for c in claves):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="No tienes permiso para esta acción")

@router.get("", response_model=list[s.LoteOut])
def listar_lotes(
    id_proyecto: int,
    usuario: m.Usuario = Depends(require_modulo("lotes")),
    db: Session = Depends(get_db),
):
    _exigir(db, usuario, "ver_lotes")
    _validar_acceso_proyecto(db, usuario, id_proyecto)

    query = (
        db.query(m.Lote)
        .options(
            joinedload(m.Lote.imagenes),
            joinedload(m.Lote.usuario_creador),
            joinedload(m.Lote.usuario_actualizador),
        )
        .filter(m.Lote.id_proyecto == id_proyecto)
    )

    if usuario.rol.clave == "comisionista":
        query = query.filter(m.Lote.estado.in_([m.EstadoLoteEnum.libre, m.EstadoLoteEnum.separado]))

    lotes = query.order_by(m.Lote.codigo.asc()).all()
    return [s.LoteOut.desde_lote(lote) for lote in lotes]


SEP_ACTIVAS_LOTE = (
    m.EstadoSeparacionEnum.pendiente_caja,
    m.EstadoSeparacionEnum.pendiente_facturacion,
    m.EstadoSeparacionEnum.vigente,
)
SEP_NULAS_LOTE = (
    m.EstadoSeparacionEnum.rechazada,
    m.EstadoSeparacionEnum.anulada,
    m.EstadoSeparacionEnum.vencida,
    m.EstadoSeparacionEnum.devuelta,
)


@router.get("/operaciones")
def operaciones_por_lote(
    id_proyecto: int,
    usuario: m.Usuario = Depends(require_modulo("lotes")),
    db: Session = Depends(get_db),
):
    """Por cada lote con movimiento: ejecutivo dueño, situación de pago y sus ventas/separaciones.
    Se consume junto a GET /lotes (se cruzan por id_lote en el frontend)."""
    _exigir(db, usuario, "ver_lotes")
    _validar_acceso_proyecto(db, usuario, id_proyecto)

    # El comisionista no ve ventas ni ejecutivos.
    if usuario.rol.clave == "comisionista":
        return []

    es_ejecutivo = usuario.rol.clave == "ejecutivo_ventas"
    hoy = date.today()
    EV = m.EstadoVentaEnum
    EC = m.EstadoCuotaEnum

    ventas = (
        db.query(m.Venta)
        .options(joinedload(m.Venta.contrato))
        .filter(m.Venta.id_proyecto == id_proyecto)
        .order_by(m.Venta.id.asc())
        .all()
    )
    seps = (
        db.query(m.Separacion)
        .options(joinedload(m.Separacion.ejecutivo))
        .filter(m.Separacion.id_proyecto == id_proyecto)
        .order_by(m.Separacion.id.asc())
        .all()
    )
    sep_por_id = {sp.id: sp for sp in seps}

    ids_contratos = [v.id_contrato for v in ventas if v.id_contrato]
    cuotas: dict[int, list] = {}
    ultimo_pago: dict[int, date] = {}
    if ids_contratos:
        filas = (
            db.query(
                m.CronogramaPago.id_contrato,
                m.CronogramaPago.estado,
                m.CronogramaPago.requiere_pago,
                m.CronogramaPago.fecha_pago_programada,
            )
            .filter(m.CronogramaPago.id_contrato.in_(ids_contratos))
            .all()
        )
        for idc, est, req, fecha in filas:
            cuotas.setdefault(idc, []).append((est, req, fecha))
        pagos = (
            db.query(m.Pago.id_contrato, func.max(m.Pago.fecha_pago))
            .filter(m.Pago.id_contrato.in_(ids_contratos), m.Pago.estado == "validado")
            .group_by(m.Pago.id_contrato)
            .all()
        )
        for idc, f in pagos:
            ultimo_pago[idc] = f

    nombres: dict[int, str] = {sp.id_ejecutivo: sp.ejecutivo.nombre for sp in seps if sp.ejecutivo}
    ids_reg = {v.id_usuario_registro for v in ventas if v.id_usuario_registro and v.id_usuario_registro not in nombres}
    if ids_reg:
        for u in db.query(m.Usuario).filter(m.Usuario.id.in_(ids_reg)).all():
            nombres[u.id] = u.nombre

    res: dict[int, dict] = {}

    def nodo(id_lote: int) -> dict:
        return res.setdefault(
            id_lote,
            {
                "id_lote": id_lote,
                "situacion": "sin_operacion",
                "ejecutivo_id": None,
                "ejecutivo_nombre": None,
                "ventas": [],
                "separaciones": [],
                "_ej_venta": None,
                "_ej_sep": None,
            },
        )

    for v in ventas:
        n = nodo(v.id_lote)
        c = v.contrato
        nula = v.estado in (EV.anulada, EV.cancelada)
        if c is not None and c.estado == m.EstadoContratoEnum.anulado:
            nula = True

        pagado = False
        pendientes = 0
        vencidas = 0
        if not nula:
            if v.estado == EV.finalizada:
                pagado = True
            if c is not None:
                req = [q for q in cuotas.get(c.id, []) if q[1]]
                pendientes = sum(1 for q in req if q[0] != EC.pagada)
                vencidas = sum(
                    1 for q in req
                    if q[0] != EC.pagada and (q[0] == EC.vencida or (q[2] and q[2] < hoy))
                )
                if c.estado == m.EstadoContratoEnum.cancelado or (req and pendientes == 0):
                    pagado = True

        if nula:
            pago = "nula"
        elif pagado:
            pago = "cancelado"
        elif c is None:
            pago = "en_tramite"
        elif vencidas > 0 or c.estado == m.EstadoContratoEnum.moroso:
            pago = "con_deuda"
        else:
            pago = "pagando"

        fecha_canc = None
        if pago == "cancelado" and c is not None:
            f = ultimo_pago.get(c.id) or c.fecha_contrato
            fecha_canc = f.isoformat() if f else None

        sp = sep_por_id.get(v.id_separacion) if v.id_separacion else None
        id_ej = sp.id_ejecutivo if sp else v.id_usuario_registro
        if not nula and id_ej:
            n["_ej_venta"] = id_ej

        n["ventas"].append(
            {
                "id": v.id,
                "estado": v.estado.value if hasattr(v.estado, "value") else str(v.estado),
                "id_contrato": v.id_contrato,
                "pago": pago,
                "cancelado": pago == "cancelado",
                "fecha_cancelacion": fecha_canc,
                "cuotas_pendientes": pendientes,
                "nula": nula,
                "puede_abrir": True,
            }
        )

    for sp in seps:
        n = nodo(sp.id_lote)
        nula = sp.estado in SEP_NULAS_LOTE
        activa = sp.estado in SEP_ACTIVAS_LOTE
        if activa:
            n["_ej_sep"] = sp.id_ejecutivo
        n["separaciones"].append(
            {
                "id": sp.id,
                "estado": sp.estado.value if hasattr(sp.estado, "value") else str(sp.estado),
                "fecha": sp.fecha_inicio.isoformat() if sp.fecha_inicio else None,
                "nula": nula,
                "activa": activa,
                "puede_abrir": (not es_ejecutivo) or sp.id_ejecutivo == usuario.id,
            }
        )

    salida = []
    for n in res.values():
        validas = [v for v in n["ventas"] if not v["nula"]]
        if any(v["pago"] == "cancelado" for v in validas):
            n["situacion"] = "cancelado"
        elif any(v["pago"] == "con_deuda" for v in validas):
            n["situacion"] = "con_deuda"
        elif any(v["pago"] == "pagando" for v in validas):
            n["situacion"] = "pagando"
        elif any(v["pago"] == "en_tramite" for v in validas):
            n["situacion"] = "en_tramite"
        elif any(sp["activa"] for sp in n["separaciones"]):
            n["situacion"] = "separado"

        id_ej = n.pop("_ej_venta") or n.pop("_ej_sep", None)
        n.pop("_ej_sep", None)
        if id_ej:
            n["ejecutivo_id"] = id_ej
            n["ejecutivo_nombre"] = nombres.get(id_ej)
        salida.append(n)
    return salida


@router.get("/{id_lote}", response_model=s.LoteOut)
def obtener_lote(
    id_lote: int,
    usuario: m.Usuario = Depends(require_modulo("lotes")),
    db: Session = Depends(get_db),
):
    lote = (
        db.query(m.Lote)
        .options(
            joinedload(m.Lote.imagenes),
            joinedload(m.Lote.usuario_creador),
            joinedload(m.Lote.usuario_actualizador),
        )
        .filter(m.Lote.id == id_lote)
        .first()
    )
    _exigir(db, usuario, "ver_lotes")
    if not lote:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lote no encontrado")
    _validar_acceso_proyecto(db, usuario, lote.id_proyecto)
    return s.LoteOut.desde_lote(lote)


@router.post("", response_model=s.LoteOut, status_code=status.HTTP_201_CREATED)
async def crear_lote(
    payload: s.LoteCreate,
    usuario: m.Usuario = Depends(require_modulo("lotes")),
    db: Session = Depends(get_db),
):
    _exigir(db, usuario, "crear_lote")
    _validar_acceso_proyecto(db, usuario, payload.id_proyecto)

    existe = (
        db.query(m.Lote)
        .filter(m.Lote.id_proyecto == payload.id_proyecto, m.Lote.codigo == payload.codigo)
        .first()
    )
    if existe:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Ya existe un lote con ese código en el proyecto")

    lote = m.Lote(**payload.model_dump(), creado_por=usuario.id)
    db.add(lote)
    db.commit()
    db.refresh(lote)

    historial = m.LoteEstadoHistorial(
        id_lote=lote.id,
        estado_anterior=None,
        estado_nuevo=lote.estado,
        id_usuario=usuario.id,
        observacion="Registro inicial del lote",
    )
    db.add(historial)

    notif = m.Notificacion(
        id_empresa=usuario.id_empresa,
        id_usuario_destino=None,
        tipo="nuevo_lote",
        titulo="Nuevo lote registrado",
        mensaje=f"{usuario.nombre} registró el lote {lote.codigo}",
        data={
            "id_lote": lote.id,
            "id_proyecto": lote.id_proyecto,
            "id_usuario_accion": usuario.id,
            "usuario_accion_nombre": usuario.nombre,
        },
    )
    db.add(notif)
    db.commit()
    db.refresh(lote)

    lote_completo = db.query(m.Lote).options(
        joinedload(m.Lote.imagenes), joinedload(m.Lote.usuario_creador), joinedload(m.Lote.usuario_actualizador)
    ).filter(m.Lote.id == lote.id).first()
    lote_out = s.LoteOut.desde_lote(lote_completo)

    await notificar_nuevo_lote(
        lote_out.model_dump(mode="json"),
        id_proyecto=lote.id_proyecto,
        id_empresa=usuario.id_empresa,
    )

    return lote_out


@router.patch("/{id_lote}", response_model=s.LoteOut)
async def actualizar_lote(
    id_lote: int,
    payload: s.LoteUpdate,
    usuario: m.Usuario = Depends(require_modulo("lotes")),
    db: Session = Depends(get_db),
):
    lote = db.query(m.Lote).filter(m.Lote.id == id_lote).first()
    if not lote:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lote no encontrado")
    _validar_acceso_proyecto(db, usuario, lote.id_proyecto)

    datos = payload.model_dump(exclude_unset=True)

    # Solo ubicar en el mapa -> permiso del mapa; cualquier otro dato -> editar
    if datos and set(datos) <= {"mapa_x", "mapa_y"}:
        _exigir(db, usuario, "ubicar_lote_mapa", "editar_lote")
    else:
        _exigir(db, usuario, "editar_lote")

    if lote.estado == m.EstadoLoteEnum.vendido:
        # En un lote vendido no se tocan área ni precios (sí imágenes, mapa y documento)
        protegidos = (
            "area_m2", "perimetro", "precio_m2_base", "precio_total_base",
            "precio_m2_contado", "precio_total_contado", "precio_m2_financiado",
            "inicial_financiado", "monto_financiado", "precio_total_financiado",
            "inicial_financiado_60c", "cuota_mensual_60c",
        )
        for campo in protegidos:
            if campo in datos and datos[campo] is not None:
                actual = getattr(lote, campo)
                if actual is None or Decimal(str(actual)) != Decimal(str(datos[campo])):
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="El lote está vendido: no se pueden modificar su área ni sus precios.",
                    )

    for campo, valor in datos.items():
        setattr(lote, campo, valor)
    lote.actualizado_por = usuario.id

    notif = m.Notificacion(
        id_empresa=usuario.id_empresa,
        id_usuario_destino=None,
        tipo="actualizacion_lote",
        titulo=f"Lote {lote.codigo} actualizado",
        mensaje=f"{usuario.nombre} actualizó los datos del lote",
        data={
            "id_lote": lote.id,
            "id_proyecto": lote.id_proyecto,
            "id_usuario_accion": usuario.id,
            "usuario_accion_nombre": usuario.nombre,
        },
    )
    db.add(notif)

    db.commit()
    db.refresh(lote)

    lote_completo = db.query(m.Lote).options(
        joinedload(m.Lote.imagenes), joinedload(m.Lote.usuario_creador), joinedload(m.Lote.usuario_actualizador)
    ).filter(m.Lote.id == lote.id).first()
    lote_out = s.LoteOut.desde_lote(lote_completo)

    await notificar_actualizacion_lote(
        lote_out.model_dump(mode="json"),
        id_proyecto=lote.id_proyecto,
        id_empresa=usuario.id_empresa,
    )

    return lote_out


@router.patch("/{id_lote}/estado", response_model=s.LoteOut)
async def cambiar_estado_lote(
    id_lote: int,
    payload: s.LoteEstadoUpdate,
    usuario: m.Usuario = Depends(require_modulo("lotes")),
    db: Session = Depends(get_db),
):
    lote = db.query(m.Lote).filter(m.Lote.id == id_lote).first()
    if not lote:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lote no encontrado")
    _validar_acceso_proyecto(db, usuario, lote.id_proyecto)

    _exigir(db, usuario, "cambiar_estado_lote")
    sep_svc.validar_cambio_manual_estado_lote(lote, payload.estado)

    estado_anterior = lote.estado
    lote.estado = payload.estado
    lote.actualizado_por = usuario.id

    historial = m.LoteEstadoHistorial(
        id_lote=lote.id,
        estado_anterior=estado_anterior,
        estado_nuevo=payload.estado,
        id_usuario=usuario.id,
        observacion=payload.observacion,
    )
    db.add(historial)

    notif = m.Notificacion(
        id_empresa=usuario.id_empresa,
        id_usuario_destino=None,
        tipo="cambio_estado_lote",
        titulo=f"Lote {lote.codigo} cambió a {payload.estado.value}",
        mensaje=f"{usuario.nombre} cambió el estado" + (f": {payload.observacion}" if payload.observacion else ""),
        data={
            "id_lote": lote.id,
            "id_proyecto": lote.id_proyecto,
            "estado": payload.estado.value,
            "id_usuario_accion": usuario.id,
            "usuario_accion_nombre": usuario.nombre,
        },
    )
    db.add(notif)

    db.commit()
    db.refresh(lote)

    lote_completo = (
        db.query(m.Lote)
        .options(
            joinedload(m.Lote.imagenes),
            joinedload(m.Lote.usuario_creador),
            joinedload(m.Lote.usuario_actualizador),
        )
        .filter(m.Lote.id == lote.id)
        .first()
    )
    lote_out = s.LoteOut.desde_lote(lote_completo)

    await notificar_cambio_estado_lote(
        lote_out.model_dump(mode="json"),
        id_proyecto=lote.id_proyecto,
        id_empresa=usuario.id_empresa,
    )

    return lote_out

@router.post("/{id_lote}/imagenes", response_model=s.LoteImagenOut, status_code=status.HTTP_201_CREATED)
async def agregar_imagen_lote(
    id_lote: int,
    payload: s.LoteImagenCreate,
    usuario: m.Usuario = Depends(require_modulo("lotes")),
    db: Session = Depends(get_db),
):
    lote = db.query(m.Lote).filter(m.Lote.id == id_lote).first()
    if not lote:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lote no encontrado")
    _validar_acceso_proyecto(db, usuario, lote.id_proyecto)

    _exigir(db, usuario, "crear_lote", "editar_lote")
    imagen = m.LoteImagen(
        id_lote=id_lote,
        url=payload.url,
        es_portada=payload.es_portada,
        orden=payload.orden,
    )
    db.add(imagen)
    db.commit()
    db.refresh(imagen)

    lote_completo = (
        db.query(m.Lote)
        .options(
            joinedload(m.Lote.imagenes),
            joinedload(m.Lote.usuario_creador),
            joinedload(m.Lote.usuario_actualizador),
        )
        .filter(m.Lote.id == id_lote)
        .first()
    )
    await notificar_actualizacion_lote(
        s.LoteOut.desde_lote(lote_completo).model_dump(mode="json"),
        id_proyecto=lote.id_proyecto,
        id_empresa=usuario.id_empresa,
    )

    return imagen


@router.delete("/{id_lote}/imagenes/{id_imagen}", status_code=status.HTTP_204_NO_CONTENT)
async def eliminar_imagen_lote(
    id_lote: int,
    id_imagen: int,
    usuario: m.Usuario = Depends(require_modulo("lotes")),
    db: Session = Depends(get_db),
):
    lote = db.query(m.Lote).filter(m.Lote.id == id_lote).first()
    if not lote:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lote no encontrado")
    _validar_acceso_proyecto(db, usuario, lote.id_proyecto)

    _exigir(db, usuario, "editar_lote")
    imagen = db.query(m.LoteImagen).filter(m.LoteImagen.id == id_imagen, m.LoteImagen.id_lote == id_lote).first()
    if not imagen:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Imagen no encontrada")

    db.delete(imagen)
    db.commit()

    lote_completo = (
        db.query(m.Lote)
        .options(
            joinedload(m.Lote.imagenes),
            joinedload(m.Lote.usuario_creador),
            joinedload(m.Lote.usuario_actualizador),
        )
        .filter(m.Lote.id == id_lote)
        .first()
    )
    await notificar_actualizacion_lote(
        s.LoteOut.desde_lote(lote_completo).model_dump(mode="json"),
        id_proyecto=lote.id_proyecto,
        id_empresa=usuario.id_empresa,
    )