import asyncio
import hashlib
import io
import logging
import os
import re
import socket
import struct
import subprocess
import tempfile
import uuid
from dataclasses import dataclass

from fastapi import HTTPException, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError
from pypdf import PdfReader, PdfWriter
from starlette.concurrency import run_in_threadpool

log = logging.getLogger("archivos_seguros")

MAX_BYTES = 8 * 1024 * 1024
MAX_PIXELES = 25_000_000
MAX_PAGINAS_PDF = 40
Image.MAX_IMAGE_PIXELS = MAX_PIXELES

MIME = {"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp", "pdf": "application/pdf"}
FORMATO_PIL = {"jpg": "JPEG", "png": "PNG", "webp": "WEBP"}

# Solo se procesan 3 archivos a la vez: protege la RAM del servidor
_SEMAFORO = asyncio.Semaphore(3)

# Nombres de PDF que ejecutan algo o esconden contenido (solo tokens largos: sin falsos positivos)
PDF_PELIGROSOS = re.compile(
    rb"/(JavaScript|Launch|EmbeddedFiles?|RichMedia|"
    rb"SubmitForm|ImportData|GoToR|GoToE|Movie|Sound|Encrypt)(?![A-Za-z0-9])"
)


@dataclass
class ArchivoSeguro:
    contenido: bytes
    extension: str
    mime: str
    nombre: str      # UUID + extensión: lo decide el servidor, nunca el usuario
    sha256: str


def _rechazo(codigo: int, detalle: str) -> HTTPException:
    return HTTPException(status_code=codigo, detail=detalle)


async def _leer_limitado(archivo: UploadFile) -> bytes:
    partes: list[bytes] = []
    total = 0
    while True:
        trozo = await archivo.read(1024 * 1024)
        if not trozo:
            break
        total += len(trozo)
        if total > MAX_BYTES:
            raise _rechazo(413, "El archivo no debe superar los 8MB")
        partes.append(trozo)
    if total == 0:
        raise _rechazo(422, "El archivo está vacío")
    return b"".join(partes)


def _detectar_tipo(data: bytes) -> str:
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if data.startswith(b"%PDF-"):
        return "pdf"
    raise _rechazo(422, "Formato no permitido (solo JPG, PNG, WEBP o PDF)")


def _sanear_imagen(data: bytes, tipo: str) -> bytes:
    """Decodifica y genera una imagen NUEVA: no sobrevive nada de lo escondido en el original."""
    try:
        with Image.open(io.BytesIO(data)) as img:
            if img.format != FORMATO_PIL[tipo]:
                raise _rechazo(422, "El contenido no coincide con el formato del archivo")
            ancho, alto = img.size
            if ancho * alto > MAX_PIXELES:
                raise _rechazo(422, "La imagen es demasiado grande")
            img.load()
            img = ImageOps.exif_transpose(img)
            salida = io.BytesIO()
            if tipo == "jpg":
                img.convert("RGB").save(salida, "JPEG", quality=88, optimize=True)
            elif tipo == "png":
                modo = "RGBA" if img.mode in ("RGBA", "LA", "P") else "RGB"
                img.convert(modo).save(salida, "PNG", optimize=True)
            else:
                modo = "RGBA" if img.mode in ("RGBA", "LA", "P") else "RGB"
                img.convert(modo).save(salida, "WEBP", quality=88)
            return salida.getvalue()
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise _rechazo(422, "La imagen está dañada o no es válida")


def _escaneo_crudo(data: bytes) -> None:
    # Decodifica /J#61vaScript -> /JavaScript antes de buscar
    plano = re.sub(rb"#([0-9A-Fa-f]{2})", lambda mt: bytes([int(mt.group(1), 16)]), data)
    hallado = PDF_PELIGROSOS.search(plano)
    if hallado:
        log.warning("PDF rechazado por token: %s", hallado.group())
        raise _rechazo(422, "El PDF contiene elementos activos no permitidos. Expórtalo de nuevo como PDF simple")


def _sanear_pdf(data: bytes) -> bytes:
    """Rechaza PDFs con código activo y reconstruye uno limpio (sin anotaciones ni acciones)."""
    _escaneo_crudo(data)
    try:
        lector = PdfReader(io.BytesIO(data), strict=False)
        if lector.is_encrypted:
            raise _rechazo(422, "No se permiten PDFs protegidos con contraseña")
        if len(lector.pages) == 0 or len(lector.pages) > MAX_PAGINAS_PDF:
            raise _rechazo(422, f"El PDF debe tener entre 1 y {MAX_PAGINAS_PDF} páginas")

        raiz = lector.trailer["/Root"]
        if "/AA" in raiz:
            raise _rechazo(422, "El PDF contiene acciones automáticas no permitidas")
        if "/OpenAction" in raiz:
            accion = raiz["/OpenAction"].get_object()
            es_vista = isinstance(accion, list) or (isinstance(accion, dict) and accion.get("/S") == "/GoTo")
            if not es_vista:
                raise _rechazo(422, "El PDF contiene acciones automáticas no permitidas")
        nombres = raiz.get("/Names")
        if nombres is not None:
            nombres = nombres.get_object()
            if "/JavaScript" in nombres or "/EmbeddedFiles" in nombres:
                raise _rechazo(422, "El PDF contiene scripts o archivos incrustados")
        form = raiz.get("/AcroForm")
        if form is not None and "/XFA" in form.get_object():
            raise _rechazo(422, "El PDF contiene formularios XFA no permitidos")

        escritor = PdfWriter()
        for pagina in lector.pages:
            escritor.add_page(pagina)
        for pagina in escritor.pages:
            for clave in ("/Annots", "/AA"):
                if clave in pagina:
                    del pagina[clave]
        salida = io.BytesIO()
        escritor.write(salida)
        limpio = salida.getvalue()
    except HTTPException:
        raise
    except Exception:
        raise _rechazo(422, "El PDF está dañado o no es válido")

    limpio = _comprimir_pdf(limpio)
    _escaneo_crudo(limpio)
    return limpio


