# Guía de uso del Panel

El Panel gestiona todos los Proyectos Docker de la VPS desde el navegador: los despliega desde
GitHub, les pone dominio con certificado SSL, muestra sus logs en tiempo real y hace copias de
seguridad de su propia configuración.

Esta guía tiene dos partes:

- **Parte I — Tareas paso a paso**: lo que harás casi siempre, en orden. Si es tu primer día,
  empieza por aquí.
- **Parte II — Referencia por pantallas**: qué muestra y qué hace cada pantalla y cada opción.
  Para consultar cuando dudes de algo.

Al final hay un glosario y una tabla de estados. La guía también está en PDF: botón
«Descargar PDF» al principio de esta página.

Las capturas son de un Panel de demostración con datos inventados (clientes ACME Logística,
Tienda Mari y Estudio Norte).

# Parte I — Tareas paso a paso

## 1. Entrar y orientarse

Objetivo: entrar en el Panel y saber dónde está cada cosa.

1. Abre la dirección del Panel y entra con tu email y tu contraseña.
2. Llegas al **Dashboard**. Lo primero que ves es **Requiere atención**: los Proyectos con el
   último deploy fallido y los que se están desplegando ahora mismo. Si no hay ninguno, pone
   «Todo en orden».
3. Debajo están los contadores (Proyectos en marcha, parados y con error), los **últimos
   deploys** de todos los Proyectos y el **estado de la VPS** (base de datos, Docker, Traefik,
   certificados y backups).
4. La **barra lateral** lleva a Dashboard, Proyectos, Usuarios, Configuración, Novedades y esta
   Guía. Abajo están tu usuario, el cambio a **Modo oscuro** y «Cerrar sesión».
5. **Buscar** (o `Ctrl+K`, `⌘K` en Mac) abre una búsqueda rápida: escribe parte del nombre de
   un Proyecto, de su Cliente o de su dominio y pulsa Intro. También encuentra las páginas del
   Panel.
6. Para tener un Proyecto a mano, ábrelo y pulsa el botón de la chincheta junto a su dominio:
   aparece en **Fijados**, en la barra lateral. Los fijados se guardan en tu navegador.

![Pantalla de entrada del Panel](../public/guia/login.png)

![Dashboard con un Proyecto en error y otro desplegándose](../public/guia/dashboard.png)

![Búsqueda rápida filtrando por «tienda»](../public/guia/busqueda.png)

### Si algo falla

- **«Credenciales incorrectas»**: revisa el email. Tras 10 intentos fallidos en un minuto, el
  Panel bloquea los intentos desde tu conexión durante ese minuto.
- **Te saca de la sesión sin motivo**: alguien ha cambiado tu contraseña, ha eliminado tu
  usuario o ha cambiado su vínculo con Pocket ID. Pide a otra persona del equipo que lo revise en
  Usuarios. Las sesiones iniciadas con Pocket ID caducan a las 12 horas.
- **«Tu cuenta de Pocket ID no está vinculada a este Panel»**: copia el identificador que aparece,
  entra con tu contraseña y pégalo en **Usuarios → Pocket ID**.
- **«No se pudo entrar con Pocket ID»**: entra con tu contraseña, que sigue funcionando siempre, y
  avisa al administrador.

## 2. Dar de alta un Cliente y su primer Proyecto

Objetivo: crear un Cliente y un Proyecto Docker Compose que se despliega desde su repositorio.

1. Ve a **Proyectos** y pulsa **Nuevo cliente**.
2. Escribe el **slug** del Cliente (identificador corto, en minúsculas y con guiones, por
   ejemplo `panaderia-sol`) y su **nombre**. El slug no se puede cambiar después porque da
   nombre a su red Docker, `cliente-<slug>-network`: todos los Proyectos del Cliente comparten
   esa red y están aislados de los de otros Clientes.
3. Pulsa **Crear**. El Cliente aparece como una tarjeta en la lista.
4. En la tarjeta del Cliente, pulsa **+ Proyecto**.
5. Rellena:
   - **Nombre** del Proyecto (por ejemplo `web`).
   - **Tipo**: Docker Compose (el más habitual; los otros tipos se explican en la Parte II).
   - **Repositorio GitHub**: la URL del repositorio, en formato SSH
     (`git@github.com:cliente/repo.git`) o HTTPS.
   - **Rama** que se despliega (normalmente `main`).
   - **Dominio** (opcional): por ejemplo `app.cliente.com`. Traefik lo enrutará al Proyecto y
     pedirá el certificado SSL a Let's Encrypt en el primer deploy. El DNS del dominio debe
     apuntar ya a la IP de la VPS. Más dominios, paths o Servicios se añaden después en la
     pestaña **Dominios**.
   - **Puerto del contenedor** (opcional): el puerto en el que escucha la aplicación dentro
     del contenedor. Por defecto, 80. No se publica en la VPS: la aplicación solo es accesible
     a través de sus dominios.
