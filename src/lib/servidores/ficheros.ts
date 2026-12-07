import path from "node:path";
import { ejecutar, ErrorProceso, type Proceso } from "@/lib/backups/procesos";

type Remoto = (p: Proceso) => Proceso;

// Exit code the scripts use for "not there": ssh itself fails with 255 and
// cat with 1, so a missing file is never mistaken for a lost connection.
const NO_EXISTE = 3;

// Each operation is a small sh script; the path travels as $1, never inside
// the script, and the remote shell receives every word quoted.
function ejecutarSh(
  remoto: Remoto,
  script: string,
  args: string[],
  entrada?: string,
) {
  const p = remoto({ comando: "sh", args: ["-c", script, "sh", ...args] });
  return ejecutar(p.comando, p.args, { env: p.env, entrada });
}

// Only below the root, never the root itself, and already normalised: a
// "..", a "//" or a trailing slash is refused rather than resolved.
function comprobarRuta(ruta: string, raiz: string): string {
  const valida =
    !/[\0-\x1f]/.test(ruta) &&
    path.posix.normalize(ruta) === ruta &&
    ruta.startsWith(`${raiz}/`) &&
    ruta.length > raiz.length + 1;
  if (!valida)
    throw new Error(
      `Ruta no permitida en el servidor: ${JSON.stringify(ruta)}`,
    );
  return ruta;
}

export function ficherosPorSsh(remoto: Remoto, raiz = "/var/vicagr") {
  const sh = (script: string, ruta: string, entrada?: string) =>
    ejecutarSh(remoto, script, [comprobarRuta(ruta, raiz)], entrada);
  return {
    async escribir(
      ruta: string,
      contenido: string,
      opciones: { modo?: number } = {},
    ): Promise<void> {
      // Written aside and renamed: a cut connection never leaves a compose
      // or an .env half written, and the permissions are set before the
      // file appears under its name.
      const chmod =
        opciones.modo === undefined
          ? ""
          : `chmod ${(opciones.modo & 0o777).toString(8)} "$t"; `;
      await sh(
        'set -e; mkdir -p "$(dirname "$1")"; t="$1.vicagr-tmp"; ' +
          `trap 'rm -f "$t"' EXIT; umask 077; cat > "$t"; ${chmod}` +
          'mv -f "$t" "$1"',
        ruta,
        contenido,
      );
    },
    async leer(ruta: string): Promise<string | null> {
      try {
        return await sh(`[ -e "$1" ] || exit ${NO_EXISTE}; cat "$1"`, ruta);
      } catch (err) {
        if (err instanceof ErrorProceso && err.codigo === NO_EXISTE)
          return null;
        throw err;
      }
    },
    async existe(ruta: string): Promise<boolean> {
      const salida = await sh('[ -e "$1" ] && echo si || echo no', ruta);
      return salida.trim() === "si";
    },
    async listar(carpeta: string): Promise<string[]> {
      const salida = await sh('[ -d "$1" ] || exit 0; ls -A "$1"', carpeta);
      return salida.split("\n").filter(Boolean);
    },
    async borrar(ruta: string): Promise<void> {
      await sh('rm -rf -- "$1"', ruta);
    },
  };
}
