"""permiso ver_pagos_todos"""
from alembic import op
import sqlalchemy as sa

revision = "k5e1c8a36b9c"
down_revision = "j4d0b7f25a8b"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    conn.execute(sa.text(
        "INSERT INTO permisos (clave, nombre, id_modulo) "
        "VALUES ('ver_pagos_todos', 'Ver separaciones y devoluciones de todos los ejecutivos en Pagos', "
        "(SELECT id FROM modulos WHERE clave = 'pagos')) ON CONFLICT (clave) DO NOTHING"
    ))
    # Hoy solo el ejecutivo_ventas está limitado a lo suyo: todos los demás roles lo conservan
    conn.execute(sa.text(
        "INSERT INTO rol_permiso (id_rol, id_permiso) "
        "SELECT r.id, p.id FROM roles r CROSS JOIN permisos p "
        "WHERE r.clave <> 'ejecutivo_ventas' AND p.clave = 'ver_pagos_todos' ON CONFLICT DO NOTHING"
    ))


def downgrade() -> None:
    op.get_bind().execute(sa.text("DELETE FROM permisos WHERE clave = 'ver_pagos_todos'"))