6. Pulsa **Crear**. El Proyecto aparece en la tarjeta del Cliente, parado y sin deploys.
7. Si el repositorio es **privado**, asígnale una credencial SSH: abre el Proyecto y, en
   **Ajustes**, elige la credencial. Antes tienes que crearla en Configuración → Credenciales
   SSH y añadir su clave pública al repositorio en GitHub (Settings → Deploy keys).

![Formulario de nuevo Cliente](../public/guia/cliente-nuevo.png)

![Formulario de nuevo Proyecto de tipo Docker Compose](../public/guia/proyecto-nuevo.png)

### Si algo falla

- **«El slug ya existe»**: hay otro Cliente con ese identificador; elige otro.
- **El deploy falla al clonar** («Permission denied (publickey)»): el repositorio es privado y
  el Proyecto no tiene credencial SSH, o su clave pública no está en GitHub.

## 3. Desplegar y seguir el deploy

Objetivo: poner en marcha el Proyecto con el último commit de su rama y seguir el proceso.

1. Abre el Proyecto y pulsa **Deploy** (arriba a la derecha).
2. El estado pasa a **deploying** y en **Resumen** aparece el log en vivo, dividido en fases:
   **Repositorio** (clonar o actualizar), **Checkout** (cambiar al commit), **Build y arranque**
   (construir las imágenes y levantar los contenedores) y **Red y proxy** (conectar la red del
   Cliente y Traefik).
3. Al terminar, el estado pasa a **running** y el deploy queda en la pestaña **Deploys** con su
   commit, su duración y su log completo («Ver output»). La última línea del log (⏱ Tiempos) dice
   cuánto tardó cada fase: si un deploy va lento, ahí se ve si es git, el build o el arranque.
4. Si un deploy se alarga o te has equivocado de rama, pulsa **Cancelar deploy** y confirma. El
   Proyecto vuelve al estado real de sus contenedores.
5. Un deploy que supera el tiempo máximo (Configuración → Deploys, 30 minutos por defecto) se
   cancela solo y se avisa por los canales de notificación.

![Historial de deploys con el log de un deploy desplegado](../public/guia/proyecto-deploys.png)

### Si algo falla

- **El deploy acaba en error**: abre su log en Deploys; las últimas líneas dicen qué falló (un
  script que no existe, una variable que falta, un error de compilación…). Corrige en el
  repositorio y vuelve a desplegar, o haz rollback (tarea 7).
- **Funciona pero el dominio no carga**: comprueba en Resumen el estado del certificado. Si pone
  «sin certificado» unos minutos después del deploy, el DNS del dominio no apunta a la VPS.

## 4. Activar el auto-deploy con el webhook de GitHub

Objetivo: que cada push a la rama del Proyecto lo despliegue solo.

> **Sin webhook también funciona.** Cada 2 minutos el Panel pregunta a GitHub por el último commit
> de la rama de cada Proyecto con **Auto-deploy** y, si hay uno nuevo, lo despliega con origen
> «sondeo». Basta con activar el interruptor del paso 4. El webhook solo hace falta si quieres que el
> deploy empiece al momento, y GitHub solo puede llamar al Panel si se llega a él desde Internet.
> Ver «Sin webhook: el sondeo» más abajo.

1. Ve a **Configuración → Webhook de GitHub** y copia los datos que muestra.
2. En GitHub, en el repositorio: **Settings → Webhooks → Add webhook**.
   - **Payload URL**: la que muestra el Panel (`https://<dominio del Panel>/api/webhooks/github`).
   - **Content type**: `application/json`.
   - **Secret**: el `GITHUB_WEBHOOK_SECRET` del `.env` de la VPS (pídelo a quien la administra),
     o el secreto propio del Proyecto (ver más abajo).
   - Eventos: **Just the push event**.
3. Guarda. GitHub envía un `ping`: en **Recent Deliveries** debe aparecer con respuesta 2xx.
4. En el Panel, abre el Proyecto y activa **Auto-deploy** en la tarjeta «Proyecto» del
   Resumen. Desde ese momento, cada push a su rama lanza un deploy con origen «webhook».

### Secreto propio del Proyecto

Con el secreto global, quien lo conozca puede desplegar cualquier Proyecto con Auto-deploy. Un
Proyecto con secreto propio solo se despliega con el suyo; el global deja de valer para él. La
Payload URL es la misma.

1. En la tarjeta «Proyecto» del Resumen, en **Secreto del webhook**, pulsa **Generar secreto
   propio** y cópialo con **Copiar**: el Panel no lo vuelve a mostrar.
2. En GitHub, en el webhook del repositorio: **Edit → Secret**, pégalo y guarda (**Update webhook**).
3. Comprueba en **Recent Deliveries → Redeliver** que responde 2xx. Desde que generas el secreto
   hasta que lo pegas en GitHub, los push no despliegan ese Proyecto.

