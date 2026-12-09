# Changelog

Cambios del Panel visibles para quien lo usa. El panel lo muestra en la página
Novedades. Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/):
cada versión con su fecha, un resumen de una línea y los apartados Novedades,
Correcciones y Seguridad.

## [3.3.0] - 2026-12-09

Servidores remotos: el Panel despliega, vigila y copia Proyectos en otros VPS. Además, deploys
más rápidos y retención de backups configurable.

### Novedades

- **Servidores remotos**: Configuración → Servidores da de alta otros VPS por SSH (por Tailscale,
  sin abrir puertos en el Panel). **Probar conexión** dice qué paso falla y **Preparar servidor**
  levanta allí Traefik. El Dashboard muestra la CPU, RAM, disco y contenedores de cada servidor, y
  llega un aviso «Servidor sin conexión» o «Servidor recuperado». Guía en `production.md` § G.
- **Proyectos en un servidor**: al crear un Proyecto se elige dónde vive (después no se cambia).
  Valen todos los tipos, también desde repositorio: el Panel descarga el código y lo envía al
  servidor, que no necesita acceso a GitHub. Tienen dominios con certificado, Volúmenes con su
  gestor de ficheros, logs, acciones y avisos de caída como los del Panel. La lista de Proyectos
  tiene columna y filtro **Servidor**.
- **Copias de los Proyectos remotos**: sus BDs y carpetas de datos entran en la copia diaria y en
  «Copia ahora», y la copia del Panel guarda los certificados de cada servidor. Por ahora se
  restauran a mano (`docs/recuperacion.md`); desde el Panel llegará en una versión próxima.
- **Auto-deploy por sondeo**: cada 2 minutos el Panel mira si hay commits nuevos en la rama de los
  Proyectos con auto-deploy y los despliega. Sirve para un Panel al que GitHub no llega (tras NAT).
  Se ajusta o desactiva en Configuración → Deploys.
- **Deploys más rápidos**: solo se descarga la rama, la limpieza de imágenes va después del
  «Deploy completado», un deploy sin cambios no espera los 10 s de observación y los Proyectos
  Node.js reutilizan las dependencias si no cambia `package.json`. El log acaba con una línea
  **⏱ Tiempos** que dice cuánto tardó cada fase.
- **Retención de backups configurable**: copias diarias, semanales y mensuales que se conservan
  (7/4/6 por defecto) en Configuración → Backups → Programación.
- **Aviso de copia no ejecutada**: si dos horas después de la hora programada la copia diaria no
  ha empezado, llega un aviso con el motivo, una vez al día.
- **Avisos por ntfy**: un webhook a `ntfy.sh` o a un ntfy propio llega con título, etiquetas y
  prioridad alta en los fallos.
- **Recoger las copias locales desde un NAS** con `rsync` y permiso solo de lectura
  (`production.md` § A12).

### Correcciones

- **Builds con BuildKit**: la imagen del Panel no traía `buildx` y los Proyectos se construían con
  el builder antiguo, más lento y sin caché.
- **Las copias manuales y previas a restaurar caducan a los 30 días**, como decía la pantalla:
  antes, la última de cada elemento podía quedarse para siempre.

### Seguridad

- **Traefik 3.8.1**, con 6 vulnerabilidades corregidas.
- Dependencias actualizadas (entre otras, `cross-spawn`, `effect`, `dompurify` y Next.js 16.5):
  ningún aviso alto en lo que va en producción.
- La conexión con los servidores comprueba su huella SSH y la clave privada solo vive en la
  memoria del Panel.

### Al actualizar

- Migraciones (se aplican solas al arrancar). Traefik pasa a la 3.8.1 y se reinicia: unos segundos
  sin servicio. Pasos en `production.md` § B1d.
- En la primera copia nocturna se borran las copias manuales y previas a restaurar de más de 30
  días, y las programadas pasan a guardar también 6 mensuales.
- El primer deploy de cada Proyecto Node.js tarda lo de siempre; los siguientes ya usan la caché.

## [3.2.0] - 2026-11-16