def _comprimir_pdf(data: bytes) -> bytes:
    """Comprime con Ghostscript. Si falla o no reduce el peso, devuelve el original."""
    try:
        with tempfile.TemporaryDirectory() as tmp:
            entrada = os.path.join(tmp, "in.pdf")
            salida = os.path.join(tmp, "out.pdf")
            with open(entrada, "wb") as f:
                f.write(data)
            subprocess.run(
                ["gs", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-dQUIET", "-sDEVICE=pdfwrite",
                 "-dPDFSETTINGS=/ebook", f"-sOutputFile={salida}", entrada],
                check=True, timeout=60, capture_output=True,
            )
            with open(salida, "rb") as f:
                comprimido = f.read()
        log.info("PDF comprimido: %d -> %d bytes", len(data), len(comprimido))
        return comprimido if 0 < len(comprimido) < len(data) else data
    except (OSError, subprocess.SubprocessError):
        log.exception("Ghostscript falló; se guarda sin comprimir")
        return data


def _escanear_clamav(data: bytes) -> None:
    host = os.getenv("CLAMAV_HOST", "").strip()
    puerto = int(os.getenv("CLAMAV_PORT", "3310"))
    if not host:
        if os.getenv("CLAMAV_OBLIGATORIO", "1") == "1":
            log.error("CLAMAV_HOST no configurado y CLAMAV_OBLIGATORIO=1: se rechaza la subida")
            raise _rechazo(503, "El análisis antivirus no está disponible. Intenta más tarde")
        return
    try:
        with socket.create_connection((host, puerto), timeout=15) as s:
            s.settimeout(60)
            s.sendall(b"zINSTREAM\0")
            for i in range(0, len(data), 65536):
                trozo = data[i:i + 65536]
                s.sendall(struct.pack("!I", len(trozo)) + trozo)
            s.sendall(struct.pack("!I", 0))
            resp = b""
            while not resp.endswith(b"\0"):
                bloque = s.recv(4096)
                if not bloque:
                    break
                resp += bloque
    except OSError:
        log.exception("ClamAV no respondió")
        raise _rechazo(503, "El análisis antivirus no está disponible. Intenta más tarde")

    texto = resp.rstrip(b"\0").decode(errors="replace")
    if texto.endswith("OK"):
        return
    if "FOUND" in texto:
        log.warning("MALWARE detectado: %s", texto)
        raise _rechazo(422, "El archivo fue rechazado por el antivirus")
    log.error("Respuesta inesperada de ClamAV: %s", texto)
    raise _rechazo(503, "El análisis antivirus falló. Intenta más tarde")


def _procesar(data: bytes, permitidos: set[str]) -> ArchivoSeguro:
    tipo = _detectar_tipo(data)
    if tipo not in permitidos:
        raise _rechazo(422, "Este tipo de archivo no está permitido en este campo")
    _escanear_clamav(data)
    limpio = _sanear_pdf(data) if tipo == "pdf" else _sanear_imagen(data, tipo)
    return ArchivoSeguro(
        contenido=limpio,
        extension=tipo,
        mime=MIME[tipo],
        nombre=f"{uuid.uuid4().hex}.{tipo}",
        sha256=hashlib.sha256(limpio).hexdigest(),
    )


async def procesar_archivo(archivo: UploadFile, permitidos: set[str]) -> ArchivoSeguro:
    """Punto de entrada: lee con tope, valida, escanea y devuelve el archivo ya limpio."""
    data = await _leer_limitado(archivo)
    async with _SEMAFORO:
        return await run_in_threadpool(_procesar, data, permitidos)


def guardar_seguro(directorio: str, seguro: ArchivoSeguro) -> str:
    """Guarda sin sobrescribir y con permisos 640. Devuelve solo el nombre del archivo."""
    os.makedirs(directorio, exist_ok=True)
    ruta = os.path.join(directorio, seguro.nombre)
    fd = os.open(ruta, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o640)
    with os.fdopen(fd, "wb") as f:
        f.write(seguro.contenido)
    return seguro.nombre