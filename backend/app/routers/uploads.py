import asyncio
import os

from fastapi import APIRouter, Depends, File, UploadFile

from app.core.archivos_seguros import guardar_seguro, procesar_archivo
from app.core.config import settings
from app.deps import get_current_user
from app.models import models as m

router = APIRouter(prefix="/uploads", tags=["uploads"])

TIPOS_COMPROBANTE = {"jpg", "png", "pdf"}
TIPOS_IMAGEN = {"jpg", "png", "webp"}
TIPOS_DOCUMENTO = {"pdf"}

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR_COMPROBANTES = os.path.join(BASE_DIR, "static", "comprobantes")
DIR_LOTES = os.path.join(BASE_DIR, "static", "lotes")
DIR_MARCA = os.path.join(BASE_DIR, "static", "marca")
DIR_DOCUMENTOS_LOTE = os.path.join(BASE_DIR, "static", "documentos_lote")
os.makedirs(DIR_COMPROBANTES, exist_ok=True)
os.makedirs(DIR_LOTES, exist_ok=True)
os.makedirs(DIR_MARCA, exist_ok=True)
os.makedirs(DIR_DOCUMENTOS_LOTE, exist_ok=True)


async def _guardar_archivo(archivo: UploadFile, tipos_permitidos: set[str], carpeta: str, subcarpeta: str) -> str:
    seguro = await procesar_archivo(archivo, tipos_permitidos)
    # La escritura va en un hilo para no congelar el servidor
    nombre = await asyncio.to_thread(guardar_seguro, carpeta, seguro)
    ruta_relativa = f"/static/{subcarpeta}/{nombre}"
    if settings.PUBLIC_URL_BASE:
        return f"{settings.PUBLIC_URL_BASE}{ruta_relativa}"
    return ruta_relativa


@router.post("/comprobante")
async def subir_comprobante(
    archivo: UploadFile = File(...),
    usuario: m.Usuario = Depends(get_current_user),
):
    url = await _guardar_archivo(archivo, TIPOS_COMPROBANTE, DIR_COMPROBANTES, "comprobantes")
    return {"url": url}


@router.post("/imagen-lote")
async def subir_imagen_lote(
    archivo: UploadFile = File(...),
    usuario: m.Usuario = Depends(get_current_user),
):
    url = await _guardar_archivo(archivo, TIPOS_IMAGEN, DIR_LOTES, "lotes")
    return {"url": url}


@router.post("/documento-lote")
async def subir_documento_lote(
    archivo: UploadFile = File(...),
    usuario: m.Usuario = Depends(get_current_user),
):
    """PDF de partida registral u otro documento legal del lote."""
    url = await _guardar_archivo(archivo, TIPOS_DOCUMENTO, DIR_DOCUMENTOS_LOTE, "documentos_lote")
    return {"url": url}


@router.post("/imagen-marca")
async def subir_imagen_marca(
    archivo: UploadFile = File(...),
    usuario: m.Usuario = Depends(get_current_user),
):
    """Logo, mascota o imagen de hero de esta instancia (una por tenant).
    Requiere sesión de admin del propio tenant — el panel superadmin la
    obtiene logueándose con las credenciales generadas al provisionar."""
    url = await _guardar_archivo(archivo, TIPOS_IMAGEN, DIR_MARCA, "marca")
    return {"url": url}