"""búsqueda rápida con pg_trgm"""
from alembic import op

revision = "e5b3d7c1a904"
down_revision = "d9f2b6a38e14"
branch_labels = None
depends_on = None

INDICES = [
    ("idx_trgm_lotes_codigo", "lotes", "codigo"),
    ("idx_trgm_clientes_nombres", "clientes", "nombres"),
    ("idx_trgm_clientes_apellidos", "clientes", "apellidos"),
    ("idx_trgm_clientes_documento", "clientes", "numero_documento"),
    ("idx_trgm_clientes_razon", "clientes", "razon_social"),
    ("idx_trgm_clientes_ruc", "clientes", "ruc"),
    ("idx_trgm_usuarios_nombre", "usuarios", "nombre"),
    ("idx_trgm_contratos_numero", "contratos", "numero_contrato"),
    ("idx_trgm_pagos_operacion", "pagos", "numero_operacion"),
]


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    with op.get_context().autocommit_block():
        for nombre, tabla, columna in INDICES:
            op.execute(
                f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {nombre} "
                f"ON {tabla} USING gin ({columna} gin_trgm_ops)"
            )


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for nombre, _, _ in INDICES:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {nombre}")