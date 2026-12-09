import type { Destino } from "@/lib/destino";
import { destinoDe } from "@/lib/docker/destinoRemoto";
import { logger } from "@/lib/logger";
import { notificarFalloBackup } from "@/lib/notificaciones";
import { prisma } from "@/lib/prisma";
import type { OrigenCopia } from "./comandos";
import { cargarConfigResuelta, conRestic } from "./configuracion";
import { copiarPanel, registrarFalloSinIniciar } from "./copia";
import { copiarProyecto, type ResultadoElemento } from "./copiaProyecto";
import { detectarProyecto, type Deteccion } from "./deteccion";
import { motivoDeFallo, soltarOperacion, tomarOperacion } from "./operacion";
import type { ConfigResuelta } from "./repositorio";
import {
  aplicarRetencion,
  comprobarDestino,
  podar,
  type Restic,
} from "./restic";
import { aplicarRetencionProyectos } from "./retencionProyectos";

const log = logger.child({ module: "backups" });

export class NadaQueCopiar extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NadaQueCopiar";
  }
}

// Docker of the Proyecto's machine could not be asked: unlike «nothing to
// copy», the copy is due and did not happen.
export class SinAccesoDocker extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SinAccesoDocker";
  }
}

const SIN_CONTENEDORES =
  "No hay nada que copiar: el Proyecto no tiene contenedores";
const SIN_INCLUIDOS =
  "No hay nada que copiar: ninguna BD ni carpeta de datos incluida";
const ELEMENTO_SIN_CERRAR = "No se pudo registrar el resultado del elemento";

const SELECCION_PROYECTO = {
  id: true,
  nombre: true,
  servidorId: true,
  cliente: { select: { slug: true } },
} as const;

type ProyectoCopia = {
  id: string;
  nombre: string;
  clienteSlug: string;
  servidorId: string | null;
};
type Preparado = {
  proyecto: ProyectoCopia;
  destino: Destino;
  deteccion: Deteccion;
  incluidos: (clave: string) => boolean;
};

const nombreDe = (p: ProyectoCopia) => `${p.clienteSlug}/${p.nombre}`;

function proyectoDe(p: {
  id: string;
  nombre: string;
  servidorId: string | null;
  cliente: { slug: string };
}): ProyectoCopia {
  return {
    id: p.id,
    nombre: p.nombre,
    clienteSlug: p.cliente.slug,
    servidorId: p.servidorId,
  };
}

