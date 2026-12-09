# Producción — instalar, actualizar y configurar el Panel en la VPS

Guía única para el Panel en una VPS: **instalarlo desde cero** (§ A), **actualizarlo** a una
versión nueva (§ B, con los pasos concretos de cada versión), **configurar Cloudflare** (§ C), el
**acceso de emergencia** (§ D), **problemas frecuentes** (§ E), **instalar Pocket ID y entrar con
él** (§ F) y **desplegar en otros VPS** (§ G). Para reconstruir el Panel desde
una copia de seguridad en otra VPS: `docs/recuperacion.md`.

Los comandos se ejecutan en la VPS como `root` salvo que se diga otra cosa. El repositorio vive
en `/opt/vicagr-panel` y los datos persistentes en `/var/vicagr`.

---

## A. Instalación desde cero

### A1. Conectarse a la VPS

```bash
ssh root@<IP_DE_TU_VPS>
```

### A2. Instalar Docker y git

```bash
apt update && apt upgrade -y
curl -fsSL https://get.docker.com | sh
apt install -y git

# Verificar
docker --version
docker compose version
```

### A3. Firewall

En el firewall del proveedor (Hetzner Cloud Firewall u otro), reglas **Inbound**:

| Puerto | Protocolo | Para qué                                      |
| ------ | --------- | --------------------------------------------- |
| 22     | TCP       | SSH (y el acceso de emergencia al Panel, § D) |
| 80     | TCP       | HTTP → HTTPS y validación de Let's Encrypt    |
| 443    | TCP       | HTTPS                                         |

> Sin el 22 pierdes el SSH. Sin el 80 y el 443 Let's Encrypt no emite certificados. **No abras
> el 3000**: el Panel solo lo publica en `127.0.0.1` y se usa por túnel SSH.

### A4. Directorios persistentes

```bash
mkdir -p /var/vicagr/traefik/dynamic /var/vicagr/traefik/static /var/vicagr/repos /var/vicagr/backups
# El Panel corre como uid 1001 y escribe en todas
chown -R 1001:1001 /var/vicagr
```

- `traefik/dynamic`: la configuración de los dominios de cada Proyecto, que genera el Panel.
- `traefik/static`: el `traefik.yml` de Traefik y el token de Cloudflare, que también genera el
  Panel (Configuración → Proxy). Si no existe al arrancar, Docker lo crea como `root` y el Panel
  no puede escribir en él.
- `repos`: los repositorios clonados para los deploys.
- Los certificados de Let's Encrypt van en el volumen Docker `letsencrypt`, no en el host.

### A5. Clonar el repositorio

```bash
git clone git@github.com:juveniltri/vicagr-panel.git /opt/vicagr-panel
cd /opt/vicagr-panel
git checkout master
```

> Si la VPS no tiene clave SSH con acceso al repositorio, usa HTTPS con un token:
> `https://<TOKEN>@github.com/juveniltri/vicagr-panel.git`

### A6. DNS

En el gestor de DNS del dominio, crea un registro **A** para el Panel apuntando a la VPS:

```text
panel.tudominio.com   A   <IP_DE_TU_VPS>
```

Para los dominios de los Clientes, un registro por subdominio (o un comodín `*.tudominio.com`).

> **Si el DNS está en Cloudflare**: el registro del **Panel** tiene que ir en gris (**DNS only**),
> nunca con la nube naranja; su certificado se pide por TLS y detrás del proxy de Cloudflare no se
> puede renovar. Los dominios de Clientes que quieras detrás de Cloudflare se configuran en § C.

