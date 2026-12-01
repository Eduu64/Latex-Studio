# LaTeX Studio

Editor web de proyectos LaTeX para una LAN de confianza.

## Instalación

1. Ejecuta `sh networks.sh` desde [Homelab](https://github.com/Eduu64/Homelab).
2. Desde LaTeX Studio, ejecuta `docker compose up -d --build`. Si ya lo tenías instalado, conserva el nombre del proyecto Compose y sus volúmenes.
3. En Homelab, ejecuta `sh install.sh` y abre `http://IP_LAN_DEL_SERVIDOR:8840/`.

## Acceso y aislamiento

El editor se conecta a la red interna `homelab_latex`. Nginx de Homelab es el frontal del puerto 8840 y aplica el filtro de la LAN. Cualquier dispositivo admitido puede leer y editar los proyectos, ya que el editor no pide contraseña. El despliegue actual usa HTTP. Para una red compartida, añade autenticación y HTTPS en el acceso al editor.

El compilador se ejecuta en un contenedor separado, sin red, sin montar el volumen de proyectos y con límites de CPU, memoria y procesos. Comparte con el editor el volumen de intercambio `ipc` para compilar. El aislamiento del compilador reduce el alcance de una compilación y sigue siendo prudente usar un entorno dedicado para documentos de terceros que no sean de confianza.

Los proyectos viven en el volumen `projects`. Detén el editor antes de copiarlo y comprueba la recuperación de una copia antes de cualquier migración.
