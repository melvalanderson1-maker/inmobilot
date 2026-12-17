"""devoluciones de pagos por desistimiento de venta"""
from alembic import op
import sqlalchemy as sa

revision = "l6f2d9b47c0d"
down_revision = "k5e1c8a36b9c"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("ventas", sa.Column("anulacion_url", sa.String(300), nullable=True))
    op.create_table(
        "devoluciones_venta",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("id_venta", sa.Integer, sa.ForeignKey("ventas.id", ondelete="CASCADE"), nullable=False),
        sa.Column("id_pago", sa.BigInteger, sa.ForeignKey("pagos.id", ondelete="CASCADE"), nullable=False),
        sa.Column("monto", sa.Numeric(12, 2), nullable=False),
        sa.Column("motivo", sa.String(500), nullable=False),
        sa.Column("estado", sa.String(30), nullable=False, server_default="pendiente_caja"),
        sa.Column("estado_pago_previo", sa.String(30), nullable=False),
        sa.Column("requiere_nota", sa.Boolean, nullable=False, server_default="true"),
        sa.Column("solicitado_por", sa.Integer, sa.ForeignKey("usuarios.id")),
        sa.Column("metodo_pago", sa.String(40)),
        sa.Column("numero_operacion", sa.String(60)),
        sa.Column("voucher_url", sa.String(300)),
        sa.Column("ejecutado_por", sa.Integer, sa.ForeignKey("usuarios.id")),
        sa.Column("fecha_ejecucion", sa.DateTime),
        sa.Column("nota_credito_numero", sa.String(50)),
        sa.Column("nota_credito_url", sa.String(300)),
        sa.Column("nota_credito_por", sa.Integer, sa.ForeignKey("usuarios.id")),
        sa.Column("fecha_nota_credito", sa.DateTime),
        sa.Column("created_at", sa.DateTime, server_default=sa.func.now()),
    )
    op.create_index("idx_dev_venta_venta", "devoluciones_venta", ["id_venta"])
    op.create_index(
        "uq_dev_venta_pago_activa", "devoluciones_venta", ["id_pago"], unique=True,
        postgresql_where=sa.text("estado <> 'cancelada'"),
    )


def downgrade() -> None:
    op.drop_table("devoluciones_venta")
    op.drop_column("ventas", "anulacion_url")