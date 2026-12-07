import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import type { Writable } from "node:stream";
import { IMAGEN_AUXILIAR } from "@/lib/backups/comandos";
import {
  ejecutar,
  entorno,
  ErrorProceso,
  type Proceso,
} from "@/lib/backups/procesos";
import type { Destino } from "@/lib/destino";
import path from "node:path";

// Per uploaded file. Bigger things (a database dump, a media library) go in
// over SFTP: the browser is not the tool for them.
export const MAX_SUBIDA_BYTES = 2 * 1024 ** 3;

export function rutaHostVolumen(
  reposDir: string,
  clienteSlug: string,
  proyectoNombre: string,
  volumenNombre: string,
): string {
  return `${reposDir}/${clienteSlug}/${proyectoNombre}/volumes/${volumenNombre}`;
}

// Blocks path traversal out of the volume. The base also goes through
// path.resolve: comparing the raw POSIX base against a resolved path rejected
// every request on Windows. Destructive actions pass permitirRaiz: false so
// "." or "x/.." cannot target the whole volume.
export function resolverRutaSegura(
  base: string,
  relativa: string,
  { permitirRaiz = true }: { permitirRaiz?: boolean } = {},
): string | null {
  const raiz = path.resolve(base);
  const ruta = path.resolve(raiz, relativa);
  if (ruta === raiz) return permitirRaiz ? ruta : null;
  return ruta.startsWith(raiz + path.sep) ? ruta : null;
}

// Every existing component of ruta below raiz must be a real entry, not a
// link. ENOENT ends the walk: nothing below a missing one exists either.
async function sinEnlaces(
  raiz: string,
  ruta: string,
  permitirEnlaceFinal = false,
): Promise<boolean> {
  const partes = path.relative(raiz, ruta).split(path.sep).filter(Boolean);
  let actual = raiz;
  for (const [i, parte] of partes.entries()) {
    actual = path.join(actual, parte);
    let info;
    try {
      info = await lstat(actual);
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "ENOENT";
    }
    if (
      info.isSymbolicLink() &&
      !(permitirEnlaceFinal && i === partes.length - 1)
    )
      return false;
  }
  return true;
}

// The folder of a Volumen lives in the Proyecto's checkout: a link committed to
// the repo, or left by a container that mounts a parent folder, would make
// Docker mount whatever it points at (it follows links in a bind source, on
// the host), and the helpers below act there as root.
export async function volumenSinEnlaces(
  reposDir: string,
  base: string,
): Promise<boolean> {
  const desde = path.resolve(reposDir);
  const ruta = path.resolve(base);
  if (!ruta.startsWith(desde + path.sep)) return false;
  return sinEnlaces(desde, ruta);
}

// The text check above is not enough: a container writes into its own volume
// and can leave a symlink there pointing at another Cliente's files or at the
// VPS. Every existing component is checked with lstat, never followed; with
// reposDir, also the folders from it down to the Volumen.
export async function resolverRutaSinEnlaces(
  base: string,
  relativa: string,
  {
    permitirRaiz = true,
    // Deleting acts on the link itself, so the last component may be one.
    permitirEnlaceFinal = false,
    reposDir,
  }: {
    permitirRaiz?: boolean;
    permitirEnlaceFinal?: boolean;
    reposDir?: string;
  } = {},
): Promise<string | null> {
  const ruta = resolverRutaSegura(base, relativa, { permitirRaiz });
  if (!ruta) return null;
  if (reposDir && !(await volumenSinEnlaces(reposDir, base))) return null;
  return (await sinEnlaces(path.resolve(base), ruta, permitirEnlaceFinal))
    ? ruta
    : null;
}

// The files in a Volumen belong to the container's users (root for nginx,
// www-data for WordPress…), so the Panel (uid 1001) cannot write there.
// Writes go through a throwaway container as root, with no network and only
// the Volumen mounted: a link left by the container can lead nowhere outside
// it. New files and folders get the owner of the folder they land in, so the
// app can still use them. Paths are validated by the caller and passed as
// arguments, never as part of the script.
function enVolumen(
  base: string,
  script: string,
  args: string[],
  montajes: string[] = [],
) {
  return ejecutar(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "-v",
      `${base}:/v`,
      ...montajes.flatMap((m) => ["-v", m]),
      IMAGEN_AUXILIAR,
      "sh",
      "-c",
      `set -e; ${script}`,
      "sh",
      ...args,
    ],
    {},
  );
}

