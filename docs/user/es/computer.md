# Desde un ordenador: nucleo

**nucleo** es una línea de comandos para tu ordenador (Windows, macOS, Linux) que trabaja con los archivos del dispositivo a través de la red: listar, copiar en los dos sentidos, mantener una carpeta sincronizada, mover, eliminar a la Papelera, buscar, seguir los cambios. También permite que un asistente de IA en el ordenador trabaje con los archivos del dispositivo, dentro de los límites que tú pongas.

## Qué necesitas

- Node.js 20.10 o más reciente en el ordenador, y luego el paquete nucleo: `npm install -g nucleoos-cli-<versión>.tgz`.
- El ordenador y el dispositivo en la misma red.

## Conectar una vez

- `nucleo discover` lista los dispositivos que encuentra en la red (`--scan` busca más a fondo).
- `nucleo connect <dirección>` empareja el ordenador con el mismo PIN de 6 cifras que pide un navegador nuevo. En un dispositivo con cuentas pide en su lugar tu nombre y contraseña. El dispositivo se recuerda: los comandos siguientes no necesitan la dirección.
- `nucleo doctor` lo comprueba todo: la conexión, el acceso, el espacio, un archivo de prueba escrito y vuelto a leer, la velocidad.
- Úsalo en una red de confianza: con `http://` el PIN, la contraseña y los archivos viajan sin cifrar, como con el navegador. `nucleo logout` cierra la sesión en este ordenador.

## Comandos de cada día

- `nucleo ls Pictures` lista una carpeta; las rutas que no empiezan por `/` parten de tus archivos (`/data`).
- `nucleo put informe.pdf Documents/` copia al dispositivo, `nucleo get Documents/informe.pdf` copia al ordenador; `-r` para carpetas enteras. Una descarga interrumpida continúa donde se quedó.
- `nucleo sync ./music :Music` hace que la carpeta del dispositivo sea igual a la del ordenador (también al revés). Con `--delete`, lo que ya no está en el origen se aparta en una carpeta `.nucleo-removed-…`, nunca se borra.
- `nucleo rm Pictures/vieja.jpg` la mueve a la Papelera; `nucleo trash ls` y `nucleo trash restore 1` la recuperan.
- `nucleo find '*.jpg'`, `nucleo du`, `nucleo df`, `nucleo watch Documents`.
- `nucleo help` lista todos los comandos, `nucleo help <comando>` sus opciones y ejemplos.

Un archivo que ya existe nunca se sustituye sin preguntar. La Papelera guarda 20 elementos: cuando una eliminación fuera a sacar para siempre el más antiguo, nucleo pregunta antes. Los archivos del sistema (fuera de `/data`) no se tocan salvo que añadas `--system`.

## Asistentes de IA

`nucleo mcp` pone los archivos del dispositivo al alcance de un asistente de IA compatible con el Model Context Protocol (por ejemplo `claude mcp add nucleo -- nucleo mcp`). De forma predeterminada el asistente:

- trabaja solo dentro de tus archivos (`/data`), o de la carpeta que indiques con `--root`;
- no puede perder nada para siempre: lo que elimina o sustituye va a la Papelera, y cuando está llena se rechaza;
- nunca ve el PIN ni una contraseña, y no puede tocar los archivos del ordenador salvo que le indiques una carpeta con `--local-root`.

`--read-only` le deja solo leer y buscar.
