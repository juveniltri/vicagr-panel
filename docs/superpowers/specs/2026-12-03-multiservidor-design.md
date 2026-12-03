# Un Panel, N servidores — despliegue local y en VPS remotos, y copias _pull_

Fecha: 03/12/2026 · Estado: diseño aprobado (decisiones al final)

## Por qué

El Panel debe desplegar en local o en cualquiera de N VPS conectados, ver su estado y hacer copias
de todos ellos. Escenario de referencia: el Panel corre en una VM de casa, detrás de NAT, **sin IP
pública ni puertos abiertos en el router**. Los VPS (Hetzner) tienen IP pública. Toda conexión sale
del Panel; los VPS nunca conectan con él. Las copias quedan cifradas en un directorio local, y otra
máquina de casa (NAS) las recoge por SSH/rsync con un usuario de solo lectura. El Panel no conoce
el NAS.

Quien tenga el Panel en el propio VPS sigue igual: «local» es el destino por defecto.

## Cómo funciona hoy

### Despliegue

Solo despliega en la máquina donde corre. Funciona porque el contenedor monta las rutas del host
**en la misma ruta** (`/var/vicagr/repos` → `/var/vicagr/repos`): un bind mount que escribe el
Panel es el mismo path que ve el daemon.

| Pieza      | Qué asume hoy                                                                                           | Dónde                                                |
| ---------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| API Docker | Un único `dockerode` sobre `/var/run/docker.sock`                                                       | `src/lib/docker/client.ts`                           |
| Deploy     | `git` y `docker compose` con `spawn` local; repo, `.env` y composes escritos con `fs` en `REPOS_DIR`    | `src/lib/docker/deploy.ts`                           |
| Volúmenes  | Bind mounts bajo `REPOS_DIR/<cliente>/.panel/`; gestor de ficheros con `fs` + contenedor auxiliar       | `src/lib/volumenes.ts`, `api/volumes/[id]/files`     |
| Redes      | `cliente-<slug>-network`; Traefik se conecta a cada una                                                 | `networks.ts`, `traefik.ts`                          |
| Traefik    | Uno, en el compose del Panel; dinámica con `fs` en `TRAEFIK_DYNAMIC_DIR`; `acme.json` por `docker exec` | `src/lib/traefik/`, `src/lib/proxy/`, `src/lib/ssl/` |
| Logs       | Stream SSE de la API de Docker                                                                          | `streamProyectoLogs`                                 |
| Estado     | `vigilancia.ts` cada minuto, por la etiqueta de compose                                                 | `src/lib/vigilancia.ts`                              |
| Métricas   | `/host/proc/stat`, `/host/proc/meminfo`, `statfs("/hostroot")`                                          | `src/lib/system/metrics.ts`                          |
| Webhook    | GitHub llama a `POST /api/webhooks/github`: exige que el Panel sea accesible desde Internet             | `api/webhooks/github`                                |

`Proyecto` no tiene ningún campo que diga dónde corre.

### Copias

Restic, cifrado, solo de la máquina local (2.2.0 Panel, 2.4.0 Proyectos):

- **Panel:** `pg_dump -Fc` + `traefik/` (dinámica + `acme.json`).
- **Proyectos:** BDs Postgres/MySQL/MariaDB volcadas con `docker exec`; carpetas y volúmenes con
  `tar` en `busybox`. Todo por `restic --stdin-from-command`, sin pasar por disco.
- **No incluye** el `.env` del Panel ni los repos. Las variables de los Proyectos van cifradas en la
  BD del Panel.
- **Destino:** S3, SFTP o local (`BACKUPS_LOCAL_DIR/restic`).
- **Clave:** generada por el Panel, cifrada en BD con `ENCRYPTION_KEY`; kit mostrado una vez.
- **Retención fija:** 7 diarias + 4 semanales; manuales y previas 30 días.
- **Notificaciones:** email, Telegram y webhook (Discord, Slack o JSON genérico). ntfy recibiría el
  JSON crudo.