const relativaA = (base: string, ruta: string) =>
  path.relative(path.resolve(base), ruta).split(path.sep).join("/");

const DUENO_DE_LA_CARPETA = 'o=$(stat -c %u:%g "$(dirname "$1")")';

// The upload is first written by the Panel to its own folder (so its size is
// checked as it arrives) and then moved in: a temporary name in the same
// folder makes the final rename replace the old file in one step.
export async function moverAVolumen(
  base: string,
  temporal: string,
  destino: string,
): Promise<void> {
  const dirTemporal = path.dirname(temporal);
  await enVolumen(
    base,
    `${DUENO_DE_LA_CARPETA}; t="$1.subiendo-$2"; trap 'rm -f "$t"' EXIT; cp "/subidas/$2" "$t"; chown "$o" "$t"; mv -f "$t" "$1"; trap - EXIT`,
    [`/v/${relativaA(base, destino)}`, path.basename(temporal)],
    [`${dirTemporal}:/subidas:ro`],
  );
}

export class YaExiste extends Error {}

export async function crearCarpetaEnVolumen(
  base: string,
  ruta: string,
): Promise<void> {
  try {
    await enVolumen(
      base,
      `${DUENO_DE_LA_CARPETA}; mkdir "$1"; chown "$o" "$1"`,
      [`/v/${relativaA(base, ruta)}`],
    );
  } catch (err) {
    if (err instanceof ErrorProceso && /File exists/i.test(err.message))
      throw new YaExiste();
    throw err;
  }
}

// rm does not follow links: deleting one removes only the link.
export async function borrarEnVolumen(
  base: string,
  ruta: string,
): Promise<void> {
  await enVolumen(base, 'rm -rf -- "$1"', [`/v/${relativaA(base, ruta)}`]);
}

// ── Volúmenes on a Servidor ─────────────────────────────────────────────────
// Nothing can be checked with lstat from the Panel there, so every operation
// is one sh script that checks and acts in the same go: on the Servidor, as
// its SSH user, from the repos folder down to the Volumen before Docker mounts
// it; then in the helper container, as root, from the Volumen down to the
// file. Paths travel as arguments, never inside the scripts.

export const CODIGO_NO_EXISTE = 3;
export const CODIGO_ENLACE = 4;
const CODIGO_YA_EXISTE = 5;

// Fails when a component of $2 below $1 is a link (the last one may be, with
// a third argument) or when $2 is not below $1. Stops at the first missing
// one: nothing below it exists either.
const SIN_ENLACES = `sin_enlaces() {
  r=$1 p=$2 final=\${3:-}
  case "$p" in "$r"|"$r"/*) ;; *) return 1 ;; esac
  c=$r; set -f; IFS=/
  for x in \${p#"$r"}; do
    [ -n "$x" ] || continue
    c=$c/$x
    if [ -L "$c" ] && ! { [ -n "$final" ] && [ "$c" = "$p" ]; }; then
      unset IFS; set +f; return 1
    fi
    [ -e "$c" ] || break
  done
  unset IFS; set +f
}`;

// On the Servidor: $1 the repos folder, $2 the Volumen. mkdir -p as the SSH
// user: a folder Docker had to create for the mount would belong to root.
const EN_EL_SERVIDOR = `set -e
${SIN_ENLACES}
sin_enlaces "$1" "$2" || exit ${CODIGO_ENLACE}
mkdir -p "$2"`;

function enServidor(destino: Destino, base: string, script: string): Proceso {
  return destino.proceso({
    comando: "sh",
    args: ["-c", `${EN_EL_SERVIDOR}\n${script}`, "sh", destino.reposDir, base],
  });
}

function enVolumenRemoto(
  destino: Destino,
  base: string,
  script: string,
  args: string[],
  { entrada = false }: { entrada?: boolean } = {},
): Proceso {
  return destino.proceso({
    comando: "sh",
    args: [
      "-c",
      `${EN_EL_SERVIDOR}\nshift 2\nexec docker "$@"`,
      "sh",
      destino.reposDir,
      base,
      "run",
      "--rm",
      ...(entrada ? ["-i"] : []),
      "--network",
      "none",
      "-v",
      `${base}:/v`,
      IMAGEN_AUXILIAR,
      "sh",
      "-c",
      `set -e\n${SIN_ENLACES}\n${script}`,
      "sh",
      ...args,
    ],
  });
}

const correr = (p: Proceso) => ejecutar(p.comando, p.args, { env: p.env });

