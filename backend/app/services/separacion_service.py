"""Lógica de negocio del módulo de separaciones."""
import io
import os
import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException, status

from sqlalchemy.orm import Session, joinedload, selectinload

from app.core.config import settings
from app.deps import get_ids_proyectos_usuario
from app.models import models as m
from app.schemas import schemas as s

E = m.EstadoSeparacionEnum

_BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # backend/app


ESTADOS_ACTIVOS = (
    E.pendiente_caja,
    E.pendiente_facturacion,
    E.vigente,
    E.devolucion_pendiente,
)
ESTADOS_CERRADOS = (E.convertida, E.devuelta, E.rechazada, E.anulada)

# Carga de datos históricos: permite registrar separaciones sobre lotes que NO están libres
# (separado / vendido / bloqueado). El lote conserva su estado. Poner en False al terminar la carga.
PERMITIR_SEPARAR_LOTES_OCUPADOS = True

# Mientras dure la carga de datos: permite editar TODO (campos y archivos), incluso en separaciones cerradas.
# Poner en False al terminar la carga.
PERMITIR_EDITAR_TODO = True

_ZONA_PERU = timezone(timedelta(hours=-5))  # Perú no tiene horario de verano


def hoy_peru() -> date:
    return datetime.now(_ZONA_PERU).date()


def ahora_utc() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def validar_acceso_proyecto(db: Session, usuario: m.Usuario, id_proyecto: int):
    ids_permitidos = get_ids_proyectos_usuario(db, usuario)
    if ids_permitidos is not None and id_proyecto not in ids_permitidos:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="No tienes acceso a este proyecto")


def cargar_separacion(db: Session, id_separacion: int, usuario: m.Usuario) -> m.Separacion:
    sep = (
        db.query(m.Separacion)
        .options(
            joinedload(m.Separacion.cliente),
            joinedload(m.Separacion.lote),
            joinedload(m.Separacion.ejecutivo),
            joinedload(m.Separacion.validador),
            selectinload(m.Separacion.comprobantes),
            selectinload(m.Separacion.devoluciones),
        )
        .filter(m.Separacion.id == id_separacion, m.Separacion.id_empresa == usuario.id_empresa)
        .first()
    )
    if not sep:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Separación no encontrada")
    validar_acceso_proyecto(db, usuario, sep.id_proyecto)
    if usuario.rol.clave == "ejecutivo_ventas" and sep.id_ejecutivo != usuario.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Esta separación pertenece a otro ejecutivo")
    return sep


# ------------------------------------------------------- notificaciones ---

def unicos(usuarios, excluir_id: int | None = None) -> list[m.Usuario]:
    vistos: set[int] = set()
    resultado = []
    for u in usuarios:
        if u is None or u.id == excluir_id or u.id in vistos:
            continue
        vistos.add(u.id)
        resultado.append(u)
    return resultado


def _usuarios_por_roles_base(
    db: Session, id_empresa: int, id_proyecto: int, claves_roles: list[str], excluir_id: int | None = None
) -> list[m.Usuario]:
    """Usuarios activos de la empresa con alguno de esos roles y acceso al proyecto."""
    usuarios = (
        db.query(m.Usuario)
        .join(m.Rol, m.Usuario.id_rol == m.Rol.id)
        .filter(
            m.Usuario.id_empresa == id_empresa,
            m.Usuario.activo.is_(True),
            m.Rol.clave.in_(claves_roles),
        )
        .all()
    )
    ids_con_acceso = {
        f[0]
        for f in db.query(m.UsuarioProyecto.id_usuario)
        .filter(m.UsuarioProyecto.id_proyecto == id_proyecto)
        .all()
    }
    resultado = []
    for u in usuarios:
        if excluir_id is not None and u.id == excluir_id:
            continue
        if u.rol.clave in ("admin", "gerencia") or u.id in ids_con_acceso:
            resultado.append(u)
    return resultado


# Qué permisos del panel equivalen a cada rol para efectos de AVISOS
ROL_A_ACCIONES = {
    "caja": {"validar_pago", "validar_voucher"},
    "facturacion": {"facturar_pago"},
    "cobranza": {"gestionar_cobranza"},
    "legal": {"gestionar_rrpp"},
    "gerencia": {"aprobar_autorizacion", "aprobar_devolucion"},
}


