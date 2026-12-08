import { lstat } from "fs/promises";
import path from "path";
import type { Destino } from "@/lib/destino";
import { ejecutar, ErrorProceso } from "./procesos";

export type EstadoRuta = "ok" | "enlace" | "no_carpeta" | "no_existe";

// Comparing the host path as text is not enough: a repo can version
// `data -> /etc` and Docker follows the link when mounting, so every
// component is checked with lstat on the host root mounted in the Panel.
export async function comprobarRuta(
  origen: string,
  raiz = "/hostroot",
): Promise<EstadoRuta> {
  if (!path.posix.isAbsolute(origen)) return "no_existe";
  const partes = path.posix.normalize(origen).split("/").filter(Boolean);
  let actual = raiz;
  for (const [i, parte] of partes.entries()) {
    actual = path.join(actual, parte);
    const info = await lstat(actual).catch(() => null);
    if (!info) return "no_existe";
    if (info.isSymbolicLink()) return "enlace";
    if (!info.isDirectory())
      return i === partes.length - 1 ? "no_carpeta" : "no_existe";
  }
  return "ok";
}

const CODIGOS: Record<number, EstadoRuta> = {
  3: "no_existe",
  4: "enlace",
  5: "no_carpeta",
};

// The same walk as comprobarRuta, done on the Servidor as its SSH user. The
// path travels as an argument, never inside the script.
const SCRIPT_RUTA = `p=$1 c=
set -f; IFS=/
for x in $p; do
  [ -n "$x" ] || continue
  c=$c/$x
  [ -L "$c" ] && exit 4
  [ -e "$c" ] || exit 3
  if [ ! -d "$c" ]; then [ "$c" = "$p" ] && exit 5; exit 3; fi
done
exit 0`;

export async function comprobarRutaEn(
  destino: Pick<Destino, "servidorId" | "proceso">,
  origen: string,
): Promise<EstadoRuta> {
  if (destino.servidorId === null) return comprobarRuta(origen);
  if (!path.posix.isAbsolute(origen)) return "no_existe";
  const limpia = path.posix.normalize(origen).replace(/(.)\/+$/, "$1");
  const p = destino.proceso({
    comando: "sh",
    args: ["-c", SCRIPT_RUTA, "sh", limpia],
  });
  try {
    await ejecutar(p.comando, p.args, { env: p.env });
    return "ok";
  } catch (err) {
    const estado =
      err instanceof ErrorProceso && err.codigo !== null
        ? CODIGOS[err.codigo]
        : undefined;
    if (estado) return estado;
    throw err;
  }
}
