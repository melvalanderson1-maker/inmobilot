"""permisos por acción: catálogo, acciones del rol y excepciones por usuario"""
from alembic import op
import sqlalchemy as sa

revision = "h2b8f5d03e69"
down_revision = "g1a7e4c92d58"
branch_labels = None
depends_on = None

# Copia fija de PERMISOS_ACCION (deps.py). "admin" no se guarda: siempre puede todo.
_EJ = {"gerencia", "supervisor", "ejecutivo_ventas"}

# (clave de la acción, nombre para mostrar, módulo donde se agrupa)
CATALOGO = [
    ("ver_separaciones", "Ver separaciones", "separaciones"),
    ("crear_separacion", "Crear separaciones", "separaciones"),
    ("editar_separacion", "Editar separaciones", "separaciones"),
    ("validar_voucher", "Validar o rechazar voucher (Caja)", "separaciones"),
    ("emitir_comprobante", "Editar comprobantes de separación", "separaciones"),
    ("generar_contrato", "Generar contrato de separación", "separaciones"),
    ("solicitar_devolucion", "Solicitar devoluciones", "separaciones"),
    ("aprobar_devolucion", "Aprobar devoluciones", "separaciones"),
    ("convertir_separacion", "Convertir separación en compra", "separaciones"),
    ("liberar_lote", "Liberar lotes", "separaciones"),
    ("ver_clientes", "Ver clientes", "clientes"),
    ("editar_cliente", "Crear y editar clientes", "clientes"),
    ("crear_venta", "Crear y gestionar ventas", "contratos"),
    ("ver_ventas", "Ver ventas", "contratos"),
    ("aprobar_autorizacion", "Aprobar autorizaciones, desistimientos e intercambios", "contratos"),
    ("gestionar_rrpp", "Gestionar escrituras y títulos (RRPP)", "contratos"),
    ("ver_cobranza", "Ver cobranza", "cobranza"),
    ("gestionar_cobranza", "Gestionar cobranza", "cobranza"),
    ("registrar_pago", "Registrar pagos", "pagos"),
    ("validar_pago", "Validar o rechazar pagos (Caja)", "pagos"),
    ("facturar_pago", "Emitir comprobantes y notas de crédito", "pagos"),
    ("ver_pagos", "Ver pagos", "pagos"),
    ("ver_auditoria", "Ver auditoría", "auditoria"),
]

ROLES_POR_ACCION = {
    "ver_separaciones": _EJ | {"caja", "facturacion", "contabilidad"},
    "crear_separacion": _EJ,
    "editar_separacion": _EJ,
    "validar_voucher": {"caja"},
    "emitir_comprobante": {"facturacion"},
    "generar_contrato": {"facturacion", "ejecutivo_ventas"},
    "solicitar_devolucion": _EJ,
    "aprobar_devolucion": {"gerencia"},
    "convertir_separacion": _EJ,
    "liberar_lote": {"gerencia", "supervisor"},
    "ver_clientes": _EJ | {"contabilidad"},
    "editar_cliente": _EJ,
    "crear_venta": _EJ,
    "ver_ventas": _EJ | {"contabilidad", "legal", "cobranza"},
    "aprobar_autorizacion": {"gerencia"},
    "gestionar_rrpp": {"gerencia", "legal"},
    "ver_cobranza": {"gerencia", "supervisor", "contabilidad", "cobranza"},
    "gestionar_cobranza": {"gerencia", "cobranza"},
    "registrar_pago": {"gerencia", "supervisor", "cobranza", "contabilidad"},
    "validar_pago": {"caja"},
    "facturar_pago": {"facturacion"},
    "ver_pagos": {"gerencia", "supervisor", "contabilidad", "cobranza", "caja", "facturacion"},
    "ver_auditoria": {"gerencia"},
}


def upgrade() -> None:
    op.create_table(
        "permisos",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("clave", sa.String(60), nullable=False),
        sa.Column("nombre", sa.String(120), nullable=False),
        sa.Column("id_modulo", sa.Integer(), sa.ForeignKey("modulos.id", ondelete="SET NULL"), nullable=True),
        sa.UniqueConstraint("clave", name="uq_permisos_clave"),
    )
    op.create_table(
        "rol_permiso",
        sa.Column("id_rol", sa.Integer(), sa.ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("id_permiso", sa.Integer(), sa.ForeignKey("permisos.id", ondelete="CASCADE"), primary_key=True),
    )
    op.create_table(
        "usuario_permiso",
        sa.Column("id_usuario", sa.Integer(), sa.ForeignKey("usuarios.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("id_permiso", sa.Integer(), sa.ForeignKey("permisos.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("concedido", sa.Boolean(), nullable=False),
    )

    conn = op.get_bind()
    for clave, nombre, modulo in CATALOGO:
        conn.execute(
            sa.text(
                "INSERT INTO permisos (clave, nombre, id_modulo) "
                "VALUES (:clave, :nombre, (SELECT id FROM modulos WHERE clave = :modulo))"
            ),
            {"clave": clave, "nombre": nombre, "modulo": modulo},
        )
    for accion, roles in ROLES_POR_ACCION.items():
        for rol in sorted(roles):
            conn.execute(
                sa.text(
                    "INSERT INTO rol_permiso (id_rol, id_permiso) "
                    "SELECT r.id, p.id FROM roles r CROSS JOIN permisos p "
                    "WHERE r.clave = :rol AND p.clave = :accion "
                    "ON CONFLICT DO NOTHING"
                ),
                {"rol": rol, "accion": accion},
            )


def downgrade() -> None:
    op.drop_table("usuario_permiso")
    op.drop_table("rol_permiso")
    op.drop_table("permisos")