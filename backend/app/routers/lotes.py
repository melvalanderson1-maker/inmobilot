from decimal import Decimal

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