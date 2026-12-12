"""cliente: usuario que lo registró"""
from alembic import op
import sqlalchemy as sa

revision = "b7d41c9e2a05"
down_revision = "d6a1b3c8e024"  # <- reemplaza por el resultado de `alembic heads`
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("clientes", sa.Column("id_usuario_registro", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "fk_clientes_usuario_registro", "clientes", "usuarios",
        ["id_usuario_registro"], ["id"], ondelete="SET NULL",
    )
    op.create_index("idx_clientes_usuario_registro", "clientes", ["id_empresa", "id_usuario_registro"])

    # Clientes antiguos: se asigna el ejecutivo de su primera separación (aproximado)
    op.execute("""
        UPDATE clientes c
        SET id_usuario_registro = s.id_ejecutivo
        FROM (
            SELECT DISTINCT ON (id_cliente) id_cliente, id_ejecutivo
            FROM separaciones
            ORDER BY id_cliente, created_at ASC
        ) s
        WHERE s.id_cliente = c.id AND c.id_usuario_registro IS NULL
    """)


def downgrade() -> None:
    op.drop_index("idx_clientes_usuario_registro", table_name="clientes")
    op.drop_constraint("fk_clientes_usuario_registro", "clientes", type_="foreignkey")
    op.drop_column("clientes", "id_usuario_registro")