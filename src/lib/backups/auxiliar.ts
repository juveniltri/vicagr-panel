import { hashClave, IMAGEN_AUXILIAR } from "./comandos";
import { ejecutar, ErrorProceso, type Proceso } from "./procesos";

export { IMAGEN_AUXILIAR };

const PREFIJO = "vicagr-backup-";

export function nombreAuxiliar(backupId: string, clave: string): string {
  return `${PREFIJO}${backupId}-${hashClave(clave)}`;
}

// Killing the docker CLI does not stop the container it started, so aborted
// copies remove the auxiliary container by name.
// A hung Docker daemon must not hold the copy (and its lock) forever.
export const LIMITE_ELIMINAR_MS = 60_000;

// enDestino launches it on the Servidor the container runs on.
export async function eliminarAuxiliar(
  nombre: string,
  enDestino: (p: Proceso) => Proceso = (p) => p,
): Promise<void> {
  const p = enDestino({ comando: "docker", args: ["rm", "-f", nombre] });
  try {
    await ejecutar(p.comando, p.args, {
      env: p.env,
      signal: AbortSignal.timeout(LIMITE_ELIMINAR_MS),
    });
  } catch (err) {
    const texto =
      err instanceof ErrorProceso ? `${err.message}\n${err.salida}` : "";
    if (!/No such container/i.test(texto)) throw err;
  }
}

export async function limpiarAuxiliaresHuerfanos(): Promise<number> {
  const salida = await ejecutar(
    "docker",
    // Docker's name filter is an unanchored regex.
    ["ps", "-a", "--filter", `name=^${PREFIJO}`, "-q"],
    {},
  );
  const ids = salida.split(/\s+/).filter(Boolean);
  if (ids.length === 0) return 0;
  await ejecutar("docker", ["rm", "-f", ...ids], {});
  return ids.length;
}
