from typing import Optional

from fastapi import HTTPException

MAX_DOCS = 10
ETIQUETAS = {"boleta": "boleta", "factura": "factura", "recibo": "recibo", "nota_credito": "nota de crédito"}


def normalizar(payload, tipos_validos: tuple, tipo_fijo: Optional[str] = None) -> list:
    """Devuelve la lista [{tipo, numero, archivo_url}] validada.
    Acepta `documentos` (varios) o los campos sueltos tipo/numero/archivo_url (formato antiguo)."""
    docs = getattr(payload, "documentos", None)
    if docs:
        crudos = [d.model_dump() for d in docs]
    else:
        crudos = [{
            "tipo": getattr(payload, "tipo", None),
            "numero": getattr(payload, "numero", None),
            "archivo_url": getattr(payload, "archivo_url", None),
        }]
    if len(crudos) > MAX_DOCS:
        raise HTTPException(status_code=422, detail=f"Máximo {MAX_DOCS} documentos por vez")

    salida, vistos = [], set()
    for d in crudos:
        tipo = (tipo_fijo or d.get("tipo") or "").strip().lower()
        numero = (d.get("numero") or "").strip()
        url = d.get("archivo_url")
        if tipo not in tipos_validos:
            nombres = ", ".join(ETIQUETAS.get(t, t) for t in tipos_validos)
            raise HTTPException(status_code=422, detail=f"El tipo debe ser: {nombres}")
        if not numero:
            raise HTTPException(status_code=422, detail="El número de cada documento es obligatorio")
        if not url:
            raise HTTPException(status_code=422, detail="Sube el archivo de cada documento")
        clave = (tipo, numero.upper())
        if clave in vistos:
            raise HTTPException(status_code=422, detail=f"El documento {numero} está repetido")
        vistos.add(clave)
        salida.append({"tipo": tipo, "numero": numero[:50], "archivo_url": url})
    return salida


def resumen_numero(docs: list) -> str:
    """'EB01-49 / EB01-50': lo que se guarda en el campo de número de siempre."""
    return " / ".join(d["numero"] for d in docs)[:200]


def lista(docs_json, tipo, numero, url) -> list:
    """Documentos para mostrar. Si el registro es antiguo (sin lista), arma uno con los campos de siempre."""
    if docs_json:
        return list(docs_json)
    if numero:
        return [{"tipo": tipo or "", "numero": numero, "archivo_url": url}]
    return []