Para **rotarlo** (por ejemplo, si se ha filtrado): **Regenerar**, confirmar y repetir los pasos 2
y 3; el anterior deja de valer al momento. **Quitar** vuelve al secreto global: pon otra vez el
`GITHUB_WEBHOOK_SECRET` en GitHub. Si varios Proyectos usan el mismo repositorio y cada uno tiene
su secreto, en GitHub hace falta un webhook por Proyecto, cada uno con su secreto.

![Datos del webhook de GitHub en Configuración](../public/guia/config-webhook.png)

![Resumen de un Proyecto con el interruptor de Auto-deploy](../public/guia/proyecto-resumen.png)

### Sin webhook: el sondeo

- El intervalo se cambia en **Configuración → Deploys** («Buscar commits nuevos cada»), entre 1 y
  60 minutos. Con 0 se desactiva y solo queda el webhook.
- Un repositorio privado necesita una **credencial SSH** asignada al Proyecto, la misma que usa el
  deploy.
- La primera comprobación tras activar el Auto-deploy, cambiar la rama o el repositorio solo
  apunta en qué commit está la rama: los commits anteriores no se despliegan solos.
- Un rollback se respeta: el sondeo solo despliega cuando llega un commit nuevo a la rama.
- Si el webhook también llega, el commit se despliega una sola vez.

### Si algo falla

- **En Recent Deliveries no aparece nada**: GitHub no ha llamado al Panel; revisa la Payload URL.
- **Aparece con error 401**: el secret no coincide con el de la VPS.
- **Llega pero no despliega**: el push no era a la rama del Proyecto, o el Auto-deploy está
  desactivado.
- **Con el sondeo no despliega**: espera al intervalo de Configuración → Deploys (2 minutos por
  defecto) y comprueba que el Auto-deploy está activo y que el Proyecto tiene la credencial SSH si
  el repositorio es privado.

## 5. Añadir variables de entorno

Objetivo: dar al Proyecto sus variables (claves de API, URL de la base de datos…).

1. Abre el Proyecto, pestaña **Variables**. Los valores se ven ocultos (`••••••••`): se guardan
   cifrados en la base de datos.
2. Pulsa **Editar variables**. Se abre un editor con todas las variables en formato `.env`, ya
   descifradas: una por línea, `CLAVE=valor`.
3. Añade, cambia o borra líneas. Para **importar un `.env`**, pega su contenido en el editor.
4. Guarda. Las variables que hayas quitado del editor se eliminan.
5. El interruptor **build** de cada variable la marca como de **build-time**: solo se usa al
   construir la imagen (por ejemplo, las `NEXT_PUBLIC_*` de Next.js) y no queda en el
   contenedor en marcha.
6. Los cambios se aplican en el **siguiente deploy**: despliega para que el Proyecto los vea.

![Variables de un Proyecto con los valores ocultos](../public/guia/proyecto-variables.png)

![Editor de variables en formato .env](../public/guia/proyecto-variables-editor.png)

### Si algo falla

- **«Valor inválido»**: un valor no puede contener saltos de línea.
- **La aplicación no ve la variable**: falta redesplegar, o la variable es de build-time y la
  aplicación la lee en ejecución.

## 6. Ver los logs de un contenedor

Objetivo: ver en tiempo real qué está haciendo la aplicación.

1. Abre el Proyecto, pestaña **Logs** (o el botón **Logs del contenedor**, que los abre en una
   ventana grande). El indicador **Live** muestra que llegan en tiempo real.
2. Si el Proyecto tiene varios Servicios (por ejemplo `app` y `db`), elige cuál ver en el
   selector que aparece.
3. Los botones **ALL / ERR / WARN / INFO / DEBUG** filtran por nivel cuando la aplicación
   escribe sus logs en JSON (por ejemplo, con Pino). Las líneas que no son JSON se ven siempre.
4. **TS** muestra u oculta la hora de cada línea; **Auto-scroll** sigue las líneas nuevas;
   **Limpiar buffer** vacía lo que ves (no borra nada del contenedor).

![Logs en vivo de un Proyecto](../public/guia/proyecto-logs.png)

### Si algo falla

- **«El proyecto no tiene contenedores en marcha»**: está parado; pulsa **Iniciar** o despliega.
- **No llega nada**: la aplicación no escribe en la salida estándar.

## 7. Hacer rollback

Objetivo: volver al último commit que funcionaba cuando un deploy sale mal.

1. Cuando un deploy falla, el Proyecto aparece en **Requiere atención** del Dashboard con el
   final de su log y el botón **Rollback a** seguido del commit (por ejemplo `Rollback a 5d1e9b4`), que redespliega el último commit
   desplegado correctamente.
2. También puedes elegir cualquier deploy anterior: en la pestaña **Deploys**, pulsa
   **Rollback** en el que quieras.
3. El rollback es un deploy más (origen «rollback»): se ve en el historial y se puede cancelar.
4. El código del repositorio no cambia. Si el siguiente push vuelve a traer el error y el
   Auto-deploy está activo, se volverá a desplegar: corrige el repositorio.

![Proyecto con el último deploy en error y el botón de rollback](../public/guia/proyecto-deploy-error.png)

