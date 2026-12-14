from sqlalchemy import Integer, case, cast, func


def orden_lote(codigo):
    """Orden natural: A1..A20, A°1..A°20, B1.., B°1..  (letra, ¿lleva °?, número)."""
    prefijo = func.trim(func.upper(func.substring(codigo, "^[^0-9°º]+")))
    con_grado = case((codigo.like("%°%"), 1), (codigo.like("%º%"), 1), else_=0)
    numero = func.coalesce(cast(func.substring(codigo, "([0-9]+)$"), Integer), 0)
    return [prefijo, con_grado, numero]