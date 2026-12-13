"""índices para listados paginados"""
from alembic import op

revision = "c4e8a1f7d932"
down_revision = "b7d41c9e2a05"  # <- reemplaza por el resultado de `alembic heads`
branch_labels = None
depends_on = None

INDICES = [
    ("idx_clientes_empresa_created", "clientes", "(id_empresa, created_at DESC)"),
    ("idx_contratos_proy_fecha", "contratos", "(id_empresa, id_proyecto, fecha_contrato DESC)"),
    ("idx_cronograma_contrato_estado", "cronograma_pagos", "(id_contrato, estado)"),
    ("idx_pagos_contrato_estado", "pagos", "(id_contrato, estado)"),
    ("idx_separaciones_proy_created", "separaciones", "(id_empresa, id_proyecto, created_at DESC)"),
    ("idx_ventas_contrato", "ventas", "(id_contrato)"),
    ("idx_contrato_clientes_cliente", "contrato_clientes", "(id_cliente)"),
    ("idx_venta_clientes_cliente", "venta_clientes", "(id_cliente)"),
    ("idx_devoluciones_separacion", "devoluciones", "(id_separacion, estado)"),
]


def upgrade() -> None:
    for nombre, tabla, columnas in INDICES:
        op.execute(f"CREATE INDEX IF NOT EXISTS {nombre} ON {tabla} {columnas}")


def downgrade() -> None:
    for nombre, _, _ in INDICES:
        op.execute(f"DROP INDEX IF EXISTS {nombre}")