### Si algo falla

- **No aparece el botón de rollback**: no hay ningún deploy anterior correcto de ese Proyecto.

## 8. Activar los backups

Objetivo: que el Panel haga una copia diaria cifrada de su base de datos y de la configuración
de Traefik fuera de la VPS.

1. Ve a **Configuración → Backups**, tarjeta **Destino**, y elige dónde guardar las copias:
   - **S3**: cualquier almacenamiento compatible (Backblaze B2, Cloudflare R2, Hetzner, AWS…).
     Rellena el endpoint (`https://…`), el bucket (créalo antes), el prefijo si quieres una
     carpeta, el access key ID y la secret key.
   - **SFTP**: un servidor tuyo. Rellena host, puerto, usuario, ruta absoluta y la credencial
     SSH (créala antes en Credenciales SSH y añade su clave pública al servidor).
   - **Local (en la VPS)**: sin campos; guarda las copias en la carpeta fija
     `/var/vicagr/backups` de la propia VPS (el administrador la crea al instalar). Es un
     sustituto mientras no haya un destino externo: si se pierde la VPS o su disco, se pierden
     también las copias. El Panel lo recuerda con un aviso ámbar y muestra el espacio libre.
2. Pulsa **Probar y guardar**. El Panel comprueba que llega al destino, genera la clave de
   cifrado y prepara el repositorio de copias.
3. Aparece el **kit de recuperación**: el repositorio y la clave. **Cópialo y guárdalo fuera de
   la VPS** (en un gestor de contraseñas), junto con la `ENCRYPTION_KEY` del `.env` de la VPS.
   Sin los dos, si se pierde la VPS no se puede recuperar nada. Marca «He guardado el kit fuera
   de la VPS» y pulsa **Continuar**. El Panel no vuelve a mostrar el kit.
4. En **Programación**, activa **Copia diaria** y elige la hora (hora de Madrid).
5. Pulsa **Hacer copia ahora** para comprobarlo: en el **Historial** aparece la copia «En curso»
   y, en unos segundos, «Correcta».

Cada copia guarda la base de datos del Panel (Proyectos, variables, usuarios, credenciales,
historial) y la configuración de Traefik con sus certificados, también los de cada servidor.
Se conservan 7 copias diarias, 4 semanales y 6 mensuales; puedes cambiarlo en **Programación**
(un 0 desactiva las semanales o las mensuales). Si una copia falla, se avisa por los canales de
notificación y en el Dashboard; también si a las 2 h de su hora la copia del día no ha empezado.

![Destino de backups SFTP antes de guardarlo](../public/guia/backups-destino.png)

![Kit de recuperación](../public/guia/backups-kit.png)

![Sección Backups con la copia diaria activa y el historial](../public/guia/backups-estado.png)

### Si algo falla

- **«El destino no responde (30 s)»**: el Panel no llega al destino. El motivo aparece detrás
  (credenciales incorrectas, bucket que no existe, host que no resuelve…).
- **«La clave no abre el repositorio existente»**: en ese destino ya hay copias cifradas con
  otra clave. Usa otro bucket o prefijo, o la clave del kit original.
- **Cambias de destino**: el Panel conserva la clave pero vuelve a mostrar el kit, porque el
  repositorio ha cambiado. Guarda el nuevo; las copias programadas esperan a que lo confirmes.

## 9. Restaurar una copia

Objetivo: devolver el Panel al estado de una copia, por ejemplo tras borrar algo por error.

1. En **Configuración → Backups → Copias disponibles** están las copias que hay en el destino,
   de la más reciente a la más antigua.
2. Pulsa **Restaurar** en la que quieras.
3. Lee el aviso: el Panel volverá a esa fecha (Proyectos, variables, usuarios, credenciales e
   historial de deploys) y se perderá lo hecho desde entonces. **Los contenedores en marcha no
   se tocan.**
4. Escribe `RESTAURAR` y confirma.
5. Antes de restaurar, el Panel hace una copia «Antes de restaurar»: si te arrepientes,
   restaura esa copia y vuelves al punto de partida.
6. La configuración de backups y su historial no retroceden: siguen como estaban.

![Copias disponibles en el destino](../public/guia/backups-copias.png)

![Aviso de restauración con la confirmación escrita](../public/guia/backups-restaurar.png)

### Si algo falla

- **La restauración acaba en error y la copia previa también**: el Panel no toca la base de
  datos si no ha podido hacer antes la copia previa. Revisa el destino.
- **Has perdido la VPS entera**: esto se hace sin el Panel; ver «Recuperar el Panel en otra
  VPS», en los anexos.

## 10. Copias y restauración de un Proyecto

Objetivo: que las bases de datos y las carpetas de datos de un Proyecto (la media subida por los
usuarios, los ficheros de una BD…) también se copien, y poder devolverlas a una fecha anterior.
Necesita el destino de la tarea 8.

