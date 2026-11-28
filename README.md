# LaTeX Studio

Editor individual con hasta 100 proyectos de un documento y descarga de PDF. Requiere Docker Compose en Linux. El editor guarda los proyectos en SQLite. El compilador recibe solo el documento actual por un socket Unix, sin red, directorio de proyectos ni token. Ejecuta dos pasadas de pdfLaTeX con shell escape desactivado y límites de memoria, tiempo y tamaño. El aislamiento depende del kernel del host. Usa una máquina virtual dedicada para fuentes de terceros.

Genera una clave con `openssl rand -hex 32`, guárdala como `STUDIO_TOKEN` en un archivo `.env` de permisos 600 y ejecuta `docker compose up --build -d`. El puerto queda ligado a loopback. Desde otro equipo usa `ssh -L 8840:127.0.0.1:8840 usuario@servidor` y abre http://127.0.0.1:8840. La clave se introduce al abrir la página. Para la copia de seguridad, detén el editor antes de copiar el volumen projects.
