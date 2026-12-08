import { destinoDe } from "@/lib/docker/destinoRemoto";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { notificarFalloBackup } from "@/lib/notificaciones";
import { hashClave } from "./comandos";
import { cargarConfigResuelta, conRestic } from "./configuracion";
import { detectarProyecto } from "./deteccion";
import { motivoDeFallo, soltarOperacion, tomarOperacion } from "./operacion";
import type { Retencion } from "./repositorio";
import {
  listarSnapshotsProyectos,
  olvidar,
  podar,
  type Restic,
  type SnapshotProyecto,
} from "./restic";

const log = logger.child({ module: "backups" });

const DIA_MS = 24 * 60 * 60 * 1000;
const GRACIA_PURGA_MS = 30 * DIA_MS;

export type PlanRetencion = {
  olvidos: { etiquetas: string[]; politica: "programadas" | "30d" }[];
  purgas: string[];
};

function ultimaFecha(snaps: SnapshotProyecto[]): number {
  return Math.max(...snaps.map((s) => s.fecha.getTime()));
}

export function planRetencion(
  snaps: SnapshotProyecto[],
  ctx: {
    proyectosExistentes: Set<string>;
    detectados: Map<string, Set<string> | null>;
    ahora: Date;
  },
): PlanRetencion {
  const limite = ctx.ahora.getTime() - GRACIA_PURGA_MS;
  const porProyecto = new Map<string, SnapshotProyecto[]>();
  for (const s of snaps) {
    porProyecto.set(s.proyectoId, [
      ...(porProyecto.get(s.proyectoId) ?? []),
      s,
    ]);
  }

  const plan: PlanRetencion = { olvidos: [], purgas: [] };
  for (const [proyectoId, delProyecto] of porProyecto) {
    if (!ctx.proyectosExistentes.has(proyectoId)) {
      // Aged by the newest snapshot of the whole Proyecto (stricter than per
      // pair, on purpose).
      if (ultimaFecha(delProyecto) < limite) {
        plan.purgas.push(...delProyecto.map((s) => s.id));
      }
      continue;
    }
    // null (or missing) means detection failed: never purge on that basis.
    const hashes = ctx.detectados.get(proyectoId) ?? null;
    const porElemento = new Map<string, SnapshotProyecto[]>();
    for (const s of delProyecto) {
      porElemento.set(s.hashElemento, [
        ...(porElemento.get(s.hashElemento) ?? []),
        s,
      ]);
    }
    for (const [hash, delElemento] of porElemento) {
      if (hashes && !hashes.has(hash) && ultimaFecha(delElemento) < limite) {
        plan.purgas.push(...delElemento.map((s) => s.id));
        continue;
      }
      const base = [`p:${proyectoId}`, `e:${hash}`];
      plan.olvidos.push({
        etiquetas: [...base, "o:programado"],
        politica: "programadas",
      });
      for (const origen of ["manual", "antes_de_restaurar"] as const) {
        if (delElemento.some((s) => s.origen === origen)) {
          plan.olvidos.push({
            etiquetas: [...base, `o:${origen}`],
            politica: "30d",
          });
        }
      }
    }
  }
  return plan;
}

// Never prunes: the daily cycle runs a single prune afterwards.
export async function aplicarRetencionProyectos(
  r: Restic,
  retencion: Retencion,
): Promise<void> {
  const snaps = await listarSnapshotsProyectos(r);
  const proyectos = await prisma.proyecto.findMany({
    select: {
      id: true,
      nombre: true,
      servidorId: true,
      cliente: { select: { slug: true } },
    },
  });
  const detectados = new Map<string, Set<string> | null>();
  for (const p of proyectos) {
    // A Servidor that cannot be reached is an unknown detection: nothing of
    // its Proyectos is purged that night.
    const destino = await destinoDe(p).catch(() => null);
    if (!destino) {
      detectados.set(p.id, null);
      continue;
    }
    const d = await detectarProyecto(p.cliente.slug, p.nombre, destino);
    detectados.set(
      p.id,
      // Elements in noCopiados may still exist (symlink, unreadable): never
      // purge their last copies on a partial detection.
      d.valida && d.noCopiados.length === 0
        ? new Set(d.elementos.map((e) => hashClave(e.clave)))
        : null,
    );
  }
  // Brake: an empty Proyecto table with Proyecto snapshots looks like a wrong
  // database, not a mass deletion.
  const frenar = proyectos.length === 0 && snaps.length > 0;
  if (frenar) {
    log.warn(
      "Sin Proyectos en la BD: no se purgan copias de Proyectos eliminados",
    );
  }
  const plan = planRetencion(snaps, {
    proyectosExistentes: new Set(
      frenar ? snaps.map((s) => s.proyectoId) : proyectos.map((p) => p.id),
    ),
    detectados,
    ahora: new Date(),
  });
  const pasos = plan.olvidos.map(
    (o) => () =>
      olvidar(
        r,
        o.politica === "programadas"
          ? { ...o, politica: o.politica, retencion }
          : { ...o, politica: o.politica },
      ),
  );
  if (plan.purgas.length > 0) {
    pasos.push(() =>
      olvidar(r, { etiquetas: [], politica: "todo", ids: plan.purgas }),
    );
  }
  // One failed group (a stale lock, a bad tag) must not leave the others to
  // grow; a cancellation or a hung destination stops at once instead.
  const fallos: string[] = [];
  for (const paso of pasos) {
    try {
      await paso();
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") throw err;
      log.error(
        { err },
        "No se pudo aplicar la retención a un grupo de copias",
      );
      fallos.push(err instanceof Error ? err.message : String(err));
    }
  }
  if (fallos.length > 0) {
    throw new Error(
      `Retención de Proyectos incompleta (${fallos.length} de ${pasos.length}):\n${fallos.join("\n")}`,
    );
  }
}

// The lock is taken synchronously so a busy destination fails the caller at once.
export async function iniciarPurgaProyecto(
  proyectoId: string,
  // "<cliente>/<proyecto>": the row is already gone when this fails.
  nombre: string,
): Promise<void> {
  const controlador = tomarOperacion();
  void (async () => {
    try {
      const config = await cargarConfigResuelta();
      await conRestic(config, controlador.signal, async (r) => {
        const snaps = await listarSnapshotsProyectos(r, proyectoId);
        await olvidar(r, {
          etiquetas: [],
          politica: "todo",
          ids: snaps.map((s) => s.id),
        });
        await podar(r);
      });
    } catch (err) {
      log.error({ err, proyectoId }, "No se pudieron borrar las copias");
      // Whoever ticked the box believes they are gone.
      await notificarFalloBackup({
        operacion: "borrado",
        origen: "manual",
        error: `${motivoDeFallo(err, controlador.signal)}\nSe borrarán solas a los 30 días.`,
        proyecto: nombre,
      });
    } finally {
      soltarOperacion();
    }
  })();
}