1. Abre el Proyecto y entra en la pestaña **Backups**. Si todavía no hay destino, la pestaña lo
   dice y enlaza a Configuración → Backups.
2. Se necesita que el Proyecto tenga contenedores (aunque estén parados): despliégalo antes si
   nunca lo has hecho. El Panel los inspecciona y lista lo que encuentra como **Base de datos**
   (Postgres, PostGIS, Timescale, MySQL y MariaDB) o **Datos** (volúmenes con nombre del Proyecto y
   carpetas de su repositorio o de `.panel/` con escritura).
3. Desmarca lo que no quieras copiar (por ejemplo, ficheros que se regeneran). El interruptor
   **Incluir en la copia diaria** activa o desactiva el Proyecto entero.
4. La copia diaria del Proyecto se hace después de la del Panel, a la misma hora. Para probarlo,
   pulsa **Copia ahora**: mientras dura, el botón se sustituye por **Cancelar** (pide confirmar).
   La primera copia de una carpeta grande puede tardar horas; las siguientes solo suben lo que
   cambió. Hay un límite de 60 minutos por BD y de 12 horas por carpeta.
5. Las programadas siguen la retención de Configuración → Backups (7 diarias, 4 semanales y 6
   mensuales por defecto) por elemento; las manuales y las previas a restaurar, 30 días. Los
   Proyectos de otro servidor también se copian; restaurarlos desde el Panel llegará más
   adelante.

### Lo que nunca se copia

Aparece en la pestaña como **No se copia**, con el motivo. Es una decisión de seguridad: no se
copia nada que restaurar pudiera estropear.

- Carpetas fuera del repositorio del Proyecto y de `.panel/` (también las de otro Proyecto, o el
  propio repo entero).
- Carpetas con un enlace simbólico en la ruta, que no existen o que están dentro de `.git`.
- Volúmenes externos o de otro Proyecto, y volúmenes enlazados a una carpeta del servidor.
- Una carpeta que contiene los datos de una BD (los ficheros de Postgres o MySQL se copian con
  su dump, no a mano). Monta una subcarpeta si quieres copiarla.
- Si una carpeta de datos contiene a otra, solo se copia la exterior.

Las carpetas montadas en solo lectura, los ficheros sueltos y los volúmenes anónimos de una
imagen ni aparecen. Los datos de `.panel/` se copian, pero se restauran a mano (ver
`docs/recuperacion.md`), porque los comparten otros Proyectos del Cliente.

### Restaurar

1. En **Backups**, la lista de copias muestra fecha, origen (programada, manual o antes de
   restaurar) y tamaño. Pulsa **Restaurar** en la que quieras.
2. Marca qué elementos devolver (por defecto, todos los que se pueden). Un elemento que ya no se
   monta en el Proyecto, o que se copió a medias en esa copia, se rechaza.
3. Lee el aviso, escribe el nombre del Proyecto y confirma con **Restaurar**.
4. El Panel hace antes una copia «Antes de restaurar» de lo que va a sustituir; si falla, no
   toca nada. Después **para los Servicios** del Proyecto (salvo las BDs), sustituye los datos y
   las bases, y arranca de nuevo lo que estaba en marcha. El Proyecto aparece como
   «restaurando» y mientras tanto rechaza deploys (incluido el webhook de GitHub, que
   responde 409), Iniciar, Detener, Reiniciar y Eliminar.
5. Se puede **Cancelar** una restauración en curso, pero deja los Servicios parados, igual que
   un fallo.

### Si algo falla

- **Una restauración falla o se cancela**: los Servicios del Proyecto se quedan parados (los datos
  pueden estar a medias) y se avisa por los canales. Restaura otra vez, o la copia «Antes de
  restaurar», o termínala a mano con `docs/recuperacion.md` y pulsa **Iniciar**.
- **«El contenedor … está parado»**: una BD se copia con el contenedor en marcha; arráncalo.
- **No hay nada que copiar**: el Proyecto no tiene contenedores, o has desmarcado todo.
- **Ya hay una copia o restauración en curso**: solo corre una a la vez; espera o cancela.

### Eliminar un Proyecto y sus copias

Al eliminar un Proyecto, la casilla **Borrar también sus copias ahora** (desmarcada por defecto)
las olvida de inmediato. Si la dejas desmarcada, las copias se borran solas pasados 30 días. Si
hay una copia o restauración en curso, la eliminación se rechaza hasta que termine. **Lo que se
olvida no se puede recuperar**. Las copias de un Proyecto eliminado caducan siempre a los 30
días.

En un Proyecto que sigue existiendo, las de una carpeta que dejó de montarse también caducan a
los 30 días, salvo que el Proyecto tenga algo en «No se copia»: entonces no se caduca ninguna
copia suya, por si la causa es un fallo de detección.

# Parte II — Referencia por pantallas

## Dashboard

![Dashboard](../public/guia/dashboard.png)

