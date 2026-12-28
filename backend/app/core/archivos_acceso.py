"""Control de acceso a /static: todo es privado salvo las carpetas públicas (branding y catálogo)."""
import asyncio
from http.cookies import SimpleCookie

from app.core.config import settings
from app.core.database import SessionLocal
from app.core.security import create_access_token, decode_access_token
from app.models import models as m

COOKIE_ARCHIVOS = "inmobilot_archivos"

# Carpetas dentro de /static que se ven sin iniciar sesión (logo, hero, catálogo público de lotes)
CARPETAS_PUBLICAS = {"lotes", "documentos_lote", "marca", "branding", "hero", "logos", "mascota", "mapas"}


def es_publica(ruta: str) -> bool:  
    partes = ruta.split("/")  # ['', 'static', 'carpeta', 'archivo']
    if ".." in partes or len(partes) < 4:
        return False
    return partes[2] in CARPETAS_PUBLICAS


def extraer_token(scope) -> tuple[str | None, bool]:
    """Devuelve (token, viene_de_cookie). Acepta Authorization: Bearer o la cookie de archivos."""
    cabeceras = dict(scope.get("headers") or [])
    auth = cabeceras.get(b"authorization", b"").decode("latin-1")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip(), False
    crudo = cabeceras.get(b"cookie", b"").decode("latin-1")
    if crudo:
        try:
            c = SimpleCookie()
            c.load(crudo)
            if COOKIE_ARCHIVOS in c:
                return c[COOKIE_ARCHIVOS].value, True
        except Exception:
            return None, False
    return None, False


def usuario_valido(token: str, es_cookie: bool) -> bool:
    payload = decode_access_token(token)
    if not payload or not payload.get("sub"):
        return False
    if es_cookie and payload.get("scope") != "archivos":
        return False
    if not es_cookie and payload.get("scope") == "archivos":
        return False
    try:
        id_usuario = int(payload["sub"])
    except (TypeError, ValueError):
        return False
    db = SessionLocal()
    try:
        fila = db.query(m.Usuario.activo).filter(m.Usuario.id == id_usuario).first()
        return bool(fila and fila.activo)
    finally:
        db.close()


async def autorizado(scope) -> bool:
    token, es_cookie = extraer_token(scope)
    if not token:
        return False
    return await asyncio.to_thread(usuario_valido, token, es_cookie)


def poner_cookie_archivos(response, id_usuario: int) -> None:
    minutos = settings.ACCESS_TOKEN_EXPIRE_MINUTES
    token = create_access_token({"sub": str(id_usuario), "scope": "archivos"}, minutos)
    samesite = settings.COOKIE_SAMESITE.lower()
    response.set_cookie(
        COOKIE_ARCHIVOS,
        token,
        max_age=minutos * 60,
        path="/static",
        httponly=True,
        secure=(settings.ENV == "production") or samesite == "none",
        samesite=samesite,
    )


def quitar_cookie_archivos(response) -> None:
    samesite = settings.COOKIE_SAMESITE.lower()
    response.set_cookie(
        COOKIE_ARCHIVOS,
        "",
        max_age=0,
        path="/static",
        httponly=True,
        secure=(settings.ENV == "production") or samesite == "none",
        samesite=samesite,
    )