from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.permisos import acciones_del_rol, acciones_efectivas
from app.deps import get_usuario_modulos_claves, require_roles
from app.models import models as m
from app.services import auditoria as aud
from app.services import separacion_service as sep_svc
from app.sockets import notificar_permisos_actualizados

router = APIRouter(prefix="/permisos", tags=["permisos"])


class PermisosUsuarioIn(BaseModel):
    modulos: list[str] = Field(default_factory=list, max_length=100)
    acciones: list[str] = Field(default_factory=list, max_length=300)


def _objetivo(db: Session, admin: m.Usuario, id_usuario: int) -> m.Usuario:
    """Solo usuarios de la misma empresa que el admin."""
    usuario = (
        db.query(m.Usuario)
        .filter(m.Usuario.id == id_usuario, m.Usuario.id_empresa == admin.id_empresa)
        .first()
    )
    if not usuario:
        raise HTTPException(404, "Usuario no encontrado")
    return usuario


@router.get("/catalogo")
def catalogo(admin: m.Usuario = Depends(require_roles("admin")), db: Session = Depends(get_db)):
    por_modulo: dict[int, list[dict]] = {}
    for p in db.query(m.Permiso).order_by(m.Permiso.id).all():
        por_modulo.setdefault(p.id_modulo, []).append({"clave": p.clave, "nombre": p.nombre})
    return [
        {"clave": mod.clave, "nombre": mod.nombre, "acciones": por_modulo.get(mod.id, [])}
        for mod in db.query(m.Modulo).order_by(m.Modulo.id).all()
    ]


@router.get("/usuarios/{id_usuario}")
def permisos_de_usuario(
    id_usuario: int,
    admin: m.Usuario = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    usuario = _objetivo(db, admin, id_usuario)
    return {
        "es_admin": usuario.rol.clave == "admin",
        "modulos": sorted(get_usuario_modulos_claves(db, usuario)),
        "acciones": sorted(acciones_efectivas(db, usuario)),
    }


@router.post("/usuarios/{id_usuario}")
async def guardar_permisos_de_usuario(
    id_usuario: int,
    payload: PermisosUsuarioIn,
    admin: m.Usuario = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    usuario = _objetivo(db, admin, id_usuario)
    if usuario.rol.clave == "admin":
        raise HTTPException(400, "El rol admin tiene acceso total y no se puede restringir")

    ids_modulo = {mod.clave: mod.id for mod in db.query(m.Modulo).all()}
    ids_accion = {p.clave: p.id for p in db.query(m.Permiso).all()}
    deseados_mod, deseadas_acc = set(payload.modulos), set(payload.acciones)
    if deseados_mod - ids_modulo.keys() or deseadas_acc - ids_accion.keys():
        raise HTTPException(422, "La lista incluye módulos o acciones que no existen")

    base_mod = {mod.clave for mod in usuario.rol.modulos}
    base_acc = acciones_del_rol(db, usuario.id_rol)
    antes = {
        "modulos": sorted(get_usuario_modulos_claves(db, usuario)),
        "acciones": sorted(acciones_efectivas(db, usuario)),
    }

    # Solo se guarda la diferencia respecto al rol
    db.query(m.UsuarioModuloPermiso).filter(m.UsuarioModuloPermiso.id_usuario == usuario.id).delete(
        synchronize_session=False
    )
    db.query(m.UsuarioPermiso).filter(m.UsuarioPermiso.id_usuario == usuario.id).delete(
        synchronize_session=False
    )
    for clave in deseados_mod - base_mod:
        db.add(m.UsuarioModuloPermiso(id_usuario=usuario.id, id_modulo=ids_modulo[clave], habilitado=True))
    for clave in base_mod - deseados_mod:
        db.add(m.UsuarioModuloPermiso(id_usuario=usuario.id, id_modulo=ids_modulo[clave], habilitado=False))
    for clave in deseadas_acc - base_acc:
        db.add(m.UsuarioPermiso(id_usuario=usuario.id, id_permiso=ids_accion[clave], concedido=True))
    for clave in base_acc - deseadas_acc:
        db.add(m.UsuarioPermiso(id_usuario=usuario.id, id_permiso=ids_accion[clave], concedido=False))

    despues = {"modulos": sorted(deseados_mod), "acciones": sorted(deseadas_acc)}
    aud.registrar(
        db, admin, "usuario", usuario.id, "editar_permisos",
        {"antes": antes, "despues": despues},
    )

    # Aviso solo al usuario afectado, y solo si algo cambió de verdad
    hubo_cambio = antes != despues
    notifs = []
    if hubo_cambio:
        notifs = sep_svc.crear_notificaciones(
            db, usuario.id_empresa, [usuario],
            "permisos_actualizados",
            "Tus permisos fueron actualizados",
            f"{admin.nombre} actualizó tus accesos. Ya están activos en tu cuenta.",
            {"id_usuario_accion": admin.id},
        )
    db.commit()
    if hubo_cambio:
        await notificar_permisos_actualizados(usuario.id, sep_svc.notificaciones_a_dict(notifs))
    return {"modulos": sorted(deseados_mod), "acciones": sorted(deseadas_acc)}