// The path in the helper container for one relative to the Volumen; null when
// it leaves it. Destructive actions pass permitirRaiz: false.
export function rutaEnVolumen(
  relativa: string,
  { permitirRaiz = true }: { permitirRaiz?: boolean } = {},
): string | null {
  if (relativa.includes("\0")) return null;
  const ruta = path.posix.resolve("/v", relativa.replace(/\\/g, "/"));
  if (ruta === "/v") return permitirRaiz ? ruta : null;
  return ruta.startsWith("/v/") ? ruta : null;
}

// Creates the Volumen's folder on the Servidor. Returns its owner and whether
// it is empty, or null when it goes through a link. The listing is assigned
// so that a folder the SSH user cannot read fails instead of passing for an
// empty one, which the deploy would then fill over the data.
export async function estadoVolumenRemoto(
  destino: Destino,
  base: string,
): Promise<{ vacio: boolean; uid: number } | null> {
  try {
    const salida = await correr(
      enServidor(
        destino,
        base,
        'l=$(ls -A "$2"); [ -n "$l" ] && printf "lleno " || printf "vacio "; stat -c %u "$2"',
      ),
    );
    const [estado, uid] = salida.trim().split(" ");
    return { vacio: estado === "vacio", uid: Number(uid) };
  } catch (err) {
    if (err instanceof ErrorProceso && err.codigo === CODIGO_ENLACE)
      return null;
    throw err;
  }
}

export type EntradaVolumen = {
  nombre: string;
  tipo: "dir" | "file" | "enlace";
  tamaño: number | null;
  modificadoEn: Date | null;
};

// One "type|size|mtime" and one name per entry, each ended by a NUL: a name
// may hold any other character, a newline included.
export function parsearListado(salida: string): EntradaVolumen[] {
  const partes = salida.split("\0");
  const entradas: EntradaVolumen[] = [];
  for (let i = 0; i + 1 < partes.length; i += 2) {
    const [tipo, tamaño, mtime] = partes[i].split("|");
    if (!tipo) continue;
    const fichero = tipo.startsWith("regular");
    entradas.push({
      nombre: partes[i + 1],
      tipo:
        tipo === "symbolic link"
          ? "enlace"
          : tipo === "directory"
            ? "dir"
            : "file",
      tamaño: fichero ? Number(tamaño) : null,
      modificadoEn: mtime ? new Date(Number(mtime) * 1000) : null,
    });
  }
  return entradas;
}

// busybox stat does not follow links: a link is listed as one.
const LISTAR = `sin_enlaces /v "$1" || exit ${CODIGO_ENLACE}
[ -d "$1" ] || exit ${CODIGO_NO_EXISTE}
for f in "$1"/* "$1"/.*; do
  n=\${f##*/}
  case "$n" in .|..) continue ;; esac
  [ -e "$f" ] || [ -L "$f" ] || continue
  printf '%s\\0%s\\0' "$(stat -c '%F|%s|%Y' "$f")" "$n"
done`;

export async function listarVolumenRemoto(
  destino: Destino,
  base: string,
  ruta: string,
): Promise<EntradaVolumen[]> {
  return parsearListado(
    await correr(enVolumenRemoto(destino, base, LISTAR, [ruta])),
  );
}

const DUENO_REMOTO = `o=$(stat -c %u:%g "$(dirname "$1")")`;

export async function crearCarpetaRemota(
  destino: Destino,
  base: string,
  ruta: string,
): Promise<void> {
  try {
    await correr(
      enVolumenRemoto(
        destino,
        base,
        `sin_enlaces /v "$1" || exit ${CODIGO_ENLACE}
[ -d "$(dirname "$1")" ] || exit ${CODIGO_NO_EXISTE}
if [ -e "$1" ] || [ -L "$1" ]; then exit ${CODIGO_YA_EXISTE}; fi
${DUENO_REMOTO}; mkdir "$1"; chown "$o" "$1"`,
        [ruta],
      ),
    );
  } catch (err) {
    if (err instanceof ErrorProceso && err.codigo === CODIGO_YA_EXISTE)
      throw new YaExiste();
    throw err;
  }
}

// rm does not follow links: deleting one removes only the link.
export async function borrarRemoto(
  destino: Destino,
  base: string,
  ruta: string,
): Promise<void> {
  await correr(
    enVolumenRemoto(
      destino,
      base,
      `sin_enlaces /v "$1" final || exit ${CODIGO_ENLACE}\nrm -rf -- "$1"`,
      [ruta],
    ),
  );
}

