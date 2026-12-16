"""Acciones permitidas: las del rol más las excepciones del usuario."""
from sqlalchemy.orm import Session

from app.models import models as m


def acciones_del_rol(db: Session, id_rol: int) -> set[str]:
    filas = (
        db.query(m.Permiso.clave)
        .join(m.RolPermiso, m.RolPermiso.id_permiso == m.Permiso.id)
        .filter(m.RolPermiso.id_rol == id_rol)
        .all()
    )
    return {c for (c,) in filas}


def acciones_efectivas(db: Session, usuario: m.Usuario) -> set[str]:
    if usuario.rol.clave == "admin":
        return {c for (c,) in db.query(m.Permiso.clave).all()}
    acciones = acciones_del_rol(db, usuario.id_rol)
    excepciones = (
        db.query(m.Permiso.clave, m.UsuarioPermiso.concedido)
        .join(m.UsuarioPermiso, m.UsuarioPermiso.id_permiso == m.Permiso.id)
        .filter(m.UsuarioPermiso.id_usuario == usuario.id)
        .all()
    )
    for clave, concedido in excepciones:
        if concedido:
            acciones.add(clave)
        else:
            acciones.discard(clave)
    return acciones


def tiene_permiso(db, usuario, accion: str) -> bool:
    """Admin siempre; el resto según rol + excepciones del panel."""
    if usuario.rol.clave == "admin":
        return True
    return accion in acciones_efectivas(db, usuario)