Secreto de webhook por Proyecto, CSP estricta, actualizaciones sin construir en la VPS y
backups más fiables.

### Novedades

- **Secreto de webhook propio**: en la tarjeta «Proyecto» del Resumen, **Generar secreto
  propio** crea un secreto solo para ese Proyecto (se muestra una vez para pegarlo en GitHub).
  Con él, el secreto global deja de desplegarlo. Se puede regenerar o quitar; la Payload URL no
  cambia. Pasos en la guía, tarea 4.
- **Actualizar sin construir en la VPS**: cada versión publica la imagen del Panel en GitHub
  Container Registry; la VPS la descarga en vez de construirla, más rápido y sin cargar la
  máquina. Volver a la versión anterior es cambiar `PANEL_VERSION` y arrancar.
- **Resumen del último ciclo de backups** en Configuración → Backups: cuándo fue la última copia
  programada, cómo acabó la del Panel y qué Proyectos se copiaron bien o fallaron.

### Correcciones

- **Backups que se quedaban colgados**: un destino que no responde ya no deja bloqueadas las
  copias ni las restauraciones; tienen tiempos máximos y se cierran aunque falle un paso.
- **Avisos de backups fiables**: cancelar ya no llega como fallo, y los avisos dicen cuándo no se
  pudo registrar o borrar algo, o qué ha quedado a medias tras un reinicio.
- **Restaurar**: el modal ya no ofrece lo que no se copió entero, la lista no se rompe con una
  copia desconocida y, si Docker no responde, la pestaña lo dice en vez de «no tiene
  contenedores».
- **Pestaña Backups**: se maneja con teclado, cada botón Restaurar dice de qué copia es, la copia
  diaria no se puede tocar mientras se restaura y un fallo al leer la configuración ya no tumba
  la página del Proyecto.

### Seguridad

- **CSP estricta**: el navegador solo ejecuta los scripts del propio Panel, cada uno con un nonce
  por petición; ningún script inyectado ni `eval` se ejecuta.
- **«Solo desde Cloudflare»** se aplica también a la redirección `www`, que respondía a quien se
  saltaba Cloudflare y revelaba el origen.
- Los avisos de fallo de backups ya no incluyen líneas de la BD que citan datos de filas, y los
  contenedores auxiliares de copia corren sin red.

### Al actualizar

- Una migración (se aplica sola) y la variable nueva `PANEL_VERSION`. Antes, una vez por VPS,
  `docker login ghcr.io` con un token de solo lectura. Pasos en `production.md` § B1c.
- Quien quiera usar un secreto de webhook propio tiene que pegarlo en el webhook de GitHub del
  repositorio; los demás siguen igual.

## [3.1.0] - 2026-11-15

Avisos cuando un Proyecto se cae y correcciones de la auditoría de noviembre: variables con
caracteres especiales, volúmenes que perdían ficheros, gestor de ficheros y sesión.

### Novedades

- **Aviso de caída**: si un Servicio se cae, entra en bucle de reinicios o queda `unhealthy`, el
  Proyecto pasa a «error» en un par de minutos y llega un aviso «Proyecto caído» por los canales de
  Configuración → Notificaciones; cuando vuelve, «Proyecto recuperado», también si se arregla
  desde el Panel. Detener un Proyecto desde el Panel no avisa.
- **Alerta de disco**: aviso «Disco casi lleno» al llegar al 85 % de ocupación de la VPS y «Disco
  recuperado» al bajar del 80 %.
- **Latido para un vigilante externo** (opcional, `LATIDO_URL`): el Panel llama cada minuto a un
  servicio como healthchecks.io mientras está sano; si la VPS, Traefik o el Panel caen, avisa ese
  servicio. Pasos en `production.md` § B1b.
- **Reiniciar** levanta también los Servicios caídos, no solo los que estaban en marcha.
- **El estado sigue a Docker**: el Panel comprueba cada minuto los contenedores, así que un Proyecto
  ya no aparece «running» con sus contenedores caídos.
- **Deploy comprobado**: un deploy solo termina bien si los contenedores siguen en marcha unos
  segundos después y, si tienen healthcheck, están sanos. Si uno muere al arrancar, el deploy falla y
  muestra sus últimas líneas de log.
