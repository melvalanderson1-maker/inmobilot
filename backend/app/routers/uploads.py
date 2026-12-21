import asyncio
import os
import subprocess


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


def _optimizar_pdf(ruta: str) -> None:
    """Recomprime las imágenes (Ghostscript) y linealiza (qpdf). Si falla, queda el original."""
    import logging
    log = logging.getLogger("uploads")
    tmp_gs = ruta + ".gs.tmp"
    tmp_lin = ruta + ".lin.tmp"
    try:
        original = os.path.getsize(ruta)
        if original < 300 * 1024:
            return
        try:
            subprocess.run(
                [
                    "gs", "-sDEVICE=pdfwrite", "-dCompatibilityLevel=1.5",
                    "-dPDFSETTINGS=/ebook", "-dNOPAUSE", "-dBATCH", "-dQUIET",
                    "-dPassThroughJPEGImages=false", "-dPassThroughJPXImages=false",
                    "-dColorImageDownsampleThreshold=1.0",
                    "-dGrayImageDownsampleThreshold=1.0",
                    f"-sOutputFile={tmp_gs}", ruta,
                ],
                check=True, timeout=90, capture_output=True,
            )
            if 0 < os.path.getsize(tmp_gs) < original:
                os.replace(tmp_gs, ruta)
        except Exception:
            log.exception("Ghostscript falló")

        try:
            r = subprocess.run(["qpdf", "--linearize", ruta, tmp_lin], timeout=60, capture_output=True)
            if r.returncode in (0, 3) and os.path.exists(tmp_lin):
                os.replace(tmp_lin, ruta)
        except Exception:
            log.exception("qpdf falló")

        log.warning("PDF optimizado: %d -> %d bytes", original, os.path.getsize(ruta))
    finally:
        for tmp in (tmp_gs, tmp_lin):
            if os.path.exists(tmp):
                os.remove(tmp)


async def _guardar_archivo(archivo: UploadFile, tipos_permitidos: set[str], carpeta: str, subcarpeta: str) -> str:
    seguro = await procesar_archivo(archivo, tipos_permitidos)
    # La escritura va en un hilo para no congelar el servidor
    nombre = await asyncio.to_thread(guardar_seguro, carpeta, seguro)
    if nombre.lower().endswith(".pdf"):
        await asyncio.to_thread(_optimizar_pdf, os.path.join(carpeta, nombre))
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