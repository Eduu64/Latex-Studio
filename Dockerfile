FROM python:3.13-slim-bookworm AS base
RUN groupadd -g 10001 studio && useradd -u 10001 -g studio -M studio && install -d -o studio -g studio /projects /ipc
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1
FROM base AS worker
RUN apt-get update && apt-get install -y --no-install-recommends texlive-latex-base && rm -rf /var/lib/apt/lists/*
COPY worker.py .
USER studio
CMD ["python","worker.py"]
FROM base AS editor
COPY server.py index.html app.js style.css ./
USER studio
CMD ["python","server.py"]