- **Aviso de novedades**: aparece tras actualizar el Panel; enlaza a Novedades.
- **Requiere atención**: Proyectos con el último deploy en error (con el final del log, «Ver
  log del deploy» y «Rollback a» seguido del commit) y Proyectos desplegándose («Seguir en vivo»). También
  avisa si la última copia de seguridad falló o no hay ninguna correcta en 26 horas.
- **Contadores**: Proyectos totales, en marcha, parados y con error.
- **Últimos deploys**: los más recientes de todos los Proyectos, con commit, origen (manual,
  webhook, sondeo o rollback), resultado y hace cuánto.
- **Dónde está cada Proyecto**: si hay servidores dados de alta, «Requiere atención» y «Últimos
  deploys» marcan cada Proyecto con `local` (la máquina del Panel) o el nombre de su servidor, en
  rojo y con «!» si ese servidor no responde.
- **VPS**: estado de PostgreSQL, Docker, Traefik, los certificados (avisa de los que caducan
  pronto) y los backups, y la versión del Panel. Debajo, el uso de CPU, memoria y disco.

## Proyectos

![Lista de Proyectos por Cliente](../public/guia/proyectos.png)

- **Filtrar**: por nombre, dominio o repositorio, por estado (Todos, Error, Deploying,
  Running, Stopped) y, si hay servidores dados de alta, por servidor.
- Con servidores dados de alta, cada Proyecto lleva debajo de su nombre la etiqueta `local` o la
  de su servidor (también en la cabecera de su detalle).
- **Nuevo cliente**: abre el formulario de Cliente.
- Cada **Cliente** es una tarjeta con su red Docker y sus Proyectos. Botones: **+ Proyecto**,
  **Editar** (cambiar el nombre) y **Eliminar** (solo si no tiene Proyectos).
- Cada **fila** de Proyecto: estado, nombre (abre el detalle), tipo, dominio y si tiene
  certificado, último commit y último deploy. A la derecha: redesplegar, ver logs y abrir el
  dominio en otra pestaña. Si está desplegando, «Ver log».

## Detalle de un Proyecto

![Detalle de un Proyecto, pestaña Resumen](../public/guia/proyecto-resumen.png)

- **Cabecera**: estado, dominio (enlace), fijar en la barra lateral y las acciones **Logs del
  contenedor**, **Iniciar**, **Detener**, **Reiniciar** y **Deploy** (o **Cancelar deploy**
  mientras despliega).
- **Resumen**: el último deploy con su log, la tarjeta **Proyecto** (tipo, repositorio, rama,
  commit en producción, red, certificado, credencial SSH e interruptor de **Auto-deploy**) y los
  deploys recientes.
- **Deploys**: historial completo con su log y **Rollback** en cada uno.
- **Logs**: logs del contenedor en vivo (tarea 6).
- **Dominios**: los dominios del Proyecto. Cada uno puede llevar un path (`/api`), apuntar a
  un Servicio concreto del compose y a otro puerto, y redirigir `www` al dominio (o al revés).
  Las rutas que pasan por Cloudflare llevan marcada **Detrás de Cloudflare**: piden el
  certificado por DNS (o HTTP sin token) y la protección por IP y el límite de peticiones usan
  la IP real del visitante, no la de Cloudflare.
  Con **Solo desde Cloudflare** (activada por defecto en esas rutas) el dominio rechaza con 403
  lo que no llegue por los servidores de Cloudflare, p. ej. quien vaya directo a la IP de la VPS;
  la tabla lo indica con «Solo Cloudflare». Pide tener aplicados los rangos de Cloudflare en
  Configuración → Proxy.
  Muestra el estado del certificado, avisa si el Servicio no tiene contenedor y enseña el YAML
  que recibe Traefik. Los cambios se aplican al guardar; una ruta a un Servicio que no tenía
  ninguna funciona tras el siguiente deploy.
  En **Protección y cabeceras** cada ruta puede pedir usuario y contraseña, admitir solo
  ciertas IPs, limitar las peticiones por segundo de cada IP y el tamaño de las peticiones,
  añadir cabeceras de seguridad (HSTS, nosniff, iframes, Referrer-Policy) o propias, comprimir
  las respuestas y quitar el path antes de pasar la petición al Servicio. **Copiar protección
  de** trae la de otra ruta del Proyecto. Las contraseñas no se pueden consultar después: para
  cambiar una, escribe la nueva; si la dejas vacía, se mantiene.