- **Límites de recursos**: los Proyectos de tipo Dockerfile, Node.js e imagen arrancan con un máximo
  de 1 GB de memoria y 1 CPU, para que uno desbocado no deje sin recursos a los demás. Se cambian en
  Ajustes → Editar. Los de tipo compose ponen los suyos en su `docker-compose.yml`.
- **Plantillas al crear un Proyecto**: «WordPress (con MariaDB)» crea el compose con WordPress y su
  base de datos, volúmenes para `wp-content` y los datos, subidas de hasta 64 MB y contraseñas
  aleatorias en Variables; queda listo para instalar tras el primer deploy. «Next.js» rellena tipo,
  puerto y comandos.
- **Node.js**: el Panel comprueba que la app escucha en su puerto. Un deploy cuya app no arranca
  falla en vez de darse por bueno, y una app que deja de responder aparece como caída.
- **Deploys sin corte innecesario**: un deploy ya no reinicia todos los Servicios, solo los que han
  cambiado. La base de datos de un Proyecto sigue en marcha cuando solo cambia la aplicación.
- **Eliminar un Proyecto** borra también sus contenedores y los ficheros con sus variables. Sus datos
  (carpeta y volúmenes) solo se borran marcando «Borrar también sus datos de la VPS».
- **Reinicio automático**: los Proyectos de tipo Dockerfile, Node.js e imagen vuelven a arrancar solos
  tras una caída o un reinicio de la VPS.

### Correcciones

- **Variables con `$`, `#`, comillas o espacios**: llegaban cortadas o alteradas al contenedor
  (contraseñas, salts de WordPress). Ahora llegan tal cual se escriben en el Panel, también las de
  build.
- **Proyectos de compose pegado de un mismo Cliente**: compartían un fichero de variables y el
  último deploy pisaba las del otro. Cada Proyecto usa ya el suyo.
- **Volúmenes nuevos**: al crear un volumen sobre una ruta que ya tenía ficheros en el contenedor
  (subidas, temas, plugins), esos ficheros se perdían en el siguiente deploy. Ahora se copian al
  volumen antes de recrear el contenedor, con su propietario y permisos; si la copia falla, el deploy
  se detiene sin tocar nada.
- **Guardar variables** es todo o nada: un fallo a medias ya no pierde variables.
- **Nombres que Docker vería como el mismo**: el Panel rechaza crear o renombrar un Proyecto cuyo
  nombre completo coincide con el de otro Cliente (el Cliente `a-b` con el Proyecto `c` y el Cliente
  `a` con el Proyecto `b-c`), porque parar o restaurar uno actuaba sobre el otro.
- **Node.js**: un comando de arranque con comillas ya no rompe el deploy.
- **Volumen creado antes del primer deploy**: el deploy fallaba al clonar el repositorio porque la
  carpeta ya no estaba vacía.
- **Los volúmenes ya no entran en la imagen** al construir los Proyectos de tipo Node.js y
  Dockerfile.
- **Cambiar el repositorio de un Proyecto** ya tiene efecto en el siguiente deploy; antes seguía
  usando el anterior.
- **Volúmenes → aviso**: al crear uno se indica que no se monta hasta el próximo deploy (Reiniciar no
  basta) y queda marcado «Pendiente de deploy». En los Proyectos de tipo compose se explica que los
  volúmenes se declaran en su `docker-compose.yml`.
- **Gestor de ficheros**: subir o descargar ficheros grandes ya no deja al Panel sin memoria. Máximo
  de 2 GB por fichero subido; para más, usa SFTP.
- **Gestor de ficheros → propietario**: subir, crear carpetas y borrar ya funciona en los volúmenes
  cuyos ficheros son del contenedor (WordPress, nginx…). Lo nuevo queda con el propietario de la
  carpeta donde cae, así que la app puede seguir usándolo.
- **Contraste en el tema claro**: el texto secundario, los colores de estado y el botón principal
  se leen mejor (cumplen WCAG AA).

### Seguridad

