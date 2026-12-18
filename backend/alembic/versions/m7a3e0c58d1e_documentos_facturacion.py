"""varios documentos de facturación por pago, separación y devolución"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "m7a3e0c58d1e"
down_revision = "l6f2d9b47c0d"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for tabla in ("pagos", "devoluciones", "devoluciones_venta"):
        op.add_column(tabla, sa.Column("documentos_fact", JSONB, nullable=True))
    op.alter_column("pagos", "factura_numero", type_=sa.String(200), existing_type=sa.String(50))
    op.alter_column("devoluciones", "nota_credito_numero", type_=sa.String(200), existing_type=sa.String(50))
    op.alter_column("devoluciones_venta", "nota_credito_numero", type_=sa.String(200), existing_type=sa.String(50))


def downgrade() -> None:
    op.alter_column("devoluciones_venta", "nota_credito_numero", type_=sa.String(50), existing_type=sa.String(200))
    op.alter_column("devoluciones", "nota_credito_numero", type_=sa.String(50), existing_type=sa.String(200))
    op.alter_column("pagos", "factura_numero", type_=sa.String(50), existing_type=sa.String(200))
    for tabla in ("devoluciones_venta", "devoluciones", "pagos"):
        op.drop_column(tabla, "documentos_fact")