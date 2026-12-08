import { rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { sinValoresDeFilas } from "./comandos";

const log = logger.child({ module: "backups" });

// Read by whoever picks the local repository up (the NAS, by rsync).
export const FICHERO_ESTADO = "estado.json";

type Resultado = "en_curso" | "exito" | "error" | "cancelado";

type Resumen = {
  ultimaCorrecta: string | null;
  // Added to the repository by that copy (restic deduplicates): not its size.
  bytes: number | null;
  ultimoIntento: string | null;
  resultado: Resultado | null;
  error: string | null;
};

export type EstadoCopias = {
  version: 1;
  generado: string;
  // Who picks the repository up waits: an rsync during a prune may take half
  // a repository.
  copiaEnCurso: boolean;
  panel: Resumen;
  proyectos: (Resumen & { id: string; nombre: string; servidor: string })[];
};

async function resumen(proyectoId: string | null): Promise<Resumen> {
  const where = { operacion: "copia" as const, proyectoId };
  const [ultimo, correcta] = await Promise.all([
    prisma.backup.findFirst({
      where,
      orderBy: { iniciadoEn: "desc" },
      select: { iniciadoEn: true, resultado: true, error: true },
    }),
    prisma.backup.findFirst({
      where: { ...where, resultado: "exito" },
      orderBy: { iniciadoEn: "desc" },
      select: {
        iniciadoEn: true,
        finalizadoEn: true,
        bytesAnadidos: true,
        elementos: { select: { bytesAnadidos: true } },
      },
    }),
  ]);
  // A Proyecto copy keeps its bytes in its elements; the Panel's in its row.
  const porElemento = (correcta?.elementos ?? []).flatMap((e) =>
    e.bytesAnadidos === null ? [] : [e.bytesAnadidos],
  );
  const bytes =
    correcta?.bytesAnadidos ??
    (porElemento.length
      ? porElemento.reduce((a, b) => a + b, BigInt(0))
      : null);
  return {
    ultimaCorrecta:
      (correcta?.finalizadoEn ?? correcta?.iniciadoEn)?.toISOString() ?? null,
    bytes: bytes === null ? null : Number(bytes),
    ultimoIntento: ultimo?.iniciadoEn.toISOString() ?? null,
    resultado: ultimo?.resultado ?? null,
    error: ultimo?.error ? sinValoresDeFilas(ultimo.error) : null,
  };
}

export async function generarEstado(
  copiaEnCurso: boolean,
  ahora = new Date(),
): Promise<EstadoCopias> {
  const proyectos = await prisma.proyecto.findMany({
    where: { backupsHabilitados: true },
    select: {
      id: true,
      nombre: true,
      cliente: { select: { slug: true } },
      servidor: { select: { nombre: true } },
    },
    orderBy: { id: "asc" },
  });
  return {
    version: 1,
    generado: ahora.toISOString(),
    copiaEnCurso,
    panel: await resumen(null),
    proyectos: await Promise.all(
      proyectos.map(async (p) => ({
        id: p.id,
        nombre: `${p.cliente.slug}/${p.nombre}`,
        servidor: p.servidor?.nombre ?? "local",
        ...(await resumen(p.id)),
      })),
    ),
  };
}

async function escribir(copiaEnCurso: boolean): Promise<void> {
  const config = await prisma.configuracionBackup.findUnique({
    where: { id: "default" },
    select: { tipoDestino: true },
  });
  // Only a local repository is there to be picked up.
  if (config?.tipoDestino !== "local") return;
  const estado = await generarEstado(copiaEnCurso);
  // NOTE: loaded here, not at the top: the backups lock (operacion.ts) imports
  // this module, and importing @/env validates the whole environment.
  const { env } = await import("@/env");
  const destino = path.posix.join(env.BACKUPS_LOCAL_DIR, FICHERO_ESTADO);
  const temporal = `${destino}.tmp`;
  // Written aside and renamed: a reader never sees half a file.
  await writeFile(temporal, `${JSON.stringify(estado, null, 2)}\n`, {
    mode: 0o640,
  });
  await rename(temporal, destino);
}

let cola: Promise<void> = Promise.resolve();

// Never fails: estado.json is a convenience for whoever picks the copies up,
// not part of the copy. Writes run in order, so the last call wins.
export function actualizarEstado(copiaEnCurso: boolean): Promise<void> {
  cola = cola
    .then(() => escribir(copiaEnCurso))
    .catch((err: unknown) =>
      log.warn({ err }, "No se pudo escribir estado.json"),
    );
  return cola;
}
