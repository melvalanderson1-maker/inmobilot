"""índices auditoría y cobranza"""
from alembic import op

revision = "d9f2b6a38e14"
down_revision = "c4e8a1f7d932"
branch_labels = None
depends_on = None

INDICES = [
    ("idx_auditoria_emp_created", "auditoria", "(id_empresa, created_at DESC, id DESC)"),
    ("idx_auditoria_emp_usuario", "auditoria", "(id_empresa, id_usuario, created_at DESC)"),
    ("idx_auditoria_emp_entidad", "auditoria", "(id_empresa, entidad, created_at DESC)"),
    ("idx_pagos_contrato_estado_tipo", "pagos", "(id_contrato, estado, tipo)"),
    ("idx_cronograma_contrato_pago", "cronograma_pagos", "(id_contrato, requiere_pago, estado, fecha_pago_programada)"),
]


def upgrade() -> None:
    # CONCURRENTLY: no bloquea las tablas mientras se crea (seguro en producción)
    with op.get_context().autocommit_block():
        for nombre, tabla, columnas in INDICES:
            op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {nombre} ON {tabla} {columnas}")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for nombre, _, _ in INDICES:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {nombre}")