- **Variables**: variables de entorno (tarea 5).
- **Volúmenes**: carpetas persistentes y su explorador.
- **Backups**: qué se copia del Proyecto (BDs y carpetas de datos), **Copia ahora**/**Cancelar**,
  las copias disponibles y **Restaurar** (tarea 10).
- **Compose**: el `docker-compose.yml` del Proyecto (solo en Proyectos Docker Compose).
- **Ajustes**: editar el Proyecto (rama, puerto, credencial SSH…) y la **Zona
  peligrosa**: **Eliminar proyecto** borra el Proyecto, sus contenedores y sus datos; pide
  confirmación en dos pasos y no se puede deshacer.

![Zona peligrosa de un Proyecto](../public/guia/proyecto-zona-peligrosa.png)

## Formulario de Proyecto

![Formulario de Proyecto de tipo Node.js](../public/guia/proyecto-tipo-nodejs.png)

Campos comunes: **Nombre**, **Tipo**, **Dominio** (solo al crear) y **Puerto del contenedor**.
Según el tipo:

- **Docker Compose**: el repositorio contiene un `docker-compose.yml`. El repositorio es opcional:
  sin él, el compose se escribe en la pestaña Compose del Proyecto.
- **Dockerfile**: el repositorio contiene un `Dockerfile`; indica su ruta si no está en la raíz.
  El Panel genera el compose.
- **Node.js**: un proyecto Node sin Dockerfile. Indica el comando de build y el de arranque (por
  defecto, los scripts `build` y `start` de su `package.json`). El Panel genera la imagen con
  Node 22.
- **Docker Image**: una imagen ya publicada (por ejemplo `ghost:5-alpine`). No necesita
  repositorio.

## Volúmenes y explorador de ficheros

![Volúmenes de un Proyecto](../public/guia/proyecto-volumenes.png)

- Un **volumen** es una carpeta de la VPS montada en el contenedor: lo que se guarda en ella
  sobrevive a los deploys. Se crea con un **nombre** y la **ruta dentro del contenedor** (por
  ejemplo `/app/uploads`) y se aplica en el siguiente deploy.
- **Explorar** abre el explorador de ficheros del volumen.

![Explorador de ficheros de un volumen](../public/guia/explorador-volumen.png)

- Navega por las carpetas (el enlace «Home» vuelve a la raíz), crea carpetas (**+ Carpeta**) y
  sube ficheros (**Subir** o arrastrándolos a la ventana).
- Selecciona ficheros para **descargarlos en un ZIP** o eliminarlos.

## Editor de compose

![Editor de compose de un Proyecto](../public/guia/proyecto-compose.png)

- Edita el `docker-compose.yml` del Proyecto con resaltado de YAML. Se usa en el siguiente
  deploy.
- **Recargar del repo** trae el compose del repositorio y ajusta las rutas de build para que
  funcionen desde el Panel.
- Los **Servicios** del compose aparecen en el selector de los logs.

## Configuración — Notificaciones

![Canales de notificación](../public/guia/config-notificaciones.png)

Avisos al terminar cada deploy, rollback o auto-deploy, y cuando falla una copia de seguridad.
Cada canal se activa con su casilla y muestra el resultado de su último envío.

- **Webhook**: una URL que recibe el aviso. Si es de Discord, de Slack o de ntfy (`ntfy.sh` o un
  servidor propio llamado `ntfy.<tu dominio>`, con el tema al final: `https://ntfy.sh/mis-avisos`),
  el mensaje sale con su formato.
- **Email**: servidor SMTP, puerto, usuario, contraseña, remitente y destinatario. **Enviar
  prueba** manda un correo para comprobarlo.
- **Telegram**: el token del bot y el chat ID. El token se guarda cifrado; vacío lo mantiene.

## Configuración — Deploys

![Tiempo máximo de deploy](../public/guia/config-deploys.png)

- **Tiempo máximo de deploy**: un deploy que lo supera se cancela solo y se notifica. Entre 5 y
  180 minutos; 0 lo desactiva.

## Configuración — Proxy

Ajustes de Traefik que valen para todos los Proyectos (los dominios y su protección van en la
pestaña Dominios de cada Proyecto):

- **IPs de confianza**: los proxies que haya delante de Traefik (por ejemplo los rangos de
  Cloudflare). Solo de ellos se aceptan las cabeceras `X-Forwarded-*`; vacío, Traefik es la
  entrada y pone él la IP real del visitante.
- **Timeouts** de lectura, escritura e inactividad, en segundos (0 = sin límite).
- **Nivel de log**, **TLS mínimo** (1.2 o 1.3) y **Access log** (una línea por petición; actívalo
  solo para depurar, con tráfico tapa los errores).
- **Cloudflare**: marca la casilla si algún dominio pasa por el proxy de Cloudflare (nube
  naranja): sus rangos (editables, con **Actualizar desde cloudflare.com**) pasan a ser de
  confianza. El **token de la API** (permiso Zone → DNS → Edit sobre las zonas) permite pedir los
  certificados por DNS; sin token se piden por HTTP. Se guarda cifrado y no se puede volver a
  ver: escribe otro para cambiarlo o marca **Quitar el token**. En Cloudflare, el modo SSL debe
  ser **Full (strict)**.

**Aplicar** reinicia Traefik: se cortan las conexiones unos segundos y el Panel puede no
responder mientras tanto; la página espera y muestra el resultado. Si Traefik no arranca con la
nueva configuración, se vuelve sola a la anterior y se enseña el motivo con el log de Traefik.
**Ver las últimas líneas del log de Traefik** ayuda a depurar.

Si aun así no se puede entrar al Panel, hay un **acceso de emergencia** que no pasa por Traefik:
`ssh -L 3000:localhost:3000 usuario@vps` y abre `http://localhost:3000`.

## Configuración — Backups

![Sección Backups](../public/guia/backups-estado.png)

- **Estado**: última copia (hace cuánto y si fue correcta, o el motivo del fallo), próxima copia
  y **Hacer copia ahora**.
- **Destino**: S3, SFTP o local (en la VPS) y sus datos; **Probar y guardar** (tarea 8).
- **Programación**: copia diaria y hora.
- **Historial**: cada copia y restauración (también las de Proyectos) con su fecha, origen (programada, manual o antes de
  restaurar), resultado y tamaño.
- **Copias disponibles**: las copias que hay en el destino y **Restaurar** (tarea 9).

## Configuración — Credenciales SSH

![Credenciales SSH](../public/guia/config-credenciales.png)

- Claves SSH para clonar repositorios privados y para el destino SFTP de los backups. La clave
  privada se guarda cifrada.
- Crea una credencial con su nombre, su clave pública y su clave privada; añade la pública al
  repositorio de GitHub (Deploy keys) o al servidor SFTP.

## Configuración — Webhook de GitHub

![Webhook de GitHub](../public/guia/config-webhook.png)

- Los datos para configurar el webhook en cada repositorio: Payload URL, content type y secret
  (tarea 4). El secreto propio de un Proyecto se genera en su ficha.

## Configuración — Sistema

![Información del sistema](../public/guia/config-sistema.png)

- Tu sesión, el entorno, el dominio del Panel, el socket de Docker y la carpeta de los
  repositorios. Solo informativo.

## Usuarios

![Usuarios del Panel](../public/guia/usuarios.png)

- Las personas que pueden entrar en el Panel: crear, editar, cambiar la contraseña y eliminar.
- Al cambiar la contraseña de un usuario o eliminarlo, se cierran al momento sus sesiones
  abiertas.
- Si el Panel tiene Pocket ID configurado, **Pocket ID** vincula el usuario con su cuenta: solo entra
  con Pocket ID quien esté vinculado. Quitar o cambiar el vínculo cierra sus sesiones al momento.

## Novedades

![Novedades](../public/guia/novedades.png)

- Qué ha cambiado en cada versión del Panel, de la más reciente a la más antigua.

# Anexos

## Glosario

- **Panel**: esta aplicación.
- **VPS**: el servidor donde corren el Panel y todos los Proyectos.
- **Cliente**: quien contrata los servicios. Tiene uno o más Proyectos y nunca entra en el
  Panel.
- **Proyecto**: una aplicación de un Cliente que se despliega en la VPS.
- **Servicio**: cada contenedor de un Proyecto (por ejemplo `app` y `db`).
- **Red de proyecto**: la red Docker de un Cliente (`cliente-<slug>-network`); aísla sus
  Proyectos de los de otros Clientes.
- **Deploy**: desplegar o redesplegar un Proyecto desde su repositorio.
- **Auto-deploy**: deploy automático al hacer push a la rama del Proyecto, por webhook o por
  sondeo.
- **Rollback**: redesplegar un commit anterior.
- **Proxy**: Traefik, que recibe las visitas y las envía al Proyecto de cada dominio.
- **Dominio**: el nombre con el que se visita un Proyecto.
- **Certificado**: el certificado SSL de un dominio, que Let's Encrypt emite y renueva solo.
- **Backup**: una copia de seguridad del Panel o de los datos de un Proyecto.
- **Kit de recuperación**: el repositorio y la clave de las copias; con él y la
  `ENCRYPTION_KEY` se recupera el Panel en otra VPS.
- **Restauración**: devolver el Panel, o las BDs y datos de un Proyecto, al estado de una copia.

## Estados y colores

| Estado      | Qué significa                                                 |
| ----------- | ------------------------------------------------------------- |
| `running`   | Los contenedores del Proyecto están en marcha.                |
| `stopped`   | El Proyecto está parado (nunca desplegado o detenido a mano). |
| `deploying` | Se está desplegando ahora mismo.                              |
| `error`     | El último deploy falló.                                       |

Resultados de un deploy: **éxito**, **error**, **cancelado** (a mano o por superar el tiempo
máximo) y **en curso**. Resultados de una copia o restauración: **Correcta**, **Error** y **En
curso**.

## Recuperar el Panel en otra VPS

Si se pierde la VPS, el Panel se reconstruye en otra a partir de las copias, sin necesidad del
Panel antiguo. Hace falta:

- el **kit de recuperación** (repositorio y clave),
- las credenciales del destino (la cuenta de S3 o el acceso SFTP),
- la **`ENCRYPTION_KEY`** del `.env` original.

El procedimiento paso a paso está en `docs/recuperacion.md` del repositorio: preparar la VPS,
descargar la última copia con restic, restaurar la base de datos y la configuración de Traefik,
arrancar el Panel, redesplegar cada Proyecto y recuperar sus BDs y datos.
