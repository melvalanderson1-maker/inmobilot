"""búsqueda sin tildes: unaccent + trigram sobre f_unaccent()"""
from alembic import op

revision = "g1a7e4c92d58"
down_revision = "f3c9a2d84b17"
branch_labels = None
depends_on = None

# Columnas con texto de personas: se buscan sin tildes
UNACCENT = [
    ("idx_ua_clientes_nombres", "clientes", "nombres"),
    ("idx_ua_clientes_apellidos", "clientes", "apellidos"),
    ("idx_ua_clientes_razon", "clientes", "razon_social"),
    ("idx_ua_clientes_representante", "clientes", "representante_legal"),
    ("idx_ua_usuarios_nombre", "usuarios", "nombre"),
    ("idx_ua_separaciones_motivo", "separaciones", "motivo_rechazo"),
]

# Columnas tipo código: ILIKE normal, solo faltaba el índice
RAW = [
    ("idx_trgm_pagos_factura", "pagos", "factura_numero"),
    ("idx_trgm_separaciones_voucher", "separaciones", "voucher_numero"),
    ("idx_trgm_devoluciones_operacion", "devoluciones", "numero_operacion"),
]

# Índices anteriores que ya no se usan (la búsqueda pasa a f_unaccent)
VIEJOS = [
    ("idx_trgm_clientes_nombres", "clientes", "nombres"),
    ("idx_trgm_clientes_apellidos", "clientes", "apellidos"),
    ("idx_trgm_clientes_razon", "clientes", "razon_social"),
    ("idx_trgm_clientes_representante", "clientes", "representante_legal"),
    ("idx_trgm_usuarios_nombre", "usuarios", "nombre"),
]

FUNCION = """
CREATE OR REPLACE FUNCTION f_unaccent(text) RETURNS text AS $$
    SELECT public.unaccent('public.unaccent', $1)
$$ LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
"""


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.execute("CREATE EXTENSION IF NOT EXISTS unaccent")
    op.execute(FUNCION)
    with op.get_context().autocommit_block():
        for nombre, tabla, col in UNACCENT:
            op.execute(
                f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {nombre} "
                f"ON {tabla} USING gin (f_unaccent({col}) gin_trgm_ops)"
            )
        for nombre, tabla, col in RAW:
            op.execute(
                f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {nombre} "
                f"ON {tabla} USING gin ({col} gin_trgm_ops)"
            )
        for nombre, _, _ in VIEJOS:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {nombre}")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for nombre, _, _ in UNACCENT + RAW:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {nombre}")
        for nombre, tabla, col in VIEJOS:
            op.execute(
                f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {nombre} "
                f"ON {tabla} USING gin ({col} gin_trgm_ops)"
            )
    op.execute("DROP FUNCTION IF EXISTS f_unaccent(text)")