def _sigue_aplicando(db, u) -> bool:
    """Un usuario de rol 'caja' al que se le quitó el permiso en el panel ya no recibe avisos de Caja."""
    from app.core.permisos import tiene_permiso

    acciones = ROL_A_ACCIONES.get(u.rol.clave)
    if u.rol.clave == "admin" or not acciones:
        return True
    return any(tiene_permiso(db, u, a) for a in acciones)


def usuarios_por_roles(db, id_empresa, id_proyecto, roles, excluir_id=None):
    """Destinatarios de un aviso: los de esos roles + quienes tengan el permiso equivalente en el panel."""
    from app.core.permisos import tiene_permiso
    from app.deps import get_ids_proyectos_usuario

    base = [
        u for u in _usuarios_por_roles_base(db, id_empresa, id_proyecto, roles, excluir_id=excluir_id)
        if _sigue_aplicando(db, u)
    ]

    acciones = set()
    for r in roles:
        acciones |= ROL_A_ACCIONES.get(r, set())
    if not acciones:
        return base

    ya = {u.id for u in base}
    extra = []
    for u in db.query(m.Usuario).filter(m.Usuario.id_empresa == id_empresa).all():
        if u.id in ya or u.id == excluir_id or not getattr(u, "activo", True):
            continue
        if not any(tiene_permiso(db, u, a) for a in acciones):
            continue
        ids = get_ids_proyectos_usuario(db, u)
        if id_proyecto is not None and ids is not None and id_proyecto not in ids:
            continue
        extra.append(u)
    return base + extra

def crear_notificaciones(
    db: Session, id_empresa: int, destinatarios: list[m.Usuario],
    tipo: str, titulo: str, mensaje: str, data: dict,
) -> list[m.Notificacion]:
    notifs = []
    for u in destinatarios:
        n = m.Notificacion(
            id_empresa=id_empresa,
            id_usuario_destino=u.id,
            tipo=tipo,
            titulo=titulo,
            mensaje=mensaje[:300],
            data=data,
        )
        db.add(n)
        notifs.append(n)
    return notifs


def notificaciones_a_dict(notifs: list[m.Notificacion]) -> list[dict]:
    """Llamar DESPUÉS del commit (necesita id y created_at)."""
    salida = []
    for n in notifs:
        d = s.NotificacionOut.model_validate(n).model_dump(mode="json")
        d["id_usuario_destino"] = n.id_usuario_destino
        salida.append(d)
    return salida


def resumen_socket(sep: m.Separacion) -> dict:
    """Datos mínimos para el evento en tiempo real (sin DNI, montos ni archivos)."""
    return {"id": sep.id, "id_proyecto": sep.id_proyecto, "id_lote": sep.id_lote, "estado": sep.estado.value}


# ------------------------------------------------- precio de separación ---

def validar_precio_descontado(lote: m.Lote, precio_descontado, tipo_pago) -> None:
    """
    Permite establecer el precio final libremente:
    menor, igual o mayor al precio de lista.
    """
    return None
# ----------------------------------------------------------------- lote ---

def validar_cambio_manual_estado_lote(lote: m.Lote, nuevo_estado: m.EstadoLoteEnum) -> None:
    """Un lote vendido está bloqueado: solo se libera anulando la venta o el contrato."""
    if lote.estado == m.EstadoLoteEnum.vendido and nuevo_estado != m.EstadoLoteEnum.vendido:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="El lote está vendido y no se puede cambiar de estado. Para liberarlo hay que anular la venta o el contrato.",
        )
    if nuevo_estado == m.EstadoLoteEnum.vendido and lote.estado != m.EstadoLoteEnum.vendido:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Un lote solo pasa a vendido al iniciar una venta. No se puede marcar a mano.",
        )


def cambiar_estado_lote(
    db: Session, lote: m.Lote, nuevo_estado: m.EstadoLoteEnum, usuario: m.Usuario, observacion: str
) -> bool:
    anterior = lote.estado
    if anterior == nuevo_estado:
        return False
    lote.estado = nuevo_estado
    lote.actualizado_por = usuario.id
    db.add(m.LoteEstadoHistorial(
        id_lote=lote.id,
        estado_anterior=anterior,
        estado_nuevo=nuevo_estado,
        id_usuario=usuario.id,
        observacion=observacion[:300],
    ))
    db.add(m.Notificacion(
        id_empresa=usuario.id_empresa,
        id_usuario_destino=None,
        tipo="cambio_estado_lote",
        titulo=f"Lote {lote.codigo} cambió a {nuevo_estado.value}",
        mensaje=observacion[:300],
        data={
            "id_lote": lote.id,
            "id_proyecto": lote.id_proyecto,
            "estado": nuevo_estado.value,
            "id_usuario_accion": usuario.id,
            "usuario_accion_nombre": usuario.nombre,
        },
    ))
    return True