- **Contraseña solo por el acceso de emergencia**: con Pocket ID configurado, el login por
  contraseña deja de funcionar desde internet y solo vale por el túnel SSH (`production.md` § D).
  Sin Pocket ID configurado, nada cambia.
- **Node.js sin root**: los Proyectos de tipo Node.js se ejecutan con un usuario sin privilegios. En
  el primer deploy el Panel ajusta el propietario de sus volúmenes para que la app siga pudiendo
  escribir.
- **Git por SSH**: el Panel recuerda la clave del servidor del repositorio la primera vez y, si
  cambia, el deploy falla en vez de aceptar cualquier servidor.
- **Webhook de GitHub**: el commit recibido debe ser un sha completo y el cuerpo tiene un máximo de
  25 MB.
- **Health check**: `/api/health` sin sesión solo dice si el Panel está bien; la versión y el detalle
  se ven con sesión y en el Dashboard.
- **Sesión**: la cookie pasa a `SameSite=Strict` y el login limita también los intentos fallidos
  por cuenta (10 en 15 minutos), no solo por IP.
- **Gestor de ficheros**: un contenedor podía dejar en su Volumen un enlace simbólico a ficheros
  de otro Cliente o de la VPS y el Panel lo seguía al listar, descargar, subir o borrar. Los enlaces
  se muestran como enlaces y no se abren ni se descargan; borrarlos elimina solo el enlace.
- **Carpeta del Volumen**: si la carpeta de un Volumen (o una de las que la contienen) es un enlace
  simbólico, por ejemplo uno subido al repositorio, el deploy se cancela y el gestor de ficheros no
  la abre: Docker la habría montado apuntando a otra carpeta de la VPS.

### Al actualizar

- Levanta el stack completo: `git pull && docker compose up -d --build`. No hay migración ni
  variables nuevas.
- **Revisa las variables que se apoyaban en el comportamiento anterior** antes de redesplegar: un
  valor que referencia otra variable (`postgres://${USUARIO}@db`) o que lleva `$$` para escapar un
  `$` ya no se transforma y llega literal. Escribe el valor final.
- Redespliega los Proyectos con variables que contengan `$`, `#`, comillas o espacios para que
  reciban el valor correcto. Detalle en `production.md` § B1b.
- Al abrir el Panel desde un enlace externo (un email, GitHub) verás un instante la pantalla de
  login antes de entrar: es el efecto de la cookie `SameSite=Strict`.
- Comprueba una vez el login con Pocket ID tras actualizar.
- **Si usas Pocket ID, antes de actualizar** confirma que cada persona del equipo tiene su cuenta
  vinculada en Usuarios y que el acceso de emergencia funciona (`production.md` § D): tras
  actualizar, la contraseña ya no entra por internet.
- Redespliega los Proyectos de tipo Dockerfile, Node.js e imagen para que reciban el reinicio
  automático. **Antes, revisa sus límites** en Ajustes → Editar: con ese deploy empiezan a aplicarse
  1 GB de memoria y 1 CPU, y un contenedor que necesite más memoria será reiniciado por Docker.
- La migración de la base de datos se aplica sola al arrancar.
- **Proyectos Node.js**: al redesplegar pasan a ejecutarse sin root y con comprobación de puerto.
  Revisa que el «Puerto del contenedor» de cada uno sea el puerto en el que escucha la app: si no
  coincide, el deploy fallará a los 3 minutos con «sigue sin estar sano».
- Un deploy ya no reinicia los Servicios que no cambian. Si tu repositorio monta ficheros de
  configuración en un Servicio (un `nginx.conf`, por ejemplo) y solo cambian esos ficheros, pulsa
  Reiniciar en ese Servicio después del deploy.
- Un Servicio que sale con error (código distinto de 0) aparece ahora como «error». Si tienes alguno
  que termina así a propósito, haz que salga con 0.

## [3.0.0] - 2026-11-05

El Panel pasa a llamarse vicagr-panel y los nombres internos de la VPS cambian de `vicalba` a
`vicagr`. Esta versión exige migrar la VPS antes de actualizar.

### Novedades

