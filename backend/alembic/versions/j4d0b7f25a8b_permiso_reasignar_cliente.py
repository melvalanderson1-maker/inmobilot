"""permiso reasignar_cliente"""
from alembic import op
import sqlalchemy as sa

revision = "j4d0b7f25a8b"
down_revision = "i3c9a6e14f7a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    conn.execute(sa.text(
        "INSERT INTO permisos (clave, nombre, id_modulo) "
        "VALUES ('reasignar_cliente', 'Reasignar clientes a otro ejecutivo', "
        "(SELECT id FROM modulos WHERE clave = 'clientes')) ON CONFLICT (clave) DO NOTHING"
    ))
    conn.execute(sa.text(
        "INSERT INTO rol_permiso (id_rol, id_permiso) "
        "SELECT r.id, p.id FROM roles r CROSS JOIN permisos p "
        "WHERE r.clave = 'gerencia' AND p.clave = 'reasignar_cliente' ON CONFLICT DO NOTHING"
    ))


def downgrade() -> None:
    op.get_bind().execute(sa.text("DELETE FROM permisos WHERE clave = 'reasignar_cliente'"))