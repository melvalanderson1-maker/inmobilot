"""permisos nuevos: reglas que antes dependían del rol"""
from alembic import op
import sqlalchemy as sa

revision = "i3c9a6e14f7a"
down_revision = "h2b8f5d03e69"
branch_labels = None
depends_on = None

# (clave de la acción, nombre para mostrar, módulo donde se agrupa)
NUEVOS = [
    ("omitir_reglas_venta", "Crear ventas sin pedir autorización (carga histórica)", "contratos"),
    ("modificar_venta_firmada", "Modificar compradores y titular tras la firma", "contratos"),
    ("editar_separacion_ajena", "Corregir separaciones de otros ejecutivos", "separaciones"),
    ("convertir_vencida", "Convertir separaciones vencidas en compra", "separaciones"),
    ("editar_pago", "Editar pagos pendientes o rechazados", "pagos"),
]

# Roles que hoy ya pueden hacerlo (admin no se guarda: siempre puede todo)
ROLES_POR_ACCION = {
    "omitir_reglas_venta": {"gerencia"},
    "modificar_venta_firmada": {"gerencia"},
    "editar_separacion_ajena": {"gerencia", "supervisor"},
    "convertir_vencida": {"gerencia"},
    "editar_pago": {"gerencia", "supervisor", "cobranza", "contabilidad", "caja"},
}


def upgrade() -> None:
    conn = op.get_bind()
    for clave, nombre, modulo in NUEVOS:
        conn.execute(
            sa.text(
                "INSERT INTO permisos (clave, nombre, id_modulo) "
                "VALUES (:clave, :nombre, (SELECT id FROM modulos WHERE clave = :modulo)) "
                "ON CONFLICT (clave) DO NOTHING"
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
    conn = op.get_bind()
    for clave, _nombre, _modulo in NUEVOS:
        # rol_permiso y usuario_permiso se borran solas (ON DELETE CASCADE)
        conn.execute(sa.text("DELETE FROM permisos WHERE clave = :clave"), {"clave": clave})