- **Nuevo nombre**: el logo, el login, la guía y el asunto de los avisos por email dicen `vicagr`.
- **Nombres internos de la VPS**: carpeta de datos `/var/vicagr`, red `vicagr-net`, contenedores
  `vicagr-db` y `vicagr-panel`, y base de datos y usuario `vicagr`.
- El tema, los Proyectos fijados y las novedades vistas del navegador se restablecen una vez.

### Al actualizar

**No actualices con `docker compose up -d --build` a secas**: crearía una base de datos y unos
certificados vacíos y el Panel arrancaría sin sus datos.

Sigue `production.md` § B1a, con un backup manual reciente y sin deploys en curso. En resumen: volcado
de la BD, parar el stack, mover `/var/vicalba` a `/var/vicagr`, copiar el volumen de certificados,
cambiar `vicalba` por `vicagr` en el `.env` y en el `traefik.yml` del Panel, crear la BD nueva y
restaurar el volcado. Después, redeploya cada Proyecto desde el Panel. Los Proyectos dejan de
responder por dominio mientras dura la migración.

Las copias de backup anteriores siguen en el repositorio con el host antiguo (`vicalba-panel`); las
nuevas usan `vicagr-panel`.

## [2.5.0] - 2026-11-01

Entrada al Panel con passkey a través de Pocket ID, y fuentes servidas desde el propio Panel.

### Novedades

- **Entrar con Pocket ID** (opcional): el equipo entra con passkey, con una sola cuenta para los
  Paneles de las VPS de desarrollo y producción. Sin configurarlo, el Panel funciona como hasta ahora.
- **Usuarios → Pocket ID**: vincula cada usuario con su cuenta. Solo entra quien esté vinculado a
  mano, nunca por coincidir el email ni con alta automática. Quitar o cambiar el vínculo cierra sus
  sesiones al momento.
- El usuario y la contraseña siguen funcionando siempre, también si Pocket ID está caído.

### Correcciones

- Las fuentes van incluidas en el Panel: actualizar en la VPS ya no falla si Google no responde.

### Seguridad

- Las sesiones iniciadas con Pocket ID caducan a las 12 horas.
- El CSP deja de permitir los dominios de Google Fonts.

### Al actualizar

- Levanta el stack completo: `git pull && docker compose up -d --build`. La migración se aplica
  sola y no hace falta ninguna variable nueva.
- Si vienes de la 2.3.x o anterior, haz antes los pasos de esas versiones: `production.md` § B2b, § B3 y § B4.
- Para activar Pocket ID: `production.md` § F. Detalle de la actualización en § B2a.

## [2.4.0] - 2026-11-01

Copias y restauración de las bases de datos y los datos de cada Proyecto, y dominios que solo responden a través de Cloudflare.

### Novedades

- **Pestaña Backups** en cada Proyecto: detecta sus bases de datos (Postgres, PostGIS, Timescale,
  MySQL y MariaDB) y sus carpetas y volúmenes de datos, y explica lo que no copia y por qué. Cada
  elemento se puede desmarcar, y el Proyecto entero se puede sacar de la copia diaria.
- **Copia diaria y «Copia ahora»** de los Proyectos, cancelable. Se conservan 7 copias diarias y
  4 semanales por elemento; las manuales y las previas a restaurar, 30 días.
- **Restaurar un Proyecto** desde el Panel, eligiendo qué elementos devolver. Antes se hace una
  copia de lo que se va a sustituir, y durante la restauración el Proyecto rechaza deploys y
  acciones. Si falla o se cancela, los Servicios quedan parados y se avisa por los canales.
- **Al eliminar un Proyecto**, «Borrar también sus copias ahora». Si no se marca, las copias se
  purgan a los 30 días, salvo que haya dudas sobre lo que se copiaba.
- **Destino de backups «Local (en la VPS)»**, para usarlo mientras no haya uno externo. Si se
  pierde la VPS o su disco, se pierden también las copias: el Panel lo recuerda con un aviso.
