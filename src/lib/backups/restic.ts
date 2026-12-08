import { z } from "zod";
import { ErrorProceso, ejecutar, type Proceso } from "./procesos";
import type { Retencion } from "./repositorio";

export type Restic = {
  env: Record<string, string>;
  args: string[];
  signal?: AbortSignal;
};
export type Snapshot = { id: string; fecha: Date; bytes: number | null };

const ETIQUETA = "panel";
const HOST = "vicagr-panel";
// restic exit codes (0.17+): 10 = repository does not exist, 12 = wrong password.
const SIN_REPOSITORIO = 10;
const CLAVE_INCORRECTA = 12;

// restic --json prints a status line about every second while it works, so five
// silent minutes mean the destination went away mid-transfer.
export const INACTIVIDAD_MS = 5 * 60 * 1000;

// Every status line stays in memory until the command ends: one every 5 s
// instead of every second, still well inside INACTIVIDAD_MS.
const PROGRESO = { RESTIC_PROGRESS_FPS: "0.2" };

// forget and prune print nothing while they work, so they get a plain time
// limit instead: a hung destination would otherwise hold the backups lock
// for good.
export const LIMITE_RETENCION_MS = 30 * 60 * 1000;
export const LIMITE_PODA_MS = 3 * 60 * 60 * 1000;

function conLimite(r: Restic, ms: number): Restic {
  const limite = AbortSignal.timeout(ms);
  return {
    ...r,
    signal: r.signal ? AbortSignal.any([r.signal, limite]) : limite,
  };
}

function restic(
  r: Restic,
  args: string[],
  cwd?: string,
  inactividadMs?: number,
): Promise<string> {
  return ejecutar("restic", [...r.args, ...args], {
    env: inactividadMs ? { ...r.env, ...PROGRESO } : r.env,
    signal: r.signal,
    ...(cwd ? { cwd } : {}),
    ...(inactividadMs ? { inactividadMs } : {}),
  });
}

const resumenSchema = z.object({
  message_type: z.literal("summary"),
  snapshot_id: z.string(),
  data_added: z.number(),
});

export function parsearResumenBackup(salida: string): {
  snapshotId: string;
  bytesAnadidos: number;
} {
  for (const linea of salida.trim().split("\n").reverse()) {
    const r = resumenSchema.safeParse(JSON.parse(linea));
    if (r.success) {
      return {
        snapshotId: r.data.snapshot_id,
        bytesAnadidos: r.data.data_added,
      };
    }
  }
  throw new Error("restic no devolvió el resumen de la copia");
}

const snapshotsSchema = z.array(
  z.object({
    id: z.string(),
    time: z.string(),
    summary: z.object({ total_bytes_processed: z.number() }).optional(),
  }),
);

export function parsearSnapshots(salida: string): Snapshot[] {
  return snapshotsSchema
    .parse(JSON.parse(salida))
    .map((s) => ({
      id: s.id,
      fecha: new Date(s.time),
      bytes: s.summary?.total_bytes_processed ?? null,
    }))
    .sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
}

export async function abrirOInicializar(
  r: Restic,
): Promise<"existente" | "inicializado"> {
  try {
    await restic(r, ["cat", "config"]);
    return "existente";
  } catch (err) {
    if (err instanceof ErrorProceso && err.codigo === SIN_REPOSITORIO) {
      await restic(r, ["init"]);
      return "inicializado";
    }
    if (err instanceof ErrorProceso && err.codigo === CLAVE_INCORRECTA) {
      throw new Error("La clave no abre el repositorio existente");
    }
    throw err;
  }
}

export async function crearSnapshot(
  r: Restic,
  carpeta: string,
): Promise<{ snapshotId: string; bytesAnadidos: number }> {
  const salida = await restic(
    r,
    ["backup", "--json", "--tag", ETIQUETA, "--host", HOST, "."],
    carpeta,
    INACTIVIDAD_MS,
  );
  return parsearResumenBackup(salida);
}

// A forget without any --keep-* keeps nothing it is told to drop: at least the
// daily copies always stay.
export function argsRetencion(r: Retencion): string[] {
  if (r.diarias < 1)
    throw new Error("La retención debe guardar al menos una copia diaria");
  return (
    [
      ["--keep-daily", r.diarias],
      ["--keep-weekly", r.semanales],
      ["--keep-monthly", r.mensuales],
    ] as const
  )
    .filter(([, n]) => n > 0)
    .flatMap(([opcion, n]) => [opcion, String(n)]);
}

export async function aplicarRetencion(
  r: Restic,
  retencion: Retencion,
): Promise<void> {
  await restic(conLimite(r, LIMITE_RETENCION_MS), [
    "forget",
    "--json",
    "--tag",
    ETIQUETA,
    "--group-by",
    "host,tags",
    ...argsRetencion(retencion),
  ]);
}

export async function crearSnapshotStdin(
  r: Restic,
  p: { proceso: Proceso; nombre: string; etiquetas: string[] },
): Promise<{ snapshotId: string; bytesAnadidos: number }> {
  const salida = await restic(r, [
    "backup",
    "--json",
    "--quiet",
    "--host",
    HOST,
    ...p.etiquetas.flatMap((e) => ["--tag", e]),
    "--stdin-filename",
    p.nombre,
    "--stdin-from-command",
    "--",
    p.proceso.comando,
    ...p.proceso.args,
  ]);
  return parsearResumenBackup(salida);
}

