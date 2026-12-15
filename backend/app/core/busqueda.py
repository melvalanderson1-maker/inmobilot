import re
import unicodedata

from sqlalchemy import String, cast, func


def sin_tilde(texto: str) -> str:
    base = unicodedata.normalize("NFD", texto or "")
    return "".join(c for c in base if unicodedata.category(c) != "Mn").lower().strip()


def coincide(palabra: str, etiqueta: str, minimo: int = 3) -> bool:
    """¿La palabra escrita es el comienzo de la etiqueta? ('separ' -> 'separacion')."""
    p = sin_tilde(palabra)
    return len(p) >= minimo and sin_tilde(etiqueta).startswith(p)


def ramas_estado(palabra: str, columna, enum_cls) -> list:
    """Busca la palabra entre los estados del enum (indexable, sin cast a texto)."""
    p = sin_tilde(palabra)
    if len(p) < 3:
        return []
    ok = [e for e in enum_cls if p in e.value.replace("_", " ")]
    return [columna.in_(ok)] if ok else []


def ramas_numericas(palabra: str, monto=None, fecha=None) -> list:
    """Solo busca en monto/fecha si la palabra parece un monto o una fecha."""
    ramas = []
    if monto is not None and re.fullmatch(r"\d[\d.,]*", palabra):
        ramas.append(cast(monto, String).ilike(f"%{palabra.replace(',', '')}%"))
    if fecha is not None and re.fullmatch(r"\d[\d/\-]*", palabra):
        ramas.append(cast(fecha, String).ilike(f"%{palabra.replace('/', '-')}%"))
    return ramas




def patron(palabra: str) -> str:
    """Patrón sin tildes, en minúsculas y con % y _ escapados."""
    p = sin_tilde(palabra).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{p}%"


def ilike_u(columna, palabra: str):
    """ILIKE sin tildes (usa el índice trigram sobre f_unaccent)."""
    return func.f_unaccent(columna).ilike(patron(palabra))