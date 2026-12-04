# Despliegue en Homelab

Arranca primero Homelab para crear homelab_latex. Desde este repositorio ejecuta `docker compose -f compose.yml config --quiet` y `docker compose -f compose.yml up -d --build`. Abre LaTeX Studio desde el portal y prueba crear, guardar, reabrir y compilar un proyecto de muestra. Mantén los volúmenes y conserva una copia de tus proyectos antes de actualizar. El editor y el compilador siguen siendo Python. El compilador trabaja en un contenedor separado sin red.
