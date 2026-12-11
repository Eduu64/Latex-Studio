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

## Uso

- **Plantillas**: artículo, hoja de ejercicios (con entorno `ejercicio` y soluciones), presentación beamer o documento en blanco. Se eligen en el carrusel «¿Qué vas a escribir hoy?», que abre el editor con la plantilla; «Nuevo proyecto» repite la última elegida.
- **Folio**: la mascota duerme en la vista previa hasta que compilas, celebra cuando el PDF sale bien y busca con una lupa cuando hay errores. Las animaciones de la portada, los carruseles y la aparición al hacer scroll se desactivan si el sistema pide reducir el movimiento; mientras escribes no hay ninguna.
- **Atajos**: `Ctrl+S` guarda, `Ctrl+Intro` compila, `Tab`/`Mayús+Tab` sangran o quitan sangría a las líneas seleccionadas, `Ctrl+/` comenta o descomenta y `Intro` conserva la sangría.
- **Errores**: tras un fallo se listan los errores con su línea y una pista en español; «Ir a la línea N» selecciona la línea en el editor. El registro completo queda desplegable.
- **Vista previa**: se conserva mientras escribes (marcada como «Desactualizada»), mantiene la página al recompilar y admite zoom. Se dibuja a la resolución de la pantalla con un tope de memoria.
- **Borrador local**: lo que no has guardado se conserva en el navegador y se recupera al volver a abrir la página.
- **Menú «Más»**: descargar el `.tex`, abrir un `.tex` del equipo y eliminar el proyecto.

El compilador incluye `texlive-latex-recommended`, `texlive-fonts-recommended`, `texlive-pictures` (TikZ, pgfplots), `texlive-latex-extra` (enumitem, tcolorbox, multirow…), `texlive-science` (siunitx, algorithm2e…), `texlive-lang-spanish`, `lmodern` y `cm-super` (versiones vectoriales de Computer Modern para `\usepackage[T1]{fontenc}` sin `lmodern`: sin ellas METAFONT generaba fuentes de mapa de bits en cada compilación).

## Seguridad del compilador

- `pdflatex` se ejecuta sin `shell-escape` y con `openin_any`/`openout_any` en modo paranoico: no lee rutas absolutas, `..` ni ficheros ocultos, ni escribe fuera de su carpeta temporal.
- Cada compilación tiene límites de CPU, tamaño de fichero y descriptores, corre en su propio grupo de procesos y se corta entera (incluidos `mktextfm`/`mf`) si supera 12 s. `init: true` recoge los procesos huérfanos.
- Solo se hace una segunda pasada si LaTeX la pide o si cambia algún índice (`.toc`, `.nav`, `.out`…), como hace latexmk.
- El editor atiende varias peticiones a la vez con un tope de hilos, así que una compilación lenta no bloquea abrir o guardar.
- La CI comprueba que `\input{/etc/passwd}`, `\input{../..}` y `\input|"orden"` fallan.

### Velocidad

Casi todo el tiempo de compilar es `pdflatex` cargando paquetes. El compilador guarda en su volumen `compiler-cache` (solo lo monta él):

- **Preámbulo precompilado**: la segunda vez que compilas un documento con el mismo preámbulo (todo lo anterior a `\begin{document}`), y ya con el PDF entregado, se vuelca a un formato con `mylatexformat`. Desde entonces solo se procesa el cuerpo. Se guardan los 6 más recientes (unos 7-8 MB cada uno). Si un preámbulo no funciona así, se marca y se compila como siempre.
- **Índices de la compilación anterior**: `.aux`, `.toc`, `.nav`… se reutilizan, así que la mayoría de recompilaciones necesitan una sola pasada y el índice sale bien aunque ocupe varias páginas. Si los guardados ya no encajan con el documento, se compila desde cero.
- **Mismo documento**: si compilas sin cambiar nada, se devuelve el último PDF sin volver a ejecutar LaTeX.

Para vaciar la caché: `docker compose down` y `docker volume rm` del volumen `compiler-cache` (los proyectos no se tocan).

### Añadir más paquetes

Edita la línea `apt-get install` del `Dockerfile` (etapa `worker`) con el paquete de Debian que contiene lo que necesitas (por ejemplo `texlive-fonts-extra` o `texlive-bibtex-extra`) y vuelve a ejecutar `docker compose up -d --build`. Para saber en qué paquete está un `.sty`, busca su nombre en https://packages.debian.org/ («Buscar el contenido de los paquetes»). Los paquetes ocupan disco, no RAM: el compilador solo carga lo que usa cada documento.