## Diseño

### Capa Destino

Interfaz `Destino` con implementación local (lo de hoy) y SSH:

- `docker`: instancia de dockerode.
- `ejecutar(comando, args, { stdin, onSalida, signal })`: proceso con código de salida.
- `ficheros`: leer, escribir (en streaming), `mkdir -p`, listar, `lstat`, borrar.
- `metricas`: CPU, RAM, disco.

Todo `src/lib/docker`, `src/lib/traefik`, `src/lib/volumenes.ts` y `src/lib/backups` recibe el
`Destino` del Proyecto en vez del `docker` global y `fs`.

**SSH con OpenSSH del Panel** (ya en la imagen para `git`), una sola pila para todo:

- Conexión maestra por servidor (`ControlMaster`/`ControlPersist`), supervisada por el Panel.
- **API Docker:** la conexión reenvía `/var/run/docker.sock` del VPS a `/run/vicagr/srv-<id>.sock`;
  `new Docker({ socketPath })` por servidor. Logs en vivo, `exec` e inspección sin cambios.
- **Comandos:** `ssh <srv> docker compose …` por la misma conexión: build, `.env` y bind mounts
  relativos se resuelven en el VPS, con las mismas rutas `/var/vicagr/…`.
- **Ficheros:** comandos pequeños por SSH (`cat >`, `mkdir -p`, `find -printf`, `stat`).
- **Código:** `git fetch` en el Panel → `git push` al checkout del VPS → `git checkout` remoto. Las
  claves de deploy nunca salen del Panel y los ficheros sin seguimiento (`./data`) se conservan.
- **Claves:** un `ssh-agent` propio del Panel; cada clave entra por stdin (`ssh-add -`), nunca en
  disco. `ssh_config` por servidor con `StrictHostKeyChecking yes`, `UserKnownHostsFile` con solo
  su host key, `IdentitiesOnly`, `ServerAliveInterval`.

### Servidores

- **Modelo** `Servidor { nombre, host, puerto, usuario, clavePrivadaCifrada+iv+tag, clavePublica,
hostKey, huella, ultimoContactoEn, ultimoError, dockerVersion }`. Sin fila para el local:
  `Proyecto.servidorId = null` es local, así que no hay migración de datos. Clave cifrada con
  `ENCRYPTION_KEY` y en el `omit` global de Prisma. Se puede generar en el Panel (ed25519).
- **UI:** Configuración → Servidores (`?seccion=servidores`): lista (local incluido) con estado,
  alta y edición, «Probar conexión», «Preparar servidor» y «Reconectar». La tarjeta «Estado del
  VPS» del Dashboard pasa a una fila por servidor.
