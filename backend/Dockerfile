FROM python:3.12-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc libpq-dev gosu \
    libreoffice \
    fonts-dejavu \
    ghostscript qpdf \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

RUN useradd --uid 10001 --create-home --shell /usr/sbin/nologin appuser \
    && mkdir -p /app/app/static/comprobantes /app/app/static/lotes /app/app/static/marca \
       /app/app/static/documentos_lote /app/app/static/plantillas /app/app/static/documentos_venta \
    && chown -R appuser:appuser /app \
    && sed -i 's/\r$//' /app/entrypoint.sh \
    && chmod +x /app/entrypoint.sh

ENV HOME=/home/appuser

EXPOSE 8000

ENTRYPOINT ["/app/entrypoint.sh"]

CMD ["sh", "-c", "alembic upgrade head && python -m scripts.seed_base && uvicorn app.main:app --host 0.0.0.0 --port 8000"]