// Returns why there is nothing to copy, or what to copy. Throws
// SinAccesoDocker when it cannot tell.
async function preparar(proyecto: ProyectoCopia): Promise<Preparado | string> {
  let destino: Destino;
  try {
    destino = await destinoDe(proyecto);
  } catch (err) {
    throw new SinAccesoDocker(
      `No se pudo conectar con el servidor del Proyecto: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const deteccion = await detectarProyecto(
    proyecto.clienteSlug,
    proyecto.nombre,
    destino,
  );
  if (deteccion.error) throw new SinAccesoDocker(deteccion.error);
  if (!deteccion.valida) return SIN_CONTENEDORES;
  const excluidos = await prisma.elementoBackup.findMany({
    where: { proyectoId: proyecto.id, incluido: false },
    select: { clave: true },
  });
  const fuera = new Set(excluidos.map((e) => e.clave));
  const incluidos = (clave: string) => !fuera.has(clave);
  if (!deteccion.elementos.some((e) => incluidos(e.clave))) {
    return SIN_INCLUIDOS;
  }
  return { proyecto, destino, deteccion, incluidos };
}

function crearFila(proyecto: ProyectoCopia, origen: OrigenCopia) {
  return prisma.backup.create({
    data: {
      operacion: "copia",
      origen,
      proyectoId: proyecto.id,
      proyectoNombre: nombreDe(proyecto),
    },
  });
}

function copiar(
  prep: Preparado,
  backupId: string,
  origen: OrigenCopia,
  restic: Restic,
): Promise<ResultadoElemento[]> {
  return copiarProyecto({
    proyecto: prep.proyecto,
    backupId,
    origen,
    restic,
    deteccion: prep.deteccion,
    incluidos: prep.incluidos,
    enDestino: prep.destino.proceso,
  });
}

// One warning per Proyecto, listing every failed element.
async function cerrarFila(
  backupId: string,
  proyecto: ProyectoCopia,
  origen: OrigenCopia,
  resultado: ResultadoElemento[] | string,
): Promise<void> {
  // copiarProyecto leaves an element en_curso when its closing update failed.
  // If this sweep fails too, some element may still be open: the copy cannot
  // count as good, but it must still be closed.
  const count = await prisma.elementoCopia
    .updateMany({
      where: { backupId, resultado: "en_curso" },
      data: { resultado: "error", error: ELEMENTO_SIN_CERRAR },
    })
    .then(
      (r) => r.count,
      (err: unknown) => {
        log.error({ err, backupId }, "No se pudieron cerrar los elementos");
        return 1;
      },
    );
  const fallidos =
    typeof resultado === "string"
      ? resultado
      : resultado
          .filter((r) => !r.ok)
          .map((r) => `${r.clave}: ${r.error}`)
          .join("\n");
  const error = fallidos || (count > 0 ? ELEMENTO_SIN_CERRAR : "");
  await prisma.backup.update({
    where: { id: backupId },
    data: error
      ? { resultado: "error", error, finalizadoEn: new Date() }
      : { resultado: "exito", finalizadoEn: new Date() },
  });
  if (error) {
    await notificarFalloBackup({
      operacion: "copia",
      origen,
      error,
      proyecto: nombreDe(proyecto),
    });
  }
}

async function copiarProyectoDelCiclo(
  proyecto: ProyectoCopia,
  restic: Restic,
  signal: AbortSignal,
): Promise<void> {
  try {
    const prep = await preparar(proyecto).catch((err: unknown) =>
      err instanceof SinAccesoDocker ? err : Promise.reject(err),
    );
    // Never deployed, stopped with `down` or all unticked: not a failure.
    if (typeof prep === "string") return;
    const fila = await crearFila(proyecto, "programado");
    // A Servidor down that night is a failed copy in the history, not a gap.
    const resultado =
      prep instanceof SinAccesoDocker
        ? prep.message
        : await copiar(prep, fila.id, "programado", restic).catch(
            (err: unknown) => motivoDeFallo(err, signal),
          );
    await cerrarFila(fila.id, proyecto, "programado", resultado);
  } catch (err) {
    log.error(
      { err, proyectoId: proyecto.id },
      "No se pudo copiar el Proyecto",
    );
    await notificarFalloBackup({
      operacion: "copia",
      origen: "programado",
      error: motivoDeFallo(err, signal),
      proyecto: nombreDe(proyecto),
    });
  }
}

async function ejecutarCiclo(
  panelId: string,
  config: ConfigResuelta,
  signal: AbortSignal,
): Promise<void> {
  try {
    await conRestic(config, signal, comprobarDestino);
  } catch (err) {
    // A dead destination would fail every element: one error, one warning.
    const error = motivoDeFallo(err, signal);
    await prisma.backup.update({
      where: { id: panelId },
      data: { resultado: "error", error, finalizadoEn: new Date() },
    });
    await notificarFalloBackup({
      operacion: "copia",
      origen: "programado",
      error,
    });
    return;
  }
  await copiarPanel(panelId, config, signal, {
    origen: "programado",
    comprobar: false,
    retencion: false,
  });
  await conRestic(config, signal, async (r) => {
    const proyectos = await prisma.proyecto.findMany({
      where: { backupsHabilitados: true },
      select: SELECCION_PROYECTO,
    });
    for (const p of proyectos) {
      if (signal.aborted) break;
      await copiarProyectoDelCiclo(proyectoDe(p), r, signal);
    }
    if (signal.aborted) return;
    await aplicarRetencion(r, config.retencion);
    await aplicarRetencionProyectos(r, config.retencion);
    // Retention never prunes: one prune for the whole cycle.
    await podar(r);
  });
}

export async function iniciarCicloDiario(): Promise<{ id: string }> {
  let config: ConfigResuelta;
  try {
    config = await cargarConfigResuelta();
  } catch (err) {
    await registrarFalloSinIniciar(err);
    throw err;
  }
  const controller = tomarOperacion();
  const panel = await prisma.backup
    .create({ data: { operacion: "copia", origen: "programado" } })
    .catch((err: unknown) => {
      soltarOperacion();
      throw err;
    });
  void ejecutarCiclo(panel.id, config, controller.signal)
    .catch(async (err: unknown) => {
      log.error({ err }, "Ciclo diario de copias interrumpido");
      await notificarFalloBackup({
        operacion: "copia",
        origen: "programado",
        error: motivoDeFallo(err, controller.signal),
      });
    })
    .finally(() => soltarOperacion());
  return { id: panel.id };
}

export async function iniciarCopiaProyecto(
  proyectoId: string,
): Promise<{ id: string }> {
  const controller = tomarOperacion();
  const { signal } = controller;
  try {
    const config = await cargarConfigResuelta();
    const encontrado = await prisma.proyecto.findUnique({
      where: { id: proyectoId },
      select: SELECCION_PROYECTO,
    });
    if (!encontrado) throw new Error("El Proyecto no existe");
    const prep = await preparar(proyectoDe(encontrado));
    if (typeof prep === "string") throw new NadaQueCopiar(prep);
    const fila = await crearFila(prep.proyecto, "manual");
    void conRestic(config, signal, async (r) => {
      await comprobarDestino(r);
      return copiar(prep, fila.id, "manual", r);
    })
      .catch((err: unknown) => motivoDeFallo(err, signal))
      .then((resultado) =>
        cerrarFila(fila.id, prep.proyecto, "manual", resultado),
      )
      .catch(async (err: unknown) => {
        log.error({ err, proyectoId }, "No se pudo registrar la copia");
        // The history cannot say how it went, so the warning has to.
        await notificarFalloBackup({
          operacion: "copia",
          origen: "manual",
          error: `No se pudo registrar el resultado de la copia: ${motivoDeFallo(err, signal)}`,
          proyecto: nombreDe(prep.proyecto),
        });
      })
      .finally(() => soltarOperacion());
    return { id: fila.id };
  } catch (err) {
    soltarOperacion();
    throw err;
  }
}
