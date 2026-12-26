FROM node:24-alpine AS pdf
RUN npm install --prefix /vendor --ignore-scripts --omit=optional --no-audit --no-fund pdfjs-dist@6.5.438

FROM python:3.13-slim-trixie AS base
# Parches de seguridad publicados después de la imagen base.
# pip no se usa en ejecución.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/* && pip uninstall -y pip
RUN groupadd -g 10001 studio && useradd -u 10001 -g studio -M studio && install -d -o studio -g studio /projects /ipc /cache
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1
FROM base AS worker
RUN apt-get update && apt-get install -y --no-install-recommends \
      texlive-latex-base texlive-latex-recommended texlive-fonts-recommended texlive-lang-spanish texlive-pictures texlive-latex-extra texlive-science lmodern cm-super && rm -rf /var/lib/apt/lists/*
COPY --chmod=644 worker.py .
# Los .jar de TeX Live (utilidades pax) no se usan al compilar y arrastran CVE de Java.
RUN find / -xdev -name '*.jar' -delete
USER studio
CMD ["python","worker.py"]
FROM base AS editor
COPY --chmod=644 server.py index.html app.js tema.js style.css ./
COPY --from=pdf --chmod=644 /vendor/node_modules/pdfjs-dist/build/pdf.min.mjs /vendor/node_modules/pdfjs-dist/build/pdf.worker.min.mjs ./
USER studio
CMD ["python","server.py"]