- **Solo desde Cloudflare** por dominio (el modo Cloudflare sigue en pruebas: falta comprobarlo
  con certificados reales): responde 403 a lo que no llegue por los servidores de Cloudflare, así
  nadie se salta la nube naranja yendo directo a la IP de la VPS.

### Correcciones

- Si el destino de backups cae a mitad de una copia, se reintenta durante unos 15 minutos.
- Si falla la restauración de la configuración de Traefik, ya no se pierde la que estaba en uso.
- La hora y el interruptor de la copia programada se mantienen al día tras refrescar la página.
- Sin destino configurado, «Copias disponibles» lo avisa en rojo.
- El Panel impide borrar una credencial SSH que usan los backups.

### Seguridad

- En los dominios con redirección `www`, una petición con el `Host` en mayúsculas, con puerto o con
  punto final llegaba a la app sin pasar por su protección (usuario y contraseña, IPs permitidas,
  límites) y sin respetar su path. Afecta a la 2.3.0: ahora siempre recibe la redirección.
- Next.js 16.4.3 corrige una ejecución remota de código en funciones `use cache` y un bloqueo del
  servicio con Server Actions; nodemailer 10.2 corrige tres fallos al interpretar direcciones.
- Host y usuario del destino SFTP ya no admiten un `-` inicial, que `ssh` leería como una opción.

### Al actualizar

- Levanta el stack completo: `git pull && docker compose up -d --build`. El Panel recibe un
  montaje nuevo y las migraciones se aplican solas. No hay variables nuevas en el `.env`.
- Para el destino local, crea antes la carpeta:
  `mkdir -p /var/vicalba/backups && chown 1001:1001 /var/vicalba/backups`.
- La primera copia diaria incluye todos los Proyectos con contenedores: puede tardar horas y ocupa
  espacio en el destino. Comprueba antes que hay sitio y desmarca en cada Proyecto lo que no quieras copiar.
- Los dominios que ya estén detrás de Cloudflare no cambian: «Solo desde Cloudflare» se activa a mano.
- Detalle paso a paso en `production.md`, § B2b.

## [2.3.0] - 2026-10-16

Varios dominios por Proyecto con su protección, la configuración de Traefik editable desde el Panel y acciones sobre cada Servicio.

### Novedades

- **Pestaña Dominios** en cada Proyecto: varios dominios, cada uno con un path opcional (`/api`),
  dirigido a un Servicio concreto del compose y a su puerto, y con redirección de `www` al dominio
  (o al revés). Muestra el certificado de cada dominio, avisa si su Servicio no está en marcha y
  enseña la configuración exacta que recibe Traefik.
- **Protección por dominio**: usuario y contraseña, IPs permitidas, límite de peticiones por
  segundo, tamaño máximo de petición, cabeceras de seguridad (HSTS, iframes, nosniff,
  Referrer-Policy) o propias, compresión y quitar el path antes de pasar al Servicio. Se puede
  copiar de otro dominio del Proyecto.
- **Configuración → Proxy**: IPs de confianza, timeouts, nivel de log, access log y TLS mínimo de
  Traefik. Al aplicar, Traefik se reinicia y, si no arranca, vuelve solo a la configuración
  anterior y explica por qué. Botón para ver las últimas líneas de su log.
- **Modo Cloudflare** (en pruebas: falta comprobarlo con certificados reales): para dominios que
  pasan por el proxy de Cloudflare, sus rangos de confianza, certificado por DNS con el token de
  la API (o por HTTP sin él) y la IP real del visitante en la protección por IP y el límite de
  peticiones. Viene desactivado.
- **Iniciar, detener y reiniciar un Servicio** del compose sin tocar los demás, desde la nueva
  tarjeta «Servicios» del Resumen.
- **Acceso de emergencia** al Panel sin pasar por Traefik: `ssh -L 3000:localhost:3000` a la VPS y
  abrir `http://localhost:3000`.
- «Requiere atención» del Dashboard avisa de los dominios cuyo Servicio no está en marcha.

### Correcciones

- Los Proyectos de tipo imagen no se conectaban a la red del Cliente, así que su dominio no
  llegaba al contenedor.
