FROM python:3.11-slim

# Minimal OS libraries for WeasyPrint PDF rendering + Bengali HarfBuzz Unicode fonts
RUN apt-get update && apt-get install -y --no-install-recommends \
    libpango-1.0-0 \
    libpangoft2-1.0-0 \
    libcairo2 \
    libgdk-pixbuf-2.0-0 \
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

ENV PORT=10000
ENV PYTHONUNBUFFERED=1
CMD ["sh", "-c", "uvicorn app:app --host 0.0.0.0 --port ${PORT} --workers 1"]