Comprueba que resuelve antes de seguir (si no, Let's Encrypt falla):

```bash
dig +short panel.tudominio.com
# Debe devolver la IP de la VPS
```

### A7. Variables de entorno

```bash
cp .env.production.example .env
nano .env
```

Genera los secretos:

```bash
openssl rand -base64 32          # NEXTAUTH_SECRET
openssl rand -hex 32             # GITHUB_WEBHOOK_SECRET
openssl rand -hex 32             # ENCRYPTION_KEY (64 caracteres hex)
getent group docker | cut -d: -f3   # DOCKER_GID
```

El `.env` final:

```env
DB_PASSWORD=<contraseña-segura>
DATABASE_URL=postgresql://vicagr:<DB_PASSWORD>@db:5432/vicagr
NEXTAUTH_SECRET=<openssl base64>
NEXTAUTH_URL=https://panel.tudominio.com
PANEL_DOMAIN=panel.tudominio.com
ACME_EMAIL=tu@email.com
GITHUB_WEBHOOK_SECRET=<openssl hex>
ENCRYPTION_KEY=<64 caracteres hex>
DOCKER_GID=<getent>
# Versión del Panel publicada en GHCR (§ A8); vacía = se construye en la VPS
PANEL_VERSION=3.2.0
# Opcional: errores del servidor a Sentry
SENTRY_DSN=
```

> Guarda una copia de la **`ENCRYPTION_KEY`** fuera de la VPS (gestor de contraseñas): cifra las
> variables, credenciales SSH, contraseñas de los canales, el token de Cloudflare y la clave de
> los backups. Sin ella no se puede recuperar nada.

### A8. Arrancar

Cada versión publica la imagen del Panel en GitHub Container Registry
(`ghcr.io/juveniltri/vicagr-panel:<versión>`, privada), así que la VPS no la construye. Una sola
vez por VPS, inicia sesión en el registro con un token de solo lectura: en GitHub, **Settings →
Developer settings → Personal access tokens → Tokens (classic)**, con solo el permiso
`read:packages` y sin caducidad (o apunta cuándo caduca).

```bash
docker login ghcr.io -u <usuario de GitHub>     # pega el token como contraseña
git checkout v3.2.0                              # el mismo tag que PANEL_VERSION
docker compose pull panel
docker compose up -d
```

Sin acceso al registro (o con `PANEL_VERSION` vacía), la VPS la construye como antes:
`docker compose up -d --build`.

Orden: PostgreSQL → Panel (migraciones al arrancar) y Traefik. Al primer arranque el Panel
escribe `traefik/static/traefik.yml` y reinicia Traefik; en el log del Panel aparece «Faltaba el
traefik.yml estático: escrito con la configuración guardada». Hasta ese momento Traefik solo
escucha en el puerto 80, así que los primeros segundos el Panel puede no responder por HTTPS.

```bash
docker compose logs -f panel        # migraciones y arranque
docker logs -f traefik              # certificados: busca errores de "acme"
```

### A9. Comprobar

```bash
docker compose ps                                   # traefik, vicagr-db, vicagr-panel: Up
curl https://panel.tudominio.com/api/health         # {"status":"ok",...}
ls /var/vicagr/traefik/static                      # traefik.yml
```

Si `/api/health` no responde tras 2 minutos, ve a § E.

### A10. Crear el primer usuario

El Panel no tiene registro público. Genera el hash de la contraseña **dentro del contenedor del
Panel** (el host no tiene Node):

```bash
docker compose exec panel node -e "require('bcryptjs').hash('TU_CONTRASEÑA', 12).then(console.log)"
docker compose exec db psql -U vicagr -d vicagr
```

```sql
INSERT INTO "User" (id, email, "passwordHash", nombre)
VALUES (gen_random_uuid()::text, 'tu@email.com', '<hash>', 'Tu nombre');
\q
```

Entra en `https://panel.tudominio.com`. El resto de usuarios se crean desde **Usuarios**.

### A11. Webhook de GitHub (auto-deploy)

En cada repositorio: **Settings → Webhooks → Add webhook**.

| Campo        | Valor                                             |
| ------------ | ------------------------------------------------- |
| Payload URL  | `https://panel.tudominio.com/api/webhooks/github` |
| Content type | `application/json`                                |
| Secret       | el `GITHUB_WEBHOOK_SECRET` del `.env`             |
| Events       | `Just the push event`                             |

Configuración → Webhook de GitHub del Panel muestra estos datos para copiarlos.

Si GitHub no puede llegar al Panel (por ejemplo, un Panel en casa detrás de NAT), no hace falta el
webhook: el Panel consulta cada 2 minutos la rama de los Proyectos con Auto-deploy con
`git ls-remote` (saliente, con la credencial SSH del Proyecto) y despliega los commits nuevos con
origen «sondeo». El intervalo está en Configuración → Deploys; 0 lo desactiva. Con los dos, cada
commit se despliega una vez.

### A12. Backups

En **Configuración → Backups**:

1. Destino: S3 compatible (Backblaze B2, Cloudflare R2, Hetzner…), SFTP con una credencial SSH
   del Panel, o **Local (en la VPS)** si aún no tienes un destino externo. Pulsa **Probar y
   guardar**.

   El destino local guarda el repositorio en `/var/vicagr/backups/restic` (carpeta fija, la crea
   y da permisos el § A4; el `docker-compose.yml` la monta en el Panel). Si la VPS o su disco se
   pierden, las copias se pierden con ella: monta ahí un volumen o disco aparte del proveedor
   (`/var/vicagr/backups` como punto de montaje) y pasa a S3/SFTP en cuanto puedas.

2. Guarda el **kit de recuperación** que aparece **y** la `ENCRYPTION_KEY` fuera de la VPS.
   Confirma en el Panel que los has guardado.
3. Activa la copia diaria y elige la hora (Europe/Madrid). Al día siguiente, comprueba en el
   Historial que salió bien. Si a las 2 h de esa hora la copia del día no ha empezado (por
   ejemplo, kit sin confirmar tras cambiar de destino), llega un aviso por los canales de
   notificación.
4. Retención: por defecto se conservan 7 diarias, 4 semanales y 6 mensuales de las copias
   programadas (la última de cada día, semana y mes). Cámbialo en **Programación**; un 0 en
   semanales o mensuales las desactiva. Las manuales y las previas a restaurar duran 30 días.

#### Recoger las copias desde otra máquina (NAS)

Con destino local, otra máquina (un NAS en casa) puede llevarse una copia del repositorio con
`rsync`, solo con permiso de lectura y sin `777`. En la VPS, una vez:

```bash
groupadd -g 1500 vicagr-copias                  # otro gid: ponlo en BACKUPS_GID del .env
chown 1001:vicagr-copias /var/vicagr/backups
chmod 2750 /var/vicagr/backups                  # setgid: lo nuevo hereda el grupo
chgrp -R vicagr-copias /var/vicagr/backups      # lo que ya hubiera
useradd -m -s /bin/sh -G vicagr-copias copias   # sin contraseña: solo entra con su clave
apt-get install -y rsync                        # trae rrsync
docker compose up -d                            # el Panel entra en el grupo (group_add)
```

En `~copias/.ssh/authorized_keys`, la clave pública del NAS limitada a leer esa carpeta:

```text
restrict,command="rrsync -ro /var/vicagr/backups" ssh-ed25519 AAAA… nas
```

El Panel da lectura al grupo al repositorio en la siguiente copia (`restic` hace lo mismo con lo
que escribe después: ficheros `0440`, carpetas `0750`). Desde el NAS:

```bash
rsync -a copias@<vps>:/ /volume1/copias/vicagr/
```

Antes, trae y lee `estado.json` (`rsync copias@<vps>:/estado.json /tmp/`): si `copiaEnCurso` es `true`,
espera, porque una poda a medias deja el repositorio incompleto. Trae también, por Proyecto y
del Panel, la última copia correcta, el último intento y su resultado. Tras cada recogida, en el
NAS: `restic -r /volume1/copias/vicagr/restic check` con la clave del kit.

### A13. Proxy

**Configuración → Proxy** viene con los valores de siempre de Traefik y no hace falta tocarla. Solo
si los dominios pasan por un proxy delante de Traefik (Cloudflare: § C) o para depurar (nivel de
log, access log). Cada vez que se aplica, Traefik se reinicia unos segundos; si no arranca con la
nueva configuración, el Panel vuelve solo a la anterior.

### A14. Probar el acceso de emergencia

Haz la prueba de § D una vez, para tenerla comprobada antes de necesitarla.

---

## B. Actualizar a una versión nueva

### B1. Procedimiento general

1. Lee en `CHANGELOG.md` el apartado **Al actualizar** de cada versión que vayas a saltar, y los
   pasos específicos de abajo (§ B3…). Si hay pasos «antes de actualizar», hazlos primero.
2. Copia de seguridad de la BD justo antes (además de los backups diarios):

   ```bash
   cd /opt/vicagr-panel
   docker compose exec -T db pg_dump -U vicagr -Fc vicagr > ~/vicagr-$(date +%F).dump
   ```

3. Pon en el `.env` la versión nueva (`PANEL_VERSION=X.Y.Z`), pasa el código al mismo tag y
   levanta el **stack completo** con la imagen publicada:

   ```bash
   git fetch --tags
   git checkout vX.Y.Z
   docker compose pull panel
   docker compose up -d
   ```

   El `pull` descarga la imagen sin tocar el Panel en marcha: si falla, no ha cambiado nada.
   Sin registro (`PANEL_VERSION` vacía): `git checkout master && git pull && docker compose up -d --build`.

4. Comprueba: `docker compose ps`, `curl https://panel.tudominio.com/api/health` y que los
   dominios de los Proyectos abren. En el Panel, **Novedades** muestra la versión nueva.

> Haz primero la actualización en la **VPS de desarrollo** y después en producción, siguiendo
> exactamente los mismos pasos.

### B2. Volver atrás si algo sale mal

Las migraciones no se deshacen solas: hay que restaurar la copia de B1.2 con el Panel parado y
arrancar después la versión anterior (por ejemplo `3.2.0`). Pon `PANEL_VERSION=3.2.0` en el `.env` y:

```bash
cd /opt/vicagr-panel
docker compose stop panel
docker compose exec -T db pg_restore -U vicagr -d vicagr --clean --if-exists < ~/vicagr-<fecha>.dump
git checkout v3.2.0
docker compose pull panel     # suele estar ya en la VPS: es la que corría antes
docker compose up -d
```

Las versiones anteriores a la 3.2.0 no tienen imagen publicada: para volver a una de ellas, deja
`PANEL_VERSION` vacía y usa `docker compose up -d --build`.

Los Proyectos redesplegados con la versión nueva siguen funcionando; vuelve a desplegarlos si
algo de su configuración depende de la versión anterior.

### B1d. A la 3.3.0 (servidores remotos, copias y deploys más rápidos)

No hay variables nuevas obligatorias. Sigue § B1 con `PANEL_VERSION=3.3.0`; además:

- Hay migraciones (se aplican solas al arrancar).
- `docker compose up -d` pasa Traefik a la v3.8.1 y lo reinicia: los dominios de la VPS dejan de
  responder unos segundos. Hazlo en un momento tranquilo y comprueba después que los certificados
  siguen en verde en el Dashboard.
- Retención: las copias programadas pasan a conservar también 6 mensuales (el repositorio crece
  algo; ajústalo en Configuración → Backups) y, en la primera copia nocturna, se borran las
  manuales y previas a restaurar de más de 30 días. Si alguna debe conservarse, sácala antes del
  repositorio con `restic dump` (`docs/recuperacion.md`).
- Los Proyectos se construyen con BuildKit (la imagen trae `buildx`). El primer deploy de cada
  Proyecto Node.js tarda lo de siempre; los siguientes reutilizan `npm ci` si no cambia
  `package.json`. El log acaba con la línea `⏱ Tiempos`.
- Opcional: recoger las copias locales desde otra máquina, § A12 «Recoger las copias desde otra
  máquina». `BACKUPS_GID` solo hace falta si el grupo `vicagr-copias` no tiene el gid 1500; si ese
  grupo no existe, el `group_add` no hace nada.
- Opcional: servidores remotos, § G. Los servidores ya preparados con un Panel de desarrollo
  siguen con su versión de Traefik hasta que se pulse otra vez **Preparar servidor**.

### B1c. A la 3.2.0 (imagen publicada, CSP estricta y secreto de webhook por Proyecto)

Hay una migración (se aplica sola al arrancar) y una variable nueva. Desde esta versión la VPS
descarga la imagen en vez de construirla:

1. Una sola vez: `docker login ghcr.io` con un token `read:packages` (§ A8).
2. Añade `PANEL_VERSION=3.2.0` al `.env`.
3. § B1 a partir del paso 2.

Tras la primera publicación, comprueba en GitHub (**Packages → vicagr-panel → Package
settings**) que la visibilidad es **Private**. Si el `docker login` o el `pull` fallan, la
actualización de siempre sigue valiendo (`PANEL_VERSION` vacía y `up -d --build`).

### B1b. A la 3.1.0 (variables, volúmenes y gestor de ficheros)

Sin migración ni variables nuevas: `git pull && docker compose up -d --build`.

Antes de redesplegar los Proyectos, revisa sus variables en el Panel:

- Desde esta versión el valor llega al contenedor **tal cual está escrito**. Si alguna variable
  referenciaba a otra (`postgres://${USUARIO}:${CLAVE}@db`) o llevaba `$$` para escapar un `$`,
  escribe el valor final: ya no se sustituye ni se reduce.
- Las referencias `${VARIABLE}` escritas en el propio `docker-compose.yml` siguen funcionando.

Después, redespliega los Proyectos cuyas variables contengan `$`, `#`, comillas o espacios. Los
Proyectos de compose pegado dejan de usar `/var/vicagr/repos/<cliente>/.panel/.env`: el Panel lo
borra en el primer deploy y cada Proyecto pasa a `<proyecto>.env` en esa misma carpeta.

**Antes de actualizar, si el Panel tiene Pocket ID configurado** (`OIDC_ISSUER` en el `.env`): desde
esta versión la contraseña solo entra por el acceso de emergencia. Comprueba que cada persona tiene su
cuenta vinculada en Usuarios → Pocket ID y haz la prueba de § D. Si Pocket ID cae, se entra con
`ssh -L 3000:localhost:3000 <vps>` y `http://localhost:3000`, con usuario y contraseña.

Comprueba después de actualizar:

- **`/api/health`**: con `curl` devuelve ya solo `{"status":"ok"}` (o `degraded` con un 503). Los
  cuatro checks y la versión se ven en el Dashboard → Estado del VPS, o abriendo `/api/health` en el
  navegador con la sesión iniciada.
- **Git por SSH**: si GitHub (u otro servidor) cambia su clave, el deploy falla con «host key
  verification failed». Tras confirmar que el cambio es legítimo, borra en la VPS
  `/var/vicagr/repos/.git-known_hosts` y redespliega.

- **Login con Pocket ID**: la cookie de sesión es ahora `SameSite=Strict`. Entra una vez con Pocket ID
  y confirma que acabas en el Dashboard (se ve un instante la pantalla de login). Si se queda en el
  login, entra con contraseña y avisa: el acceso de emergencia de § D sigue funcionando.
- **Avisos de caída**: con algún canal configurado en Configuración → Notificaciones, para un
  contenedor de prueba con `docker kill <contenedor>` (o deja que falle) y confirma que en unos dos
  minutos llega «Proyecto caído» y, al volver, «Proyecto recuperado».
- **Vigilante externo** (recomendado): si cae el Panel, Traefik o la VPS entera, solo puede avisar
  alguien de fuera.
  1. En [healthchecks.io](https://healthchecks.io) crea un check con periodo de 1 minuto y gracia de
     5, y configura allí a quién avisa (email, Telegram…).
  2. Añade su URL al `.env` de la VPS: `LATIDO_URL=https://hc-ping.com/<id>` y levanta el stack
     (`docker compose up -d`). El Panel la llama cada minuto mientras `/api/health` está en verde;
     si deja de hacerlo, healthchecks.io avisa. Vacía o ausente, no se envía nada.
  3. Para los dominios de los clientes, añade un monitor HTTP por dominio en un servicio como
     UptimeRobot o Better Stack: comprueban desde fuera que la web responde y que el certificado no
     caduca.
- **Alerta de disco**: al llegar al 85 % de ocupación llega «Disco casi lleno» por los canales de
  notificación, y «Disco recuperado» al bajar del 80 %.
- **Límites de recursos**: cada Proyecto de tipo Dockerfile, Node.js o imagen queda con 1 GB de memoria
  y 1 CPU al redesplegar. Mira antes cuánto usa hoy cada uno (`docker stats --no-stream`) y sube el
  límite en Ajustes → Editar a los que lo necesiten (una base de datos, un WordPress con mucho
  tráfico).
- **Proyectos Node.js**: tras redesplegar se ejecutan con el usuario `node` (uid 1000) y el Panel
  cambia el propietario de sus volúmenes a ese usuario la primera vez. Comprueba antes que el
  «Puerto del contenedor» es el puerto real de la app: el deploy espera a que escuche en él y falla
  a los 3 minutos si no lo hace. Si una app necesita root (instala paquetes al arrancar, por
  ejemplo), pásala al tipo Dockerfile con su propio Dockerfile.
- **Eliminar un Proyecto** borra ahora sus contenedores. Sus datos se conservan salvo que marques
  «Borrar también sus datos de la VPS»; esa casilla borra la carpeta del Proyecto y sus volúmenes de
  Docker y no se puede deshacer.
- **Reinicio automático**: redespliega los Proyectos de tipo Dockerfile, Node.js e imagen; hasta
  entonces no vuelven a arrancar solos tras reiniciar la VPS.
- **Volúmenes**: un volumen vacío se rellena en el siguiente deploy con lo que el contenedor tenía en
  esa ruta. El Panel usa para ello la imagen `busybox:1.37.0`, la misma que los backups de Proyectos.

### B1a. Renombrado `vicalba` → `vicagr` (versión 3.0.0)

Cambian `/var/vicalba` → `/var/vicagr`, la red `vicalba-net` → `vicagr-net`, los contenedores
`vicalba-db` y `vicalba-panel` → `vicagr-db` y `vicagr-panel`, la BD y el usuario `vicalba` → `vicagr`,
el proyecto de compose (`vicalba-app` → `vicagr`, con él los volúmenes `vicagr_db-data` y
`vicagr_letsencrypt`) y el host de restic (`vicalba-panel` → `vicagr-panel`). Docker no renombra redes
ni volúmenes: se crean nuevos y se copian los datos. **Hazlo con el stack parado**: los dominios de
todos los Proyectos dejan de responder unos minutos.

Parte de una VPS ya en la 2.5.0, con el checkout aún en `/opt/vicalba-app`, un backup manual
reciente y ningún deploy en curso. Antes, el volcado de la BD fuera de Docker:

```bash
cd /opt/vicalba-app
docker exec vicalba-db pg_dump -U vicalba -Fc vicalba > ~/panel-db-rename.dump && ls -lh ~/panel-db-rename.dump
```

1. **Parar, mover y preparar** (se para con el compose viejo, y solo después se cambia de rama):

   ```bash
   docker compose down                      # sin -v: no borra volúmenes
   mv /var/vicalba /var/vicagr
   git fetch --tags && git checkout master && git pull
   docker compose build
   docker compose up --no-start             # crea red y volúmenes nuevos, sin arrancar
   ```

2. **Certificados** al volumen nuevo (conserva el `600` de `acme.json`, y no pide certificados nuevos):

   ```bash
   docker run --rm -v vicalba-app_letsencrypt:/from:ro -v vicagr_letsencrypt:/to alpine sh -c 'cp -a /from/. /to/'
   ```

3. **`.env`**: copia y reemplazo de `vicalba` por `vicagr` (afecta a `DATABASE_URL`: usuario, base
   y host `vicagr-db`; la contraseña no cambia):

   ```bash
   cp -p .env ~/env-antes-rename
   sed -i 's/vicalba/vicagr/g' .env
   ```

4. **Config estática de Traefik** (apunta a la red vieja; `.prev` es la copia que restaura «Aplicar»
   si falla):

   ```bash
   sed -i 's/vicalba-net/vicagr-net/g; s/generado por vicalba-panel/generado por vicagr-panel/' \
     /var/vicagr/traefik/static/traefik.yml /var/vicagr/traefik/static/traefik.yml.prev
   ```

5. **BD nueva y restaurar el volcado**, y después el resto:

   ```bash
   docker compose up -d db
   until [ "$(docker inspect -f '{{.State.Health.Status}}' vicagr-db)" = healthy ]; do sleep 2; done
   docker exec -i vicagr-db pg_restore -U vicagr -d vicagr --no-owner --no-acl < ~/panel-db-rename.dump
   docker compose up -d
   ```

6. **Redeployar cada Proyecto desde el Panel**: sus contenedores guardan las rutas de bind mount con
   `/var/vicalba`, y un reinicio del servidor los dejaría sin arrancar hasta recrearlos.

**Comprobaciones:** `curl https://panel.tudominio.com/api/health` con los cuatro checks en `ok`;
login; los dominios de los Proyectos abren tras redeployar; Configuración → Proxy sin avisos; y una
copia de Backups manual termina bien.

**Volver atrás** (solo hasta el paso 5; los volúmenes viejos `vicalba-app_*` no se tocan):

```bash
docker compose down
mv /var/vicagr /var/vicalba
cp -p ~/env-antes-rename .env
git checkout v2.5.0
docker compose up -d --build
```

**Después, y no antes de unos días de uso:**

- Borrar los volúmenes y el volcado viejos: `docker volume rm vicalba-app_db-data vicalba-app_letsencrypt`
  y `rm ~/panel-db-rename.dump ~/env-antes-rename` (el `.env` copiado guarda las contraseñas).
- Renombrar el checkout (`mv /opt/vicalba-app /opt/vicagr-panel`); el proyecto de compose es
  `vicagr` y los volúmenes no cambian. Si se renombra también el repositorio de GitHub:
  `git remote set-url origin <url nueva>` y revisar el webhook y las protecciones de rama.
- **Backups:** las copias de antes del renombrado siguen en el repositorio con el host
  `vicalba-panel`. Mientras no se unifiquen, la retención las trata como otro grupo y no caducan.
  Pendiente de probar en la VPS de desarrollo: `restic rewrite --new-host vicagr-panel --forget`
  con el kit de recuperación, con el Panel sin hacer copias.

> El resto de la guía está escrito con los nombres nuevos (`vicagr-*`). En una VPS que aún no se
> ha migrado, sustituye `vicagr` por `vicalba` en los comandos de § B2a…B6; y una VPS ya migrada
> solo puede volver a una versión anterior deshaciendo antes este procedimiento, como indica
> «Volver atrás».

### B2a. A la 2.5.0 (login con Pocket ID y fuentes locales)

Si la VPS está en la **2.3.x** o anterior, haz antes § B2b, y también § B3 y § B4 si le corresponden:
sus pasos «antes de actualizar» no se aplican solos.

**Actualizar:** § B1. La migración añade una columna a los usuarios y se aplica sola al arrancar.
No hace falta ninguna variable nueva: sin `OIDC_*`, el Panel sigue entrando solo con contraseña.

**Activar Pocket ID (opcional):** § F. Si ya está instalado, basta con § F7 en este Panel.

**Comprobaciones:**

1. `curl https://panel.tudominio.com/api/health` da `"version":"2.5.0"`.
2. El login con contraseña sigue funcionando y las fuentes se ven igual que antes.

### B2b. A la 2.4.0 (backups de Proyectos y «Solo desde Cloudflare»)

(Su número es B2b para no renumerar los apartados que citan otras notas y versiones.) Si la VPS
está en la **2.1.x** o anterior, haz también § B3 y § B4 (en ese orden); si está en la **2.2.x**,
solo § B3.

**Actualizar:** § B1. Las migraciones se aplican solas al arrancar el Panel; no hay variables
nuevas en el `.env`. Para el destino **Local (en la VPS)** (opcional) crea antes la carpeta
(`mkdir -p /var/vicagr/backups && chown 1001:1001 /var/vicagr/backups`) y levanta el stack
completo con `docker compose up -d` para que el Panel tenga el montaje nuevo (§ B1 ya lo hace).

**Qué esperar:**

- La **primera copia diaria** copia **todos** los Proyectos con contenedores (cada «Copia ahora»
  copia solo su Proyecto): dump de sus BDs Postgres y MySQL/MariaDB y `tar` de sus volúmenes y carpetas de
  datos. Puede tardar horas con medias grandes y ocupa tanto como esos datos, comprimidos y
  deduplicados, en el destino: comprueba antes que hay espacio. Las siguientes solo suben lo que
  cambia. Entre tanto, el Panel sigue funcionando; una operación a la vez (cancelable desde
  Configuración → Backups o desde el Proyecto).
- Se descarga la imagen `busybox:1.37.0` la primera vez que se copia una carpeta de datos.
- Cada Proyecto empieza con la copia diaria activada; desmárcala en su pestaña **Backups** donde
  no la quieras, y desmarca los elementos que se regeneran.

**Comprobaciones:**

1. Al día siguiente, Configuración → Backups → Historial: la copia del Panel y las de cada
   Proyecto en «Correcta».
2. En cada Proyecto, pestaña **Backups**: revisa qué lista como «No se copia» y por qué.
3. Recomendado: restaurar un Proyecto de pruebas desde su pestaña, y un simulacro de
   `docs/recuperacion.md` («Datos de un Proyecto») en una VPS de usar y tirar.

**«Solo desde Cloudflare»:** las rutas que ya estén detrás de Cloudflare quedan **sin** la opción
(la migración la deja desactivada, así que nada cambia solo). Para activarla en una ruta hacen
falta los rangos de Cloudflare aplicados (§ C2); los pasos y la comprobación están en § C3 y § C6.

### B3. A la 2.3.0 (Proxy y servicios)

Si la VPS está en la **2.1.x**, haz también § B4 (2.2.0) después de esta actualización: las
migraciones de las dos versiones se aplican juntas sin problema.

**Antes de actualizar:**

```bash
mkdir -p /var/vicagr/traefik/static
chown 1001:1001 /var/vicagr/traefik/static
```

**Actualizar:** § B1, con el stack completo (`docker compose up -d --build`): cambian la imagen
de Traefik (fijada a v3.7.15), su `command`, sus volúmenes y el puerto local del Panel.

**Qué esperar al arrancar:**

- Las migraciones convierten el dominio de cada Proyecto en su primer dominio de la pestaña
  **Dominios**.
- El Panel escribe `traefik/static/traefik.yml` y reinicia Traefik (unos segundos sin HTTPS).
- Los ficheros de `traefik/dynamic` se renombran a `<cliente>_<proyecto>.yml`.

**Comprobaciones:**

```bash
docker compose ps
docker compose logs panel | grep -iE "traefik|proxy"   # «Faltaba el traefik.yml estático…»
curl https://panel.tudominio.com/api/health            # {"status":"ok",...}
ls /var/vicagr/traefik/static     # traefik.yml
ls /var/vicagr/traefik/dynamic    # <cliente>_<proyecto>.yml y _proxy.yml; ningún <proyecto>.yml suelto
```

En el Panel:

1. Abre cada Proyecto con dominio → pestaña **Dominios**: su dominio aparece con «SSL activo».
2. Abre los dominios de los Clientes en el navegador.

**Redesplegar los Proyectos Dockerfile, Node.js e imagen** (botón **Deploy** de cada uno):

- dejan de publicar su puerto en la VPS: después solo responden por su dominio (si alguien
  entraba por `http://IP:puerto`, deja de funcionar, que es lo buscado);
- los de tipo imagen pasan a conectarse a la red del Cliente.

**Acceso de emergencia:** haz la prueba de § D.

**Cloudflare:** el modo Cloudflare viene desactivado. No lo actives en producción hasta haberlo
probado en la VPS de desarrollo (§ C, con «Comprobar»).

### B4. A la 2.2.0 (backups)

1. Actualizar: § B1 (la migración de backups se aplica sola).
2. Activar los backups: § A12.
3. Recomendado: un simulacro de recuperación (`docs/recuperacion.md`) en una VPS de usar y tirar.

### B5. A la 2.1.1 (espacio en disco)

Solo si la VPS sigue en una versión anterior a la 2.1.1. Limita los logs a 3 × 10 MB por
contenedor y limpia imágenes y caché tras cada deploy, pero los contenedores existentes conservan
su configuración de logs hasta que se recrean.

1. Ver qué ocupa espacio y liberarlo ya (los contenedores siguen funcionando):

   ```bash
   df -h /
   docker system df
   du -h /var/lib/docker/containers/*/*-json.log | sort -h | tail
   truncate -s 0 /var/lib/docker/containers/*/*-json.log
   docker image prune -f
   docker builder prune -f --filter until=168h
   ```

2. Actualizar con el stack completo (§ B1): Traefik, la BD y el Panel se recrean con el límite.
3. Redesplegar cada Proyecto una vez para que sus contenedores también lo tengan.
4. Opcional, para cualquier contenedor (también los no creados por el Panel):
   `/etc/docker/daemon.json` con
   `{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }` y
   `systemctl restart docker` (reinicia todos los contenedores; vuelven solos). Solo afecta a los
   contenedores creados después.
5. Todos los usuarios tendrán que volver a iniciar sesión una vez.

### B6. A la 2.1.0

- Sentry (opcional): crear el proyecto en sentry.io (Next.js) y poner `SENTRY_DSN` en el `.env`.
  Sin DSN el Panel funciona igual.
- Vigilar el primer deploy de cada Proyecto Node.js: pasan de Node 20 a Node 22 (revisar los que
  fijen `engines.node` o usen módulos nativos antiguos).

---

## C. Cloudflare (dominios detrás del proxy de Cloudflare)

Para dominios de Clientes cuyo DNS está en vuestra cuenta de Cloudflare y que queréis con la
**nube naranja** (proxy de Cloudflare: CDN, protección DDoS…). Los dominios en gris (DNS only) no
necesitan nada de esto. El Panel nunca debe ir en naranja (§ A6).

> Estado en la 2.3.0: **en pruebas**. Hazlo primero en la VPS de desarrollo con un subdominio de
> prueba y completa «Comprobar» antes de usarlo en producción.

### C1. Crear el token de la API en Cloudflare

Con el token, Let's Encrypt valida el dominio por DNS (DNS-01): funciona detrás del proxy y no
depende de cómo esté configurado Cloudflare. Sin token se usa HTTP (C5).

1. Cloudflare → icono de perfil → **My Profile** → **API Tokens** → **Create Token**.
2. Plantilla **Edit zone DNS** → **Use template**.
3. **Permissions**: `Zone · DNS · Edit` (viene en la plantilla) y añade `Zone · Zone · Read`.
4. **Zone Resources**: `Include · Specific zone ·` cada dominio que vaya a pasar por Cloudflare
   (o `All zones from an account` si van a ser todos los de la cuenta).
5. **Continue to summary** → **Create Token** y copia el token (solo se muestra una vez).

### C2. Configurar el Panel

En **Configuración → Proxy**, bloque **Cloudflare**:

1. Marca **Hay dominios detrás del proxy de Cloudflare**. Sin esto, la protección por IP de las
   rutas de Cloudflare deja fuera a todo el mundo (no llega la IP real del visitante).
2. Despliega **Rangos de Cloudflare** y pulsa **Actualizar desde cloudflare.com** (vienen
   incluidos los del 16/10/2026; actualízalos de vez en cuando).
3. Pega el token en **Token de la API de Cloudflare**.
4. **Aplicar** → **Aplicar y reiniciar**. Espera a que desaparezca «Aplicando…». Si sale
   «revertida» o «error», lee el motivo y el log de Traefik que muestra.

El token se guarda cifrado y no vuelve a mostrarse: para cambiarlo, escribe otro y aplica; para
quitarlo, marca **Quitar el token** y aplica.

### C3. Marcar la ruta en el Panel

En el Proyecto → **Dominios** → **Editar** la ruta (o **+ Nuevo dominio**) → marca **Detrás del
proxy de Cloudflare** → **Guardar**. En la tabla aparece «☁ Detrás de Cloudflare».

Haz esto **antes** de poner la nube naranja: así el certificado se pide ya por DNS.

Al marcarla aparece **Solo desde Cloudflare** (activada por defecto): la ruta responde **403** a
toda petición que no llegue desde los servidores de Cloudflare, así nadie puede saltarse la nube
naranja yendo directo a la IP de la VPS. Necesita que los rangos de Cloudflare estén aplicados
(C2); si no, el Panel no deja guardarla. Desmárcala si algún día necesitas entrar sin pasar por
Cloudflare. La tabla muestra «Solo Cloudflare» en esa ruta.

### C4. Configurar Cloudflare para ese dominio

1. **DNS**: registro `A` del subdominio → IP de la VPS, con la **nube naranja** (Proxied).
2. **SSL/TLS → Overview**: modo **Full (strict)**.
3. Opcional: **SSL/TLS → Edge Certificates → Always Use HTTPS** activado.

### C5. Sin token (HTTP-01)

Si no configuras token, las rutas «Detrás de Cloudflare» piden el certificado por HTTP a través
de Cloudflare. Mientras el certificado no exista, el modo SSL tiene que ser **Full** (no
«strict»): con «Full (strict)» Cloudflare rechaza el certificado provisional de Traefik y la
validación no llega. Cuando la pestaña Dominios muestre «SSL activo», cambia a **Full (strict)**.

### C6. Comprobar

1. Pestaña **Dominios** del Proyecto: «SSL activo» en el dominio (puede tardar 1–2 minutos).
   Si sigue «SSL pendiente»: Configuración → Proxy → **Ver las últimas líneas del log de
   Traefik** y busca errores de `acme`/`cloudflare` (token sin permisos, zona no incluida…).
2. El dominio abre por HTTPS con el candado.
   Con **Solo desde Cloudflare**, comprueba también que ir directo a la IP es rechazado:
   `curl -sk -o /dev/null -w '%{http_code}' --resolve <dominio>:443:<IP de la VPS> https://<dominio>/`
   → **403**. Para que sea efectivo, el origen no debe tener registro `AAAA` (solo `A`): una IPv6
   publicada en el DNS permitiría llegar al origen por otra vía.
3. La IP real: si la aplicación muestra o registra la IP del visitante (`X-Forwarded-For` /
   `X-Real-Ip`), debe ser la tuya, no una de Cloudflare.
4. Protección por IP: en **Protección y cabeceras** de la ruta, pon en **IPs o rangos
   permitidos** tu IP pública → entras; quita tu IP y pon otra → **403**. Vuelve a dejarla como
   estaba.
5. Si algo falla, anótalo para el hotfix 2.3.1 y desmarca **Detrás de Cloudflare** (o pon la nube
   en gris) para volver al comportamiento normal.

---

## D. Acceso de emergencia al Panel

Si Traefik no arranca (por ejemplo, tras una configuración de Proxy rota), el Panel sigue
accesible sin pasar por él, solo desde la propia VPS y por túnel SSH.

Desde tu ordenador:

```bash
ssh -L 3000:localhost:3000 root@<IP_DE_TU_VPS>
```

Con la sesión SSH abierta, entra en `http://localhost:3000` e inicia sesión. Desde ahí puedes,
por ejemplo, volver a aplicar Configuración → Proxy: el Panel reescribe el `traefik.yml` y
reinicia Traefik.

Si ni eso funciona, restaura el fichero anterior a mano:

```bash
cd /var/vicagr/traefik/static
cp traefik.yml.prev traefik.yml
docker restart traefik
```

---

## E. Problemas frecuentes

### El Panel no responde por HTTPS y `docker logs traefik` está vacío o solo muestra el puerto 80

Traefik ha arrancado sin su `traefik.yml` (si falta el fichero, Traefik no da error: arranca con
su configuración por defecto). Comprueba que existe `/var/vicagr/traefik/static/traefik.yml`:

- No existe → el Panel no ha podido escribirlo: `chown 1001:1001 /var/vicagr/traefik/static` y
  `docker compose restart panel` (lo escribe al arrancar y reinicia Traefik).
- Existe → `docker restart traefik`.

### En el log del Panel: `EACCES … /etc/traefik/static/traefik.yml`

El directorio es de `root`: `chown 1001:1001 /var/vicagr/traefik/static` y
`docker compose restart panel`.

### El Panel no arranca: `Bind for … :3000 failed: port is already allocated`

Otro contenedor publica el puerto 3000 de la VPS (`docker ps | grep 3000`). Los Proyectos no
necesitan publicarlo, porque Traefik les llega por la red de Docker: lo más limpio es quitar ese
`ports` del Proyecto. Si no se puede ahora, mueve el acceso de emergencia del Panel con un
`docker-compose.override.yml` en `/opt/vicagr-panel`, y usa ese puerto en el túnel de § D:

```yaml
services:
  panel:
    ports: !override
      - "127.0.0.1:3001:3000"
```

### Let's Encrypt no emite un certificado

- El DNS resuelve a la IP de la VPS: `dig +short <dominio>`.
- Los puertos 80 y 443 están abiertos en el firewall del proveedor.
- Si el dominio va con la nube naranja de Cloudflare, la ruta tiene que estar marcada «Detrás de
  Cloudflare» (§ C3). `Cannot negotiate ALPN protocol` en el log significa que el dominio pasa por
  Cloudflare sin estar marcada: márcala o déjalo en gris.
- Errores en `docker logs traefik` (busca `acme`).
- Traefik puede no reintentar tras corregir el DNS y seguir sirviendo `TRAEFIK DEFAULT CERT`.
  `docker compose restart panel` provoca otro intento sin cortar los Proyectos.

### Un dominio detrás de Cloudflare responde `404 page not found`, y la VPS responde bien

Cloudflare está enviando el dominio a otro servidor, por ejemplo la VPS de desarrollo, cuyo Traefik
no tiene esa ruta. Compruébalo saltándote Cloudflare y, si responde bien, corrige la IP del registro DNS:

```bash
curl -sk -o /dev/null -w '%{http_code}\n' --resolve <dominio>:443:<IP_DE_LA_VPS> https://<dominio>/
```

### Un dominio responde 502

El Servicio al que apunta la ruta no está en marcha o no tiene su alias de red: el Dashboard lo
muestra en «Requiere atención». Arranca el Servicio o redespliega el Proyecto (una ruta a un
Servicio que no tenía ninguna funciona tras el siguiente deploy).

### Error de permisos al hacer deploy (`EACCES /var/vicagr/repos`)

```bash
chown -R 1001:1001 /var/vicagr/repos
```

### Error de permisos con el socket Docker (`permission denied /var/run/docker.sock`)

```bash
getent group docker | cut -d: -f3   # pon ese número en DOCKER_GID del .env
docker compose up -d panel
```

### Prisma no encuentra `DATABASE_URL` al arrancar

Comprueba que está en `.env` con este formato:

```env
DATABASE_URL=postgresql://vicagr:<DB_PASSWORD>@db:5432/vicagr
```

---

## F. Pocket ID (entrar en el Panel con passkey)

[Pocket ID](https://pocket-id.org) es el gestor de usuarios **del equipo**: una sola cuenta y una
passkey para entrar en los Paneles de las VPS de desarrollo y de producción. Los usuarios de los
CRMs siguen en cada CRM.

- **Dónde:** una sola instalación, como Proyecto de uno de los Paneles, en la máquina más estable
  de las que la usan: romper un entorno de pruebas no debe dejarte sin acceso a los demás. Todos los
  Paneles y aplicaciones conectados tienen que llegar a su dominio por HTTPS **desde su servidor**,
  no solo desde el navegador. En una máquina sin IP pública (un homelab tras NAT), solo pueden
  usarlo los Paneles y Proyectos de esa misma red, y el certificado se pide por DNS (§ F1).
- **Qué necesita cada parte:** instalarlo (§ F1–F5) funciona con cualquier versión del Panel desde
  la 2.3.0. Conectar el Panel (§ F6–F8) necesita la 2.5.0.
- **Respaldo:** el usuario y la contraseña de cada Panel siguen funcionando siempre. No los borres
  ni los olvides: son la forma de entrar si Pocket ID cae, y la única por el acceso de emergencia (§ D).

### F1. Preparar el dominio y los secretos

1. Elige un dominio propio, por ejemplo `id.tudominio.com`, y apunta su DNS a la IP de la VPS de
   producción, en gris (sin proxy) si usas Cloudflare. **Las passkeys quedan ligadas a ese dominio:
   si lo cambias más adelante, hay que volver a registrarlas.** Déjalo en gris **antes** de crear la
   ruta de § F2: las passkeys exigen HTTPS con un certificado válido, y detrás del proxy Traefik no
   lo obtiene.

   **Si la máquina no es accesible desde Internet** (un homelab tras NAT, o un dominio que resuelve a
   una IP privada), Let's Encrypt no puede validarlo por HTTP ni TLS-ALPN: el log de Traefik dice
   `no valid A records found` y sirve su certificado por defecto. Pídelo por DNS: token de Cloudflare
   en Configuración → Proxy (§ C1–C2) y, en la ruta de § F2, marca **Detrás del proxy de Cloudflare**
   y **desmarca Solo desde Cloudflare** (el tráfico no pasa por Cloudflare: con ella, todo daría 403).

2. Genera los dos secretos y **guárdalos en vuestro gestor de contraseñas**:

   ```bash
   openssl rand -hex 32   # POCKET_ID_ENCRYPTION_KEY: sin ella, una copia de seguridad no sirve
   openssl rand -hex 16   # POCKET_ID_DB_PASSWORD
   ```

### F2. Crear el Proyecto en el Panel de producción

1. Crea un **Cliente** para vuestras herramientas, por ejemplo `infra`, y dentro un **Proyecto**
   `pocket-id` de tipo **compose**, sin repositorio.
2. En el editor de compose pega esto. La versión va fijada a propósito: se actualiza a mano (§ F9).

   ```yaml
   services:
     pocket-id:
       image: ghcr.io/pocket-id/pocket-id:v2.19.1
       restart: unless-stopped
       environment:
         APP_URL: ${POCKET_ID_URL}
         ENCRYPTION_KEY: ${POCKET_ID_ENCRYPTION_KEY}
         DB_CONNECTION_STRING: postgres://pocketid:${POCKET_ID_DB_PASSWORD}@pocket-id-db:5432/pocketid
         TRUST_PROXY: 172.16.0.0/12,192.168.0.0/16
         ANALYTICS_DISABLED: "true"
       volumes:
         - datos:/app/data
       depends_on:
         pocket-id-db:
           condition: service_healthy

     pocket-id-db:
       image: postgres:16-alpine
       restart: unless-stopped
       environment:
         POSTGRES_USER: pocketid
         POSTGRES_PASSWORD: ${POCKET_ID_DB_PASSWORD}
         POSTGRES_DB: pocketid
       volumes:
         - bd:/var/lib/postgresql/data
       healthcheck:
         test: ["CMD-SHELL", "pg_isready -U pocketid"]
         interval: 5s
         timeout: 5s
         retries: 10

   volumes:
     datos:
     bd:
   ```

   Usa Postgres y no el SQLite por defecto porque así los backups de Proyectos hacen un volcado
   coherente de la BD.

3. En la pestaña **Variables**, **Editar variables**:

   ```env
   POCKET_ID_URL=https://id.tudominio.com
   POCKET_ID_ENCRYPTION_KEY=<el primero que generaste>
   POCKET_ID_DB_PASSWORD=<el segundo>
   ```

4. En la pestaña **Dominios**, **+ Nuevo dominio**: `id.tudominio.com`, Servicio `pocket-id`,
   puerto `1411`. **Añade IPs permitidas con la IP desde la que trabajas:** hasta que exista el
   primer usuario, cualquiera que llegue a `/setup` puede crear la cuenta de administrador.
5. **Deploy**. Comprueba desde tu ordenador que responde:

   ```bash
   curl -s https://id.tudominio.com/.well-known/openid-configuration | head -c 100
   ```

   Debe empezar por `{"authorization_endpoint":"https://id.tudominio.com/authorize"`.

### F3. Crear el administrador

1. Abre `https://id.tudominio.com/setup`, rellena tus datos, **Sign Up** y **Add Passkey**.
2. **Registra una segunda passkey** en otro dispositivo o llave física, desde **My Account → Add
   Passkey**. Si pierdes la única que tienes, solo te queda § F8.
3. Crea a la otra persona del equipo en **Administration → Users** y envíale un enlace de acceso de
   un solo uso para que registre las suyas.
4. **Quita las IPs permitidas** del dominio en el Panel: la instalación ya está reclamada, y hay que
   entrar desde cualquier sitio. Sin passkey nadie puede entrar.

### F4. Grupos y aplicaciones

1. En **Administration → User Groups**, **Add Group**: uno por entorno, por ejemplo
   `panel-produccion` y `panel-desarrollo`, y añade a cada persona a los que le correspondan.
2. En **Administration → OIDC Clients**, **Add OIDC Client**, una aplicación **por Panel**:
   - **Name:** `Panel producción`
   - Tipo **Confidential Client**
   - **Callback URLs:** `https://panel.tudominio.com/api/auth/callback/pocket-id`
   - **Create** y, en la aplicación creada, activa **PKCE**.
3. Copia el **client ID**, que aparece en la cabecera de la aplicación, y en la pestaña **Credentials**
   crea el secreto con **Add client secret**. **Solo se muestra una vez.** Ten a mano los dos para § F7.
4. En **Access** elige **Selected user groups** y marca su grupo: por defecto puede entrar cualquier
   usuario de Pocket ID.
5. Repite con `Panel desarrollo` y la URL de su Panel. Cada Panel debe tener su propio client ID y
   su propio secreto: así, un secreto filtrado en desarrollo no sirve en producción.

### F5. Backups

En el Proyecto `pocket-id`, pestaña **Backups**, comprueba que aparecen la base de datos de
`pocket-id-db` y los datos de `datos`, y pulsa **Copia ahora**. Para recuperarlo hace falta también
`POCKET_ID_ENCRYPTION_KEY`, que ya has guardado en § F1. Prueba una vez a restaurarlo: es la
cuenta de todo el equipo.

### F6. Instalar la versión del Panel

Actualiza cada Panel a la **2.5.0** siguiendo § B2a.

### F7. Conectar cada Panel

1. En el `.env` de la VPS (`/opt/vicagr-panel/.env`), sin barra final en la URL:

   ```env
   OIDC_ISSUER=https://id.tudominio.com
   OIDC_CLIENT_ID=<client ID de ESTE Panel>
   OIDC_CLIENT_SECRET=<secreto de ESTE Panel>
   ```

   Las tres o ninguna: con solo alguna, el Panel no arranca y lo explica en su log.

2. Aplica el cambio: `docker compose up -d`.
3. Abre el Panel y pulsa **Entrar con Pocket ID**. **La primera vez te rechazará**: solo entra quien
   esté vinculado a un usuario del Panel, y la pantalla te muestra tu identificador. Cópialo.
4. Entra con tu **contraseña**, ve a **Usuarios → Pocket ID** en tu usuario, pega el identificador y
   guarda.
5. Cierra la sesión y entra con **Entrar con Pocket ID**. Repite por persona y por Panel: el
   identificador es el mismo en los dos Paneles.

Las sesiones iniciadas con Pocket ID duran **12 horas**; las de contraseña, 7 días.

### F8. Altas, bajas y recuperación

- **Dar de baja a alguien:** elimínalo en **Usuarios** de cada Panel o pulsa **Quitar vínculo**: cierra
  sus sesiones al momento. Si solo lo quitas en Pocket ID, no podrá volver a entrar, pero **su
  sesión abierta sigue viva hasta 12 horas**, y su contraseña del Panel sigue funcionando.
- **Alguien pierde su passkey:** otro administrador le envía un enlace de acceso de un solo uso desde
  **Administration → Users**.
- **Ningún administrador puede entrar:** en la VPS de producción, con el nombre de usuario de Pocket ID:

  ```bash
  docker ps --format '{{.Names}}' | grep pocket-id
  docker exec <contenedor-pocket-id> /app/pocket-id one-time-access-token <usuario>
  ```

  Da un enlace válido durante 1 hora y de un solo uso. Entra y registra una passkey nueva.

- **Pocket ID está caído:** cada Panel avisa en el login y se entra con contraseña.

### F9. Actualizar Pocket ID

Lee las [notas de la versión](https://github.com/pocket-id/pocket-id/releases), haz **Copia ahora**,
cambia la versión de la imagen en el editor de compose y haz **Deploy**.

### F10. Problemas frecuentes

- **El login dice «No se pudo entrar con Pocket ID» y la URL lleva `error=Configuration`:** el Panel
  no llega a Pocket ID, o `OIDC_ISSUER` no coincide exactamente (barra final, `http`/`https`). Desde
  la VPS del Panel:

  ```bash
  docker compose exec panel node -e "fetch('https://id.tudominio.com/.well-known/openid-configuration').then(r => console.log(r.status))"
  ```

  Si falla solo desde el contenedor de la VPS de producción, revisa que la VPS pueda llegar a su
  propia IP pública (el Panel entra por el dominio y vuelve a pasar por Traefik).

- **La prueba de arriba falla con `self-signed certificate` (`DEPTH_ZERO_SELF_SIGNED_CERT`):** Traefik
  no tiene certificado para el dominio de Pocket ID y sirve el suyo por defecto (`TRAEFIK DEFAULT
CERT`). Busca el motivo con `docker logs traefik 2>&1 | grep -iE 'acme|<dominio>'`; si dice
  `no valid A records found`, la máquina no es accesible desde Internet: ver § F1.
- **Pocket ID dice que la URL de retorno no es válida:** revisa **Callback URLs**: debe ser exactamente
  `https://<dominio del Panel>/api/auth/callback/pocket-id`.
- **Pocket ID te rechaza al volver a un Panel concreto:** esa persona no está en el grupo de esa
  aplicación (§ F4).
- **Al añadir la passkey dice que se ha cancelado, o el navegador no la ofrece:** las passkeys exigen
  HTTPS con un certificado válido y el dominio con el que se registraron. Comprueba que el candado
  no da ningún aviso (§ E, «Let's Encrypt no emite un certificado») y que `POCKET_ID_URL` usa `https`.
  Si el servidor está bien, prueba otro navegador o regístrala desde el móvil, abriendo allí Pocket ID:
  el aviso «Passkey no encontrada» solo indica que aún no tienes ninguna.
- **Te has quedado sin sesión antes de registrar la primera passkey:** usa el comando de § F8.

### F11. Mover Pocket ID a otra máquina o dominio

Se conserva todo (usuarios, grupos, aplicaciones OIDC con sus secretos y los identificadores, así que
los vínculos de **Usuarios → Pocket ID** de los Paneles siguen valiendo) si el destino usa **la misma
`POCKET_ID_ENCRYPTION_KEY`** y la misma versión de la imagen. Con otro dominio, las passkeys no
sirven: cada persona registra una nueva (paso 5).

1. **Sacar los datos** en la máquina de origen, sin pararlo (`pg_dump` da una foto coherente):

   ```bash
   docker ps --format '{{.Names}}' | grep pocket-id     # <app> y <app>-db
   docker exec <app>-db pg_dump -U pocketid -Fc pocketid > pocketid.dump
   docker run --rm --volumes-from <app> -v "$PWD":/salida busybox:1.37.0      tar --numeric-owner -cf /salida/datos.tar -C /app/data .
   sha256sum pocketid.dump datos.tar
   ```

   Llévalos al destino (`scp`, entre comillas la ruta remota si usas `*` en zsh) y comprueba la
   huella. Contienen los secretos de las aplicaciones OIDC: bórralos de todas partes al terminar.

2. **Crear el Proyecto en el Panel de destino** como en § F2, con el compose de origen **sin cambios**
   y sus variables, cambiando solo `POCKET_ID_URL` si cambia el dominio. Con IPs permitidas en la
   ruta hasta terminar. **Deploy**, y no entres en `/setup`.

3. **Restaurar** en el destino:

   ```bash
   docker stop <app>
   docker exec <app>-db dropdb -U pocketid pocketid
   docker exec <app>-db createdb -U pocketid pocketid
   docker exec -i <app>-db pg_restore -U pocketid -d pocketid --no-owner --exit-on-error < pocketid.dump
   docker run --rm -i --volumes-from <app> busybox:1.37.0      sh -c 'find /app/data -mindepth 1 -delete && tar --numeric-owner -xf - -C /app/data' < datos.tar
   docker start <app>
   ```

4. **Comprobar:** los dos contenedores `healthy`, ningún `ERR`/`FTL` en `docker logs <app>` (uno sobre
   _decrypt_ o _encryption_ indica otra `POCKET_ID_ENCRYPTION_KEY`) y los usuarios en la BD:
   `docker exec <app>-db psql -U pocketid -d pocketid -c 'SELECT username, email FROM users;'`.

5. **Con otro dominio:** entra con `one-time-access-token` (§ F8), registra dos passkeys y envía un
   enlace de un solo uso al resto. Cambia `OIDC_ISSUER` en el `.env` de cada Panel (§ F7) y el issuer
   de las demás aplicaciones; las Callback URLs no cambian. Quita las IPs permitidas.

6. Cuando todo funcione, elimina el Proyecto de origen.

---

## G. Servidores remotos (desplegar en otros VPS)

El Panel puede gestionar otros VPS además del suyo. Entra en ellos por SSH con una clave que solo
vive en su memoria y no abre ningún puerto en su máquina: toda conexión sale del Panel. Diseño
completo en `docs/superpowers/specs/2026-12-03-multiservidor-design.md`.

> El Panel conecta con los servidores, vigila su estado, levanta su Traefik y despliega en ellos
> Proyectos de cualquier tipo, también desde repositorio: el Panel descarga el código de GitHub y
> lo envía al servidor con `git push` por SSH, así que el servidor no necesita acceso a GitHub.
> También tienen Volúmenes, con su gestor de ficheros, y auto-deploy por sondeo (§ A11), que no
> necesita que GitHub llegue al Panel. Sus BDs y carpetas de datos entran en la copia diaria y en
> «Copia ahora», y la copia del Panel guarda los certificados de cada servidor. De momento esas
> copias no se restauran desde el Panel (a mano, `docs/recuperacion.md`), y el servidor no se
> cambia tras crearlo.

### G1. Tailscale

El SSH de los servidores no queda abierto a Internet: el Panel llega a ellos por
[Tailscale](https://tailscale.com). En la máquina del Panel y en cada VPS:

```bash
curl -fsSL https://tailscale.com/install.sh | sh
tailscale up --advertise-tags=tag:panel --accept-dns=false   # en la máquina del Panel
tailscale up --advertise-tags=tag:vps --accept-dns=false     # en cada VPS
tailscale ip -4                           # la IP 100.x.y.z que se pone en el Panel
```

Con `--accept-dns=false` cada máquina sigue usando su DNS de siempre (si no, Tailscale lo sustituye
y una máquina que resuelve sus dominios con un DNS local deja de hacerlo). Por eso, en el Panel el
servidor se da de alta por su IP `100.x.y.z`, no por el nombre de Tailscale. No pongas
`--accept-routes`: si la máquina del Panel está en una red que otro nodo anuncia como subnet router,
intentaría llegar a su propia red por Tailscale.

En la consola de Tailscale (**Access controls**), **antes** del `tailscale up` (sin las etiquetas
declaradas, Tailscale las rechaza), que el Panel solo llegue al 22 de los VPS y nada vaya en sentido
contrario. Si el tailnet ya tiene una política, **añade** estas entradas a la tuya en vez de
sustituirla, o dejarías sin acceso a las demás máquinas:

```json
{
  "tagOwners": {
    "tag:panel": ["autogroup:admin"],
    "tag:vps": ["autogroup:admin"]
  },
  "acls": [{ "action": "accept", "src": ["tag:panel"], "dst": ["tag:vps:22"] }]
}
```

Desactiva **Key expiry** en las máquinas etiquetadas para que no se caigan a los 180 días.

Comprueba desde la máquina del Panel que llega al 22 del VPS también **desde su contenedor**, que es
quien conecta: `docker compose exec panel nc -vz -w3 <ip-tailscale> 22`.

> Sin Tailscale también funciona con la IP pública del VPS y el 22 abierto: prepara el servidor con
> `--sin-tailscale` (§ G3). La clave sigue siendo la única forma de entrar y fail2ban corta los
> intentos repetidos.

### G2. Firewall del VPS

En el firewall del proveedor, solo **80** y **443** de entrada; la salida, sin reglas (Tailscale la
necesita). El 22 queda cerrado: el Panel entra por la tailnet y, en una emergencia, se usa la consola
web del proveedor (Hetzner: **Console**). Ciérralo **al final de § G3**, cuando hayas comprobado que
entras por Tailscale. En Hetzner: **Firewalls** → el del servidor (o **Create Firewall** con **Apply
to** el servidor) → **Inbound**: borra la regla de SSH y deja TCP 80 y 443. Desde fuera,
`nc -vz -w5 <IP pública> 22` debe agotar el tiempo.

### G3. Preparar el VPS

Hazlo con el 22 todavía abierto (§ G2 va al final): si algo sale mal, aún puedes entrar a arreglarlo.

1. **Tu usuario de respaldo.** El script desactiva el root por SSH. En el VPS, como `root`, crea un
   usuario tuyo con sudo y tu clave, y comprueba en **otra terminal** que entra y que `sudo whoami`
   responde `root`:

   ```bash
   adduser <usuario>             # la contraseña solo sirve para sudo: el SSH va con clave
   usermod -aG sudo <usuario>
   install -d -m 700 -o <usuario> -g <usuario> /home/<usuario>/.ssh
   install -m 600 -o <usuario> -g <usuario> /root/.ssh/authorized_keys /home/<usuario>/.ssh/authorized_keys
   ```

   No lo metas en el grupo `docker`: equivale a root sin contraseña. Usa `sudo docker …`.

2. **La clave del Panel.** El Panel no genera claves: créala en tu ordenador, una por servidor y sin
   contraseña (el Panel no tiene quien la teclee):

   ```bash
   ssh-keygen -t ed25519 -N "" -C "vicagr-panel <servidor>" -f ~/panel-<servidor>
   ```

   En **Configuración → Credenciales SSH**, añádela: en **Clave pública**, el contenido de
   `~/panel-<servidor>.pub`, y en **Clave privada**, el de `~/panel-<servidor>` entero (con las líneas
   `BEGIN` y `END`). Después borra los dos ficheros (o guarda la privada en vuestro gestor de
   contraseñas). Es distinta de tu clave personal: así se puede retirar una sin tocar la otra.

3. **El script**, en el VPS como `root` (o con `sudo`). Descárgalo de la versión de tu Panel
   (`vX.Y.Z`, el `PANEL_VERSION` de su `.env`; un Panel de desarrollo usa `develop`):

   ```bash
   curl -fsSLO https://raw.githubusercontent.com/juveniltri/vicagr-panel/vX.Y.Z/scripts/preparar-servidor.sh
   less preparar-servidor.sh   # léelo antes de ejecutarlo
   bash preparar-servidor.sh "<contenido de ~/panel-<servidor>.pub>" --permitir <usuario>
   ```

   Opciones: `--sin-tailscale` (la clave vale desde cualquier IP) y `--permitir <usuario>` (otro
   usuario que pueda seguir entrando por SSH; sin él, solo `vicagr`). **Apunta la huella** que muestra
   al final: la pide § G4.

4. Comprueba que entras con tu usuario **por la IP de Tailscale** y que `sudo` funciona. Solo
   entonces cierra el 22 (§ G2).

El script se puede repetir. Instala Docker con compose, git y fail2ban. Crea el usuario `vicagr` sin
contraseña ni sudo, en el grupo `docker`. Crea `/var/vicagr/{repos,traefik/dynamic,traefik/static}`
y autoriza la clave del Panel con `restrict,port-forwarding,from="100.64.0.0/10"`. En `sshd` desactiva
el root y las contraseñas, y deja entrar solo a `vicagr`. Al final muestra la huella del servidor.

> El grupo `docker` equivale a root: no hay forma de desplegar contenedores sin ese poder. Lo que
> se limita es quién llega a ese usuario: solo la clave del Panel y solo desde la tailnet.

### G4. Darlo de alta en el Panel

**Configuración → Servidores → + Servidor**: nombre, host (la IP de Tailscale), puerto 22, usuario
`vicagr` y la clave del paso G3. **Leer la host key** muestra la huella que presenta el servidor:
acéptala solo si coincide con la que mostró el script. Si el servidor cambia de host key (por ejemplo,
al reinstalarlo), el Panel deja de conectar hasta que aceptes la nueva a mano. Si no apuntaste la
huella, en el VPS: `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`.

**Probar conexión** comprueba, por orden, la conexión, Docker, compose, git y que puede escribir en
`/var/vicagr`. Se para en el primer paso que falla y dice qué hacer.

### G5. Preparar el servidor desde el Panel

**Preparar servidor** deja el VPS listo para recibir Proyectos:

- Marca el servidor como de este Panel en `/var/vicagr/.panel-id`. Si ya lo gestiona otro Panel,
  se niega a seguir, porque los dos se pisarían la configuración de Traefik. Si es un VPS reutilizado
  y ese Panel ya no existe, borra el fichero.
- Crea la red `vicagr-net`.
- Levanta Traefik con la misma versión que el del Panel, con su compose en
  `/var/vicagr/traefik/compose.yml` y los certificados en el volumen `vicagr_letsencrypt`.
- Le aplica la configuración de **Configuración → Proxy**, con el token de Cloudflare si lo hay.
  Si Traefik no arranca con ella, vuelve a la anterior y muestra su log.

Repítelo después de cambiar la configuración del Proxy o al actualizar el Panel a una versión con
otro Traefik: el remoto no se actualiza solo.

### G6. Estado y avisos

Cada minuto el Panel lee la CPU, la RAM y el disco de cada servidor, los contenedores en marcha y la
versión de Docker. Lo muestra en **Configuración → Servidores** y en la tarjeta **VPS** del
Dashboard. Las listas de Proyectos y el Dashboard marcan cada Proyecto con `local` o el nombre de
su servidor, en rojo si no responde. Si un servidor falla dos lecturas seguidas, avisa con **Servidor sin conexión** por los
canales de notificación, y con **Servidor recuperado** cuando vuelve.

Los Proyectos de un servidor sin conexión siguen funcionando: cada VPS tiene su Traefik, que renueva
sus certificados, y los contenedores tienen `restart: unless-stopped`. Sin el Panel se pierden los
deploys, la vigilancia y las copias, no el servicio.

### G7. Problemas frecuentes

- **«No responde»:** comprueba `tailscale status` en las dos máquinas y que la ACL de § G1 deja pasar
  al 22. Desde la máquina del Panel: `nc -vz <ip-tailscale> 22`.
- **«Clave rechazada para el usuario vicagr»:** la clave pública no está en
  `/home/vicagr/.ssh/authorized_keys`, o el Panel no llega desde la tailnet (`from=`). Vuelve a
  ejecutar el script con la clave correcta o con `--sin-tailscale`.
- **«Sin permiso sobre Docker»:** `usermod -aG docker vicagr`. Si el Panel tenía una conexión
  abierta de antes, pulsa **Reconectar**.
- **Lleva un rato sin conexión aunque el VPS ya responde:** **Reconectar** cierra la conexión que
  el Panel mantiene abierta y conecta de nuevo.
- **«Este servidor lo gestiona otro Panel»:** ver § G5.