- Dos Clientes con un Proyecto del mismo nombre se pisaban la configuración de Traefik.
- El email de Let's Encrypt (`ACME_EMAIL`) nunca llegaba a Traefik, así que no había avisos de
  certificados a punto de caducar.
- Dos Proyectos Dockerfile, Node.js o imagen con el mismo puerto no podían desplegarse a la vez.

### Seguridad

- Los Proyectos Dockerfile, Node.js e imagen ya no publican su puerto en la VPS: solo se llega a
  ellos por sus dominios, con HTTPS y su protección.
- Las contraseñas de la protección por dominio se guardan cifradas con bcrypt y el Panel no las
  vuelve a mostrar; el token de Cloudflare se guarda cifrado.

### Al actualizar

- **Antes** de actualizar, en la VPS:
  `mkdir -p /var/vicalba/traefik/static && chown 1001:1001 /var/vicalba/traefik/static`.
- Levanta el stack completo, no solo el Panel: `git pull && docker compose up -d --build`. Traefik
  pasa a la versión 3.7.15 y recibe su configuración del Panel (se reinicia una vez al arrancar).
- Las migraciones se aplican solas: el dominio de cada Proyecto pasa a ser su primer dominio en
  la pestaña Dominios.
- Redespliega los Proyectos Dockerfile, Node.js e imagen: dejan de responder en `IP:puerto` y los
  de tipo imagen pasan a conectarse a la red del Cliente.
- Detalle paso a paso en `production.md`, § B3.

## [2.2.0] - 2026-10-14

Copias de seguridad automáticas del Panel y guía de uso con capturas.

### Novedades

- **Backups** en Configuración: copia diaria cifrada de la base de datos del Panel y de la
  configuración de Traefik a un almacenamiento S3 compatible (Backblaze B2, Cloudflare R2,
  Hetzner, AWS…) o a un servidor SFTP. Se conservan 7 copias diarias y 4 semanales.
- **Restaurar** una copia desde el Panel, con una copia automática previa para poder deshacerlo.
- **Kit de recuperación** para reconstruir el Panel en otra VPS (ver `docs/recuperacion.md`).
- Aviso en el Dashboard y por los canales de notificación si una copia falla.
- Si cambias el destino a otro repositorio, el Panel vuelve a mostrar el kit para que guardes el nuevo.
- **Guía de uso** en el Panel (menú «Guía»): tareas paso a paso, referencia de cada pantalla y
  capturas. También se descarga en PDF.

### Correcciones

- Los filtros por nivel de los logs (ERR, WARN, INFO, DEBUG) no filtraban: las líneas en JSON se
  mostraban en bruto. Ahora se ven con su hora y su mensaje y se filtran por nivel.
- En una instalación nueva, antes de emitirse el primer certificado, el Dashboard decía
  «Certificados: no se pueden leer». Ahora dice que están vigentes.

### Al actualizar

- La migración de base de datos se aplica sola al arrancar el Panel.
- Los backups vienen desactivados: actívalos en Configuración → Backups y guarda el kit de
  recuperación **y** la `ENCRYPTION_KEY` del `.env` fuera de la VPS.

## [2.1.1] - 2026-10-14

Discord vuelve a recibir los avisos de deploy, el disco de la VPS deja de llenarse y las sesiones se cierran al eliminar un usuario o cambiar su contraseña.

### Correcciones

- Las notificaciones de deploy a un webhook de **Discord** fallaban con un error 400 porque Discord
  no entendía el formato. Ahora llegan como un mensaje con el resultado, el proyecto, la rama, el
  commit y las últimas líneas del log. Los webhooks de Slack también reciben su formato; cualquier
  otra URL sigue recibiendo el mismo JSON de siempre.
- Si un webhook rechaza una notificación, Configuración muestra el motivo que da el destino y no
  solo el código de error.

- Los logs de los contenedores ya no crecen sin límite hasta **llenar el disco** de la VPS: cada
  contenedor guarda como máximo 3 ficheros de 10 MB. Se aplica a cada proyecto en su próximo
  deploy; si un compose define su propio `logging`, se respeta.