def lote_out_dict(db: Session, id_lote: int) -> dict:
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
    return s.LoteOut.desde_lote(lote).model_dump(mode="json")


# ------------------------------------------------------------- vencidas ---

def marcar_vencidas(db: Session, id_empresa: int, id_proyecto: int) -> None:
    """Pasa a 'vencida' las separaciones vigentes cuya fecha ya pasó.
    NO libera el lote: alguien debe confirmarlo (endpoint /liberar)."""
    vencidas = (
        db.query(m.Separacion)
        .options(joinedload(m.Separacion.lote), joinedload(m.Separacion.ejecutivo))
        .filter(
            m.Separacion.id_empresa == id_empresa,
            m.Separacion.id_proyecto == id_proyecto,
            m.Separacion.estado == E.vigente,
            m.Separacion.fecha_vencimiento < hoy_peru(),
        )
        .all()
    )
    if not vencidas:
        return
    for sep in vencidas:
        sep.estado = E.vencida
        destinatarios = unicos(
            [sep.ejecutivo] + usuarios_por_roles(db, id_empresa, id_proyecto, ["admin", "gerencia", "supervisor"])
        )
        crear_notificaciones(
            db, id_empresa, destinatarios,
            "separacion_vencida",
            f"Separación vencida: lote {sep.lote.codigo}",
            f"Venció el {sep.fecha_vencimiento:%d/%m/%Y}. El lote sigue separado hasta que se confirme su liberación.",
            {"id_separacion": sep.id, "id_proyecto": id_proyecto, "id_lote": sep.id_lote, "estado": "vencida"},
        )
    db.commit()



# --------------------------------------------------------------- proforma --

# --------------------------------------------------------------- documentos --

def nombre_proyecto(db: Session, id_proyecto: int) -> str:
    proyecto = db.query(m.Proyecto).filter(m.Proyecto.id == id_proyecto).first()
    return proyecto.nombre if proyecto else ""


def generar_documento(db: Session, sep: m.Separacion, con_clausulas: bool) -> str:
    """Genera proforma (sin cláusulas) o contrato (con cláusulas) y devuelve la URL."""
    from app.services import documento_separacion as doc

    contenido = doc.generar_docx(sep, nombre_proyecto(db, sep.id_proyecto), con_clausulas)
    prefijo = "contrato" if con_clausulas else "proforma"
    return doc.guardar_documento(prefijo, sep.id, contenido, settings.PUBLIC_URL_BASE)


def generar_documento_proforma(db: Session, pf: m.Proforma) -> str:
    """Proforma rápida: reutiliza el mismo documento de la separación, sin guardar ninguna separación.
    Se arma una Separacion SOLO en memoria (nunca se agrega a la sesión) con los datos de la proforma."""
    from decimal import Decimal

    from app.services import documento_separacion as doc

    cliente = pf.cliente or m.Cliente(
        tipo_persona="natural",
        tipo_documento="DNI",
        numero_documento=pf.prospecto_documento or "",
        nombres=pf.prospecto_nombre or "",
        apellidos="",
        telefono=pf.prospecto_telefono,
        activo=True,
    )
    sep = m.Separacion(
        id=pf.id,
        id_empresa=pf.id_empresa,
        id_proyecto=pf.id_proyecto,
        id_lote=pf.id_lote,
        fecha_inicio=pf.fecha_emision,
        fecha_vencimiento=pf.precio_valido_hasta,
        importe=pf.importe if pf.importe is not None else Decimal("0"),
        tipo_pago=m.FormaPagoEnum(pf.tipo_pago) if pf.tipo_pago else None,
        precio_valido_hasta=pf.precio_valido_hasta,
        precio_descontado=pf.precio_descontado,
        estado=E.vigente,
    )
    sep.lote = pf.lote
    sep.cliente = cliente
    sep.ejecutivo = pf.ejecutivo

    contenido = doc.generar_docx(sep, nombre_proyecto(db, pf.id_proyecto), False)
    return doc.guardar_documento("proforma_rapida", pf.id, contenido, settings.PUBLIC_URL_BASE)