import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from app.core.config import settings
from app.core.database import get_db
from app.models import models as m
from app.core.archivos_acceso import autorizado, es_publica
from app.sockets import socket_app


from app.routers import auth, public, proyectos, lotes, leads, contratos, notificaciones, usuarios, uploads, config_publico, setup, clientes, separaciones, proformas, ventas, empresa_config, cobranza, pagos, auditoria, reportes
from app.routers import push, permisos

DOCS_HABILITADOS = settings.ENV != "production"

app = FastAPI(
    title=settings.APP_NAME,
    docs_url="/docs" if DOCS_HABILITADOS else None,
    redoc_url="/redoc" if DOCS_HABILITADOS else None,
    openapi_url="/openapi.json" if DOCS_HABILITADOS else None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def es_partida_publica(path: str) -> bool:
    """True solo si el archivo es la partida de un lote visible en el catálogo."""
    gen = get_db()
    db = next(gen)
    try:
        fila = (
            db.query(m.Lote.id)
            .join(m.Proyecto, m.Proyecto.id == m.Lote.id_proyecto)
            .join(m.Empresa, m.Empresa.id == m.Proyecto.id_empresa)
            .filter(
                m.Lote.sunarp_url.endswith(path, autoescape=True),
                m.Lote.activo.is_(True),
                m.Lote.estado != m.EstadoLoteEnum.bloqueado,
                m.Proyecto.activo.is_(True),
                m.Empresa.activo.is_(True),
            )
            .first()
        )
        return fila is not None
    finally:
        gen.close()


class CabecerasArchivosMiddleware:
    """/static: exige sesión salvo las carpetas públicas, y evita que el archivo ejecute algo en tu dominio."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/static/"):
            await self.app(scope, receive, send)
            return

        privado = not es_publica(scope["path"])
        if privado and scope.get("method") in ("GET", "HEAD"):
            if await run_in_threadpool(es_partida_publica, scope["path"]):
                privado = False
        if privado and scope.get("method") != "OPTIONS" and not await autorizado(scope):
            cuerpo = b'{"detail":"Inicia sesion para ver este archivo"}'
            await send({
                "type": "http.response.start",
                "status": 401,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(cuerpo)).encode()),
                    (b"cache-control", b"no-store"),
                    (b"x-content-type-options", b"nosniff"),
                ],
            })
            await send({"type": "http.response.body", "body": cuerpo})
            return

        es_pdf = scope["path"].lower().endswith(".pdf")

        async def send_con_cabeceras(message):
            if message["type"] == "http.response.start":
                cabeceras = list(message.get("headers", []))
                cabeceras.append((b"x-content-type-options", b"nosniff"))
                if privado:
                    # privado + revalidar: cada apertura vuelve a comprobar la sesión (ETag evita re-descargar)
                    cabeceras.append((b"cache-control", b"private, no-cache"))
                if not es_pdf:  # el visor de PDF de Chrome no funciona con sandbox
                    cabeceras.append(
                        (b"content-security-policy", b"default-src 'none'; style-src 'unsafe-inline'; sandbox")
                    )
                message["headers"] = cabeceras
            await send(message)

        await self.app(scope, receive, send_con_cabeceras)


app.add_middleware(CabecerasArchivosMiddleware)

app.include_router(auth.router)
app.include_router(public.router)
app.include_router(proyectos.router)
app.include_router(lotes.router)
app.include_router(leads.router)
app.include_router(contratos.router)
app.include_router(notificaciones.router)
app.include_router(usuarios.router)
app.include_router(uploads.router)
app.include_router(config_publico.router)
app.include_router(setup.router)
app.include_router(clientes.router)
app.include_router(separaciones.router)
app.include_router(proformas.router)
app.include_router(ventas.router)
app.include_router(cobranza.router)
app.include_router(pagos.router)
app.include_router(empresa_config.router)
app.include_router(auditoria.router)
app.include_router(reportes.router)

app.include_router(push.router)
app.include_router(permisos.router)

STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")

# Crear carpetas necesarias
os.makedirs(os.path.join(STATIC_DIR, "comprobantes"), exist_ok=True)
os.makedirs(os.path.join(STATIC_DIR, "lotes"), exist_ok=True)
os.makedirs(os.path.join(STATIC_DIR, "plantillas"), exist_ok=True)
os.makedirs(os.path.join(STATIC_DIR, "documentos_venta"), exist_ok=True)

# Archivos estáticos
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/health")
def health():
    return {"status": "ok", "app": settings.APP_NAME}


# Nexus (Socket.io) montado dentro de la misma app ASGI, en /socket.io
app.mount("/", socket_app)