- Cada deploy correcto **libera espacio**: borra las imágenes que ya no usa ningún contenedor y la
  caché de build que lleva más de 7 días sin usarse. Hacer rollback sigue funcionando igual.

### Seguridad

- Al **eliminar un usuario** o **cambiarle la contraseña**, sus sesiones abiertas se cierran al
  momento. Antes seguían funcionando hasta que caducaban, hasta 30 días después.
- La sesión caduca tras **7 días** sin usar el panel (antes, 30).

### Al actualizar

- La migración de base de datos se aplica sola al arrancar el panel.
- Todos los usuarios tendrán que volver a iniciar sesión una vez.
- Para liberar ya el espacio ocupado y aplicar el límite de logs a Traefik, PostgreSQL y los
  proyectos existentes, sigue los pasos de `production.md`, § B5.

## [2.1.0] - 2026-10-14

Control de los deploys, estado de Traefik en el Dashboard, logs en su propia pestaña y varias mejoras de seguridad.

### Novedades

- **Cancelar un deploy** en curso desde el detalle del proyecto, con confirmación. El proyecto
  vuelve al estado real de sus contenedores: si se cancela durante el build, la versión anterior
  sigue funcionando.
- **Tiempo máximo de deploy** en Configuración → Deploys (30 minutos por defecto; 0 lo
  desactiva). Si un deploy lo supera se cancela solo y se avisa por los canales de notificación.
- Pestaña **Logs** en el detalle del proyecto, con los mismos filtros que la ventana de logs.
- El Dashboard muestra el estado de **Traefik** y avisa si los certificados no se pueden leer.
- Página **Novedades** con el historial de versiones.
- Los proyectos Node.js reciben `GIT_SHA_SHORT` (el commit desplegado) durante el build, igual
  que los proyectos compose y Dockerfile.
- Los errores inesperados del servidor se envían a Sentry cuando `SENTRY_DSN` está configurado.

### Correcciones

- Si el panel se reiniciaba en mitad de un deploy, el proyecto se quedaba en «deploying» para
  siempre y el auto-deploy dejaba de funcionar. Ahora se cierra al arrancar el panel.
- El visor de logs ya no se queda en «Esperando logs…» cuando el proyecto no tiene contenedores,
  y avisa cuando los contenedores se detienen.
- Las notificaciones de Telegram distinguen un deploy cancelado por tiempo (⏱️) de uno fallido.

### Seguridad

- Límite de 10 intentos de inicio de sesión por minuto desde la misma IP.
- El gestor de ficheros de los volúmenes ya no permite borrar el volumen entero con rutas
  como «.».
- Los proyectos Node.js se construyen con Node 22: Node 20 ya no recibe parches de seguridad.
  Cada proyecto cambia de versión en su próximo deploy.
- Las imágenes de los proyectos Node.js ya no incluyen el historial `.git` del repositorio.

## [2.0.1] - 2026-10-13

Arreglo de rendimiento: el panel vuelve a ir rápido.

### Correcciones

- Dashboard, Proyectos y el detalle de cada proyecto tardaban unos 5 segundos en cargar.
- Los proyectos con HTTPS activo aparecían como «sin certificado».
- Pantalla de carga al cambiar de sección, en lugar de quedarse la anterior hasta tener datos.

## [2.0 y anteriores]

Todo lo que el panel ya hacía antes de llevar un registro de versiones.

### Novedades

- Rediseño del panel: búsqueda rápida (⌘K), proyectos fijados, tema claro y oscuro y Dashboard
  con lo que requiere atención.
- Deploys desde GitHub con webhook, auto-deploy, historial con logs en tiempo real y rollback.
- Tipos de proyecto Docker Compose (desde el repositorio o editado en el panel), Dockerfile,
  Node.js e imagen.
- Variables de entorno cifradas, con variables de build e importación desde un `.env`.
- Volúmenes persistentes con gestor de ficheros.
- Credenciales SSH para repositorios privados.
- Dominios con certificado SSL automático a través de Traefik.
- Notificaciones de deploy por webhook, email y Telegram.
- Gestión de usuarios y métricas del VPS.
