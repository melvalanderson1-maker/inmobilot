import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.core.config import settings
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


class CabecerasArchivosMiddleware:
    """Todo lo servido desde /static no puede ser reinterpretado ni ejecutar nada en tu dominio."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/static/"):
            await self.app(scope, receive, send)
            return
        es_pdf = scope["path"].lower().endswith(".pdf")

        async def send_con_cabeceras(message):
            if message["type"] == "http.response.start":
                cabeceras = list(message.get("headers", []))
                cabeceras.append((b"x-content-type-options", b"nosniff"))
                if scope["path"].startswith(("/static/comprobantes/", "/static/documentos_lote/")):
                    cabeceras.append((b"cache-control", b"private, max-age=31536000, immutable"))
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
