"""índices de clientes: búsqueda por teléfono/representante y filtros por dueño"""
from alembic import op

revision = "f3c9a2d84b17"
down_revision = "e5b3d7c1a904"
branch_labels = None
depends_on = None

TRIGRAM = [
    ("idx_trgm_clientes_telefono", "clientes", "telefono"),
    ("idx_trgm_clientes_representante", "clientes", "representante_legal"),
]
BTREE = [
    ("idx_clientes_emp_usuario_created", "clientes", "(id_empresa, id_usuario_registro, created_at DESC)"),
    ("idx_separaciones_cliente_ejecutivo", "separaciones", "(id_cliente, id_ejecutivo)"),
]


def upgrade() -> None:
    with op.get_context().autocommit_block():
        for nombre, tabla, columna in TRIGRAM:
            op.execute(
                f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {nombre} "
                f"ON {tabla} USING gin ({columna} gin_trgm_ops)"
            )
        for nombre, tabla, columnas in BTREE:
            op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {nombre} ON {tabla} {columnas}")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for nombre, _, _ in TRIGRAM + BTREE:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {nombre}")