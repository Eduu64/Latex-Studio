# LaTeX Studio

Editor de proyectos LaTeX para la LAN de confianza, sin contraseña. El editor solo se conecta a la red interna homelab_latex; Nginx de Homelab publica el puerto 8840. El compilador sigue sin red, sin acceso a los proyectos y con límites de recursos. No redirijas el puerto en el router. Cualquier dispositivo autorizado de la LAN puede leer y editar proyectos. HTTP no cifra el tráfico.

## Instalación

Desde Homelab actualizado ejecuta `sh networks.sh`. Después, en Latex-Studio, ejecuta `docker compose up -d --build` conservando el nombre de proyecto Compose y los volúmenes existentes. Finalmente ejecuta `sh install.sh` en Homelab. Abre http://192.168.1.94:8840/ (ajusta la IP si corresponde). Ya no se necesita STUDIO_TOKEN.

Para copias de seguridad, detén el editor antes de copiar el volumen projects. Para fuentes de terceros considera una máquina virtual dedicada.
