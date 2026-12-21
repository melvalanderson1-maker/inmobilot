"""permisos de lotes: ver, crear, editar, cambiar estado, ubicar en mapa"""
from alembic import op
import sqlalchemy as sa

revision = "n8b4f1d69e2f"
down_revision = "m7a3e0c58d1e"
branch_labels = None
depends_on = None

PERMISOS = [
    ("ver_lotes", "Ver lotes"),
    ("crear_lote", "Crear lotes"),
    ("editar_lote", "Editar lotes (datos, imágenes y partida registral)"),
    ("cambiar_estado_lote", "Cambiar el estado de un lote"),
    ("ubicar_lote_mapa", "Ubicar lotes en el mapa"),
]


def upgrade() -> None:
    conn = op.get_bind()
    for clave, nombre in PERMISOS:
        conn.execute(
            sa.text(
                "INSERT INTO permisos (clave, nombre, id_modulo) "
                "VALUES (:c, :n, (SELECT id FROM modulos WHERE clave = 'lotes')) ON CONFLICT (clave) DO NOTHING"
            ),
            {"c": clave, "n": nombre},
        )
    # Ver, crear y cambiar estado: todos los roles que hoy tienen el módulo Lotes
    conn.execute(sa.text(
        "INSERT INTO rol_permiso (id_rol, id_permiso) "
        "SELECT DISTINCT rm.id_rol, p.id FROM rol_modulo rm "
        "JOIN modulos mo ON mo.id = rm.id_modulo AND mo.clave = 'lotes' "
        "CROSS JOIN permisos p "
        "WHERE p.clave IN ('ver_lotes', 'crear_lote', 'cambiar_estado_lote') "
        "ON CONFLICT DO NOTHING"
    ))
    # Admin y gerencia: los 5
    conn.execute(sa.text(
        "INSERT INTO rol_permiso (id_rol, id_permiso) "
        "SELECT r.id, p.id FROM roles r CROSS JOIN permisos p "
        "WHERE r.clave IN ('admin', 'gerencia') "
        "AND p.clave IN ('ver_lotes', 'crear_lote', 'editar_lote', 'cambiar_estado_lote', 'ubicar_lote_mapa') "
        "ON CONFLICT DO NOTHING"
    ))


def downgrade() -> None:
    op.get_bind().execute(sa.text(
        "DELETE FROM permisos WHERE clave IN "
        "('ver_lotes', 'crear_lote', 'editar_lote', 'cambiar_estado_lote', 'ubicar_lote_mapa')"
    ))