export type SnapshotProyecto = {
  id: string;
  fecha: Date;
  bytes: number | null;
  ruta: string;
  proyectoId: string;
  hashElemento: string;
  backupId: string;
  origen: "programado" | "manual" | "antes_de_restaurar";
};

const origenSchema = z.enum(["programado", "manual", "antes_de_restaurar"]);

const snapshotsProyectoSchema = z.array(
  z.object({
    id: z.string(),
    time: z.string(),
    paths: z.array(z.string()).default([]),
    tags: z.array(z.string()).default([]),
    summary: z.object({ total_bytes_processed: z.number() }).optional(),
  }),
);

function valorEtiqueta(tags: string[], prefijo: string): string | undefined {
  return tags.find((t) => t.startsWith(prefijo))?.slice(prefijo.length);
}

export function parsearSnapshotsProyectos(salida: string): SnapshotProyecto[] {
  const resultado: SnapshotProyecto[] = [];
  for (const s of snapshotsProyectoSchema.parse(JSON.parse(salida))) {
    const proyectoId = valorEtiqueta(s.tags, "p:");
    const hashElemento = valorEtiqueta(s.tags, "e:");
    const backupId = valorEtiqueta(s.tags, "c:");
    const origen = origenSchema.safeParse(valorEtiqueta(s.tags, "o:"));
    const ruta = s.paths[0];
    if (!proyectoId || !hashElemento || !backupId || !origen.success || !ruta) {
      continue;
    }
    resultado.push({
      id: s.id,
      fecha: new Date(s.time),
      bytes: s.summary?.total_bytes_processed ?? null,
      ruta,
      proyectoId,
      hashElemento,
      backupId,
      origen: origen.data,
    });
  }
  return resultado.sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
}

export async function listarSnapshotsProyectos(
  r: Restic,
  proyectoId?: string,
): Promise<SnapshotProyecto[]> {
  return parsearSnapshotsProyectos(
    await restic(r, [
      "snapshots",
      "--json",
      "--no-lock",
      "--tag",
      proyectoId ? `proyecto,p:${proyectoId}` : "proyecto",
    ]),
  );
}

export async function olvidar(
  r: Restic,
  p:
    | { etiquetas: string[]; politica: "programadas"; retencion: Retencion }
    | { etiquetas: string[]; politica: "30d" }
    | { etiquetas: string[]; politica: "todo"; ids?: string[] },
): Promise<void> {
  const conTope = conLimite(r, LIMITE_RETENCION_MS);
  if (p.politica === "todo") {
    // Never by tag alone: the caller names exactly what goes.
    if (!p.ids?.length) return;
    await restic(conTope, ["forget", "--json", ...p.ids]);
    return;
  }
  await restic(conTope, [
    "forget",
    "--json",
    "--tag",
    p.etiquetas.join(","),
    "--group-by",
    "host,paths",
    ...(p.politica === "programadas"
      ? argsRetencion(p.retencion)
      : ["--keep-within", "30d"]),
  ]);
}

export async function podar(r: Restic): Promise<void> {
  await restic(conLimite(r, LIMITE_PODA_MS), ["prune"]);
}

export function volcarSnapshot(
  r: Restic,
  snapshotId: string,
  ruta: string,
): Proceso {
  return {
    comando: "restic",
    args: [...r.args, "dump", snapshotId, ruta],
    env: r.env,
  };
}

export async function listarSnapshots(r: Restic): Promise<Snapshot[]> {
  return parsearSnapshots(
    // Read-only listing: without a lock it does not fail while a copy prunes.
    await restic(r, ["snapshots", "--json", "--tag", ETIQUETA, "--no-lock"]),
  );
}

export async function restaurarSnapshot(
  r: Restic,
  snapshotId: string,
  destino: string,
): Promise<void> {
  await restic(
    r,
    ["restore", snapshotId, "--json", "--target", destino],
    undefined,
    INACTIVIDAD_MS,
  );
}

// restic keeps retrying an unreachable or misconfigured backend for ~15 min and
// only reports when killed; its last retry line says why.
export function resumirErrorRestic(salida: string): string | null {
  const reintentos = [
    ...salida.matchAll(/returned error, retrying after [^:]+: (.*)$/gm),
  ];
  return reintentos.at(-1)?.[1] ?? null;
}

export const LIMITE_CONSULTA_MS = 30_000;

export function mensajeSinRespuesta(err: unknown): string | null {
  if (!(err instanceof Error) || err.name !== "AbortError") return null;
  const motivo = resumirErrorRestic(err.message);
  return `El destino no responde (${LIMITE_CONSULTA_MS / 1000} s)${motivo ? `: ${motivo}` : ""}`;
}

// Fails in seconds when the destination is down, instead of after restic's
// ~15 minutes of retries.
export async function comprobarDestino(r: Restic): Promise<void> {
  const limite = AbortSignal.timeout(LIMITE_CONSULTA_MS);
  const signal = r.signal ? AbortSignal.any([r.signal, limite]) : limite;
  try {
    await restic({ ...r, signal }, ["cat", "config"]);
  } catch (err) {
    const mensaje = r.signal?.aborted ? null : mensajeSinRespuesta(err);
    throw mensaje ? new Error(mensaje) : err;
  }
}
