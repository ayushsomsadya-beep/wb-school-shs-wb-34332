FROM python:3.11-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONUNBUFFERED=1 \
    PORT=10000

# Minimal OS libraries for WeasyPrint PDF rendering + Bengali HarfBuzz Unicode fonts
RUN apt-get update && apt-get install -y --no-install-recommends \
    libpango-1.0-0 \
    libpangoft2-1.0-0 \
    libcairo2 \
    libgdk-pixbuf-2.0-0 \
    libharfbuzz-subset0 \
    libffi-dev \
    shared-mime-info \
    fonts-noto-core \
    fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# ONLY small Python scripts live inside /app — ZERO school data is ever stored here!
COPY tenant_registry.py drive_store.py school_db.py school_tools.py agent.py recovery.py app.py ./

RUN groupadd --system appuser \
    && useradd --system --gid appuser --home-dir /tmp --no-create-home --shell /usr/sbin/nologin appuser \
    && chmod 1777 /tmp

USER appuser

CMD ["sh", "-c", "exec uvicorn app:app --host 0.0.0.0 --port \"${PORT:-8000}\" --workers 1 --limit-concurrency 40"]