// Feeds escribir's output to the process's stdin. When escribir fails (the
// upload was cut or went over the limit) the process is killed and its error
// wins: the file it received is incomplete.
function correrConEntrada(
  p: Proceso,
  escribir: (stdin: Writable) => Promise<void>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(p.comando, p.args, {
      env: entorno(p.env),
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    proc.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    proc.stdin.on("error", () => {});
    let fallo: unknown;
    // spawn failures (ENOENT) may never emit "close".
    const cerrado = new Promise<number | null>((r) => {
      proc.on("close", r);
      proc.on("error", (err) => {
        fallo ??= err;
        r(null);
      });
    });
    const escrito = escribir(proc.stdin).catch((err: unknown) => {
      fallo = err;
      proc.kill();
    });
    void cerrado.then((codigo) => {
      void escrito.then(() => {
        if (fallo) return reject(fallo);
        if (codigo !== 0)
          return reject(
            new ErrorProceso(
              `${p.comando} terminó con código ${codigo}:\n${stderr.trim()}`,
              codigo,
              "",
            ),
          );
        resolve();
      });
    });
  });
}

// Received under a temporary name and only moved into place in a second
// command, once the Panel knows the whole file arrived: a cut connection ends
// the first one as if the file were complete.
export async function subirAVolumenRemoto(
  destino: Destino,
  base: string,
  ruta: string,
  escribir: (stdin: Writable) => Promise<void>,
): Promise<void> {
  const id = randomUUID();
  const comprobar = `sin_enlaces /v "$1" || exit ${CODIGO_ENLACE}
t="$1.subiendo-$2"`;
  try {
    await correrConEntrada(
      enVolumenRemoto(
        destino,
        base,
        `${comprobar}
[ -d "$(dirname "$1")" ] || exit ${CODIGO_NO_EXISTE}
trap 'rm -f "$t"' EXIT; cat > "$t"; trap - EXIT`,
        [ruta, id],
        { entrada: true },
      ),
      escribir,
    );
    await correr(
      enVolumenRemoto(
        destino,
        base,
        `${comprobar}
[ -f "$t" ] || exit ${CODIGO_NO_EXISTE}
${DUENO_REMOTO}; chown "$o" "$t"; mv -f "$t" "$1"`,
        [ruta, id],
      ),
    );
  } catch (err) {
    await correr(
      enVolumenRemoto(destino, base, `${comprobar}\nrm -f "$t"`, [ruta, id]),
    ).catch(() => {});
    throw err;
  }
}

// Streams one regular file out of the Volumen; fails at the end when the
// command did, so a cut download never passes for a complete one.
export async function* leerDeVolumenRemoto(
  destino: Destino,
  base: string,
  ruta: string,
): AsyncGenerator<Uint8Array> {
  const p = enVolumenRemoto(
    destino,
    base,
    `sin_enlaces /v "$1" || exit ${CODIGO_ENLACE}
if [ -L "$1" ] || [ ! -f "$1" ]; then exit ${CODIGO_NO_EXISTE}; fi
cat "$1"`,
    [ruta],
  );
  const proc = spawn(p.comando, p.args, {
    env: entorno(p.env),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
  let fallo: Error | undefined;
  const cierre = new Promise<number | null>((resolve) => {
    proc.on("error", (err) => {
      fallo = err;
      resolve(null);
    });
    proc.on("close", resolve);
  });
  try {
    for await (const trozo of proc.stdout) yield trozo as Buffer;
    const codigo = await cierre;
    if (fallo) throw fallo;
    if (codigo !== 0)
      throw new ErrorProceso(
        `No se pudo leer ${ruta}: ${stderr.trim()}`,
        codigo,
        "",
      );
  } finally {
    if (proc.exitCode === null) proc.kill();
  }
}

// What the file manager answers when an operation on a Servidor fails: a
// path through a link or not there is the request's fault; anything else
// (no connection, Docker down) gets porDefecto.
export function respuestaErrorRemoto(
  err: unknown,
  porDefecto: Response,
): Response {
  if (err instanceof ErrorProceso && err.codigo === CODIGO_ENLACE)
    return new Response("Invalid path", { status: 400 });
  if (err instanceof ErrorProceso && err.codigo === CODIGO_NO_EXISTE)
    return new Response("Not Found", { status: 404 });
  return porDefecto;
}