- **Alta:** `ssh-keyscan` y se muestra la huella SHA256 para compararla con la consola de Hetzner
  (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`). Una host key cambiada exige aceptarla a
  mano; nunca se acepta sola.
- **Probar conexión**, se para en el primer paso que falla:

  | Paso                                          | Error                                                   |
  | --------------------------------------------- | ------------------------------------------------------- |
  | TCP al puerto                                 | «No responde»                                           |
  | Host key                                      | «Host key desconocida» / «Host key cambiada»            |
  | Autenticación                                 | «Clave rechazada para el usuario X»                     |
  | `docker version`                              | «Docker no está instalado» / «Sin permiso sobre Docker» |
  | `docker compose version`, `git --version`     | «Falta el plugin compose / git»                         |
  | Escritura en `/var/vicagr/repos` y `/traefik` | «Sin permiso de escritura en …»                         |

- **Estado:** conectado y último contacto, CPU/RAM/disco (`/proc` y `df` por SSH, con los parsers
  de `metrics.ts`), versión de Docker y contenedores en marcha. `vigilancia.ts` cada minuto; aviso
  «Servidor sin conexión» a la segunda lectura fallida. `/api/health` sigue siendo solo del Panel.
- **Preparar el VPS** (`scripts/preparar-servidor.sh` + `production.md`): Docker CE con compose,
  git y fail2ban; usuario `vicagr` sin contraseña ni sudo, en el grupo `docker`;
  `/var/vicagr/{repos,traefik/dynamic,traefik/static}` suyos; clave del Panel en `authorized_keys`
  con `restrict,port-forwarding,from="100.64.0.0/10"`; `sshd` con `PermitRootLogin no`,
  `PasswordAuthentication no`, `AllowUsers vicagr`, `StreamLocalBindUnlink yes`. Después
  «Preparar servidor» crea `vicagr-net` y levanta Traefik en el VPS con la estática del Panel.
- **Permisos:** el grupo `docker` equivale a root; no hay despliegue Docker sin ese poder. Se limita
  quién llega a ese usuario: solo la clave del Panel y solo por la tailnet.
- **Acceso:** Tailscale en el Panel y en cada VPS, ACL `tag:panel → tag:vps:22` y nada al revés;
  firewall de Hetzner con solo 80/443 públicos. Emergencia: consola web de Hetzner. El `host`
  puede ser cualquier nombre o IP, así que SSH público con clave + fail2ban también funciona.
- **El Panel no está en el camino del tráfico:** cada VPS tiene sus contenedores con
  `restart: unless-stopped` y su Traefik, que renueva sus certificados. Sin Panel se pierden
  deploys, vigilancia y copias, no el servicio. `LATIDO_URL` avisa si el Panel deja de latir.

### Proyectos en remoto

Se elige el Servidor al crear el Proyecto; cambiarlo solo con el flujo «mover».

| Qué                    | En remoto                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| Deploy                 | `git push` + `ssh docker compose up -d --build`; ficheros escritos por SSH; logs SSE y cancelar como hoy       |
| Redes                  | La red del Cliente se crea en el servidor del Proyecto; una por servidor                                       |
| Volúmenes              | Mismas rutas en el VPS; subidas a `.subidas` por SSH (streaming, 2 GB) y el auxiliar las mueve                 |
| Logs                   | En vivo por el socket reenviado                                                                                |
| Estado                 | Vigilancia por servidor; sin conexión → «desconocido», sin avisos de caída                                     |
| Traefik y certificados | Dinámica escrita en el VPS; `acme.json` por `docker exec` en su Traefik; `ConfiguracionProxy` con `servidorId` |
| Eliminar               | Contenedores, redes y ficheros en su servidor                                                                  |

**Auto-deploy por sondeo:** sin puertos abiertos GitHub no llega al Panel. Cada 2 minutos
(configurable en Configuración → Deploys) `git ls-remote` de la rama de los Proyectos con
auto-deploy; si cambia el sha, `lanzarDeploy` con origen `sondeo`. El webhook sigue funcionando
donde el Panel sea accesible.

**Mover un Proyecto:**

1. Un día antes, TTL del DNS a 60 s (no hace falta con Cloudflare en naranja).
2. En el origen: detener los Servicios que escriben, dejar la BD en marcha y hacer una copia manual.
3. Cambiar el Servidor del Proyecto (solo detenido); queda «moviendo» hasta el paso 5.
4. Deploy en el destino.
5. Restaurar la copia en el destino.
6. Cambiar el DNS (DNS-01 de Cloudflare emite el certificado antes; HTTP-01 deja unos minutos sin él).
7. Comprobar y, a los 7 días, borrar contenedores y datos del origen.

### Copias

- Restic con destino local y un único repositorio para todos los servidores. El comando de restic
  pasa de `docker exec …` a `ssh <srv> docker exec …`: sin disco intermedio, y un fallo remoto
  aborta el snapshot. Etiqueta nueva `s:<servidorId>`.
- **Qué:** dump de cada BD dentro de su contenedor (nunca ficheros de una BD en marcha), `tar` de
  Volúmenes y carpetas de datos en un `busybox` del VPS; configuración en la BD del Panel. Del
  Panel: su BD + la config de Traefik y `acme.json` de cada servidor.
- **Secretos**, ninguno en el directorio de copias:

  | Secreto                      | Dónde vive                                                             | Si se pierde                                                                                       |
  | ---------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
  | Clave del repositorio restic | BD del Panel cifrada con `ENCRYPTION_KEY`; kit → gestor de contraseñas | No se recupera ninguna copia                                                                       |
  | `ENCRYPTION_KEY`             | `.env` de la VM → gestor de contraseñas                                | Las copias de Proyectos se recuperan; se pierden variables, claves SSH y tokens de la BD del Panel |

- **Retención configurable:** `diarias`/`semanales`/`mensuales` (7/4/6 por defecto); manuales y
  previas 30 días.
- **Permisos de lectura sin 777:** grupo `vicagr-copias` (gid fijo) en el host, `group_add` en el
  Panel; `/var/vicagr/backups` `1001:vicagr-copias` modo `2750`. Restic crea ficheros `0640` y
  carpetas `0750` si `config` es legible por el grupo; el Panel lo deja así y lo comprueba. El
  usuario `copias` entra con `rrsync -ro /var/vicagr/backups` en `authorized_keys`.
- **`estado.json`** en `/var/vicagr/backups/`, escrito atómicamente al acabar cada copia:

  ```json
  {
    "version": 1,
    "generado": "2026-12-03T03:42:10Z",
    "copiaEnCurso": false,
    "panel": {
      "ultimaCorrecta": "…",
      "bytes": 18350000,
      "ultimoIntento": "…",
      "resultado": "exito"
    },
    "proyectos": [
      {
        "id": "clx…",
        "nombre": "acme/web",
        "servidor": "hetzner-1",
        "ultimaCorrecta": "…",
        "bytes": 412000000,
        "ultimoIntento": "…",
        "resultado": "exito",
        "error": null
      }
    ]
  }
  ```

  `copiaEnCurso` indica a quien recoge que espere.

- **Avisos:** formato ntfy (cabecera `Title`, cuerpo en texto) detectado por URL, y aviso «copia no
  ejecutada» si a las 2 h de la hora programada no hay copia nueva.
- **Restaurar:** desde la pestaña Backups con selector de servidor de destino; el Panel con
  `docs/recuperacion.md`; sin Panel, `restic dump` + `psql`/`tar` a mano.
- **Prueba de restauración** (trimestral, en `docs/recuperacion.md`): `restic check
--read-data-subset=10%` en la máquina que recoge; restaurar un Proyecto real en un Servidor de
  prueba y comprobar arranque, filas y ficheros; restaurar el Panel en una VM limpia y descifrar
  una variable; el Panel guarda la fecha y avisa a los 90 días.

## Alternativas descartadas

| Alternativa                                    | Por qué no                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------- |
| Solo `DOCKER_HOST=ssh://`                      | Ficheros, volúmenes, build y métricas quedarían en la máquina equivocada  |
| Agente propio en cada VPS                      | Un segundo programa que mantener y asegurar, para lo que SSH ya da        |
| API Docker por TCP con TLS                     | Un puerto más abierto y sin acceso a ficheros                             |
| Librería `ssh2` de Node                        | Docker CLI, git y restic necesitan `ssh`: dos pilas SSH con su config     |
| `StrictHostKeyChecking=accept-new`             | Acepta la primera clave en silencio                                       |
| Restringir SSH por IP                          | La IP de casa es dinámica                                                 |
| Tailscale Funnel / Cloudflare Tunnel (webhook) | Exponen el Panel a Internet; el sondeo da lo mismo                        |
| Restic en el VPS empujando las copias          | El VPS tendría que conectar con casa o tener credenciales de otro destino |
| `age` + `tar`                                  | Sin deduplicación ni retención                                            |
| Volúmenes Docker con nombre                    | Cambia el modelo de Volúmenes sin ganar nada aquí                         |

## Riesgos

| Riesgo                                                      | Mitigación                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `vicagr` del VPS es root de hecho y el Panel tiene su clave | Clave cifrada y solo en el agente; acceso solo por tailnet; una clave por servidor   |
| Los `tar` viajan enteros cada día por la conexión de casa   | Tamaño transferido en el historial; si crece, `tar` incremental o espejo con `rsync` |
| SSH caído a mitad de deploy o restauración                  | Deploy en «error» y reintento; restauración deja Servicios parados y avisa           |
| Refactor amplio                                             | PR 0 sin cambios de comportamiento, cubierto por los tests existentes                |
| `rsync` del NAS durante una poda                            | `copiaEnCurso`; `restic check` en el NAS tras cada recogida                          |
| Sondeo: hasta 2 min de retraso                              | `ls-remote` por SSH no cuenta para la API REST; solo Proyectos con auto-deploy       |
| Traefik por servidor duplica la config de Proxy             | Mismo generador; `ConfiguracionProxy` con `servidorId`                               |
| Dos Paneles gestionan el mismo VPS                          | `/var/vicagr/.panel-id` en el VPS; se niega si es de otro Panel                      |

## Plan de PRs

| PR                        | Contenido                                                                                                                                                                 | Hecho cuando                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 0. Capa Destino           | Interfaz `Destino` (API Docker + lanzar un comando) e implementación local; `src/lib/docker` la recibe. Ficheros (PR 2–3) y copias (PR 5) la reciben cuando exista la SSH | Tests y e2e pasan sin cambios; nada visible                                   |
| 1. Servidores             | Modelo, `ssh-agent` y `ssh_config`, alta con huella, «Probar conexión», Configuración → Servidores, aviso sin conexión, script, Traefik remoto, `production.md`           | Un CX23 conectado con CPU/RAM/disco y su Traefik en marcha                    |
| 2. Deploy remoto          | `Proyecto.servidorId`, deploy por `git push` + `ssh docker compose`, redes, rutas y certificados, logs, vigilancia, acciones                                              | Un Proyecto con dominio responde por HTTPS desde el VPS                       |
| 3. Volúmenes remotos      | Volúmenes, siembra y gestor de ficheros por SSH                                                                                                                           | Subir, bajar y borrar en un Volumen del VPS; e2e con «servidor» en contenedor |
| 4. Auto-deploy por sondeo | `git ls-remote` periódico, origen `sondeo`, intervalo configurable                                                                                                        | Un push despliega en ≤ 2 min sin webhook                                      |
| 5. Copias                 | Copias remotas por SSH, retención 7/4/6 configurable, `estado.json`, permisos de grupo, ntfy, aviso de copia no ejecutada                                                 | `copias` hace `rsync` y lee `estado.json`; nada 777                           |
| 6. Restauración y mover   | Restaurar a cualquier servidor, flujo «mover», prueba de restauración documentada                                                                                         | Prueba de restauración hecha de punta a punta                                 |

La e2e usa un contenedor con `sshd` + Docker-in-Docker como VPS.

## Decisiones (03/12/2026)

- Acceso por **Tailscale** (ACL solo Panel → VPS:22, 22 público cerrado).
- Retención por defecto **7/4/6**.
- Sondeo de GitHub cada **2 minutos**.
- El Panel de casa es **staging** con Proyectos **locales y remotos**. Detrás de NAT, Let's Encrypt
  no valida por HTTP-01: los Proyectos locales y el Panel necesitan DNS-01 con Cloudflare (2.3.0) o
  quedarse en la red de casa.
- Servidores se gestionan en **Configuración → Servidores**.
