import { logger } from "@/lib/logger";
import { notificarFalloBackup } from "@/lib/notificaciones";
import { prisma } from "@/lib/prisma";
import { iniciarCicloDiario } from "./ciclo";
import { hayOperacionEnCurso } from "./operacion";
import { inicioDelDia, tocaCopia } from "./programacion";

const log = logger.child({ module: "backups" });
const global = globalThis as unknown as { programadorBackups?: NodeJS.Timeout };

export async function comprobarProgramacion(
  ahora = new Date(),
): Promise<boolean> {
  try {
    if (hayOperacionEnCurso()) return false;
    const config = await prisma.configuracionBackup.findUnique({
      where: { id: "default" },
    });
    if (
      !config?.habilitado ||
      !config.claveConfirmadaEn ||
      !config.repositorioInicializadoEn
    ) {
      return false;
    }
    const ultimo = await prisma.backup.findFirst({
      where: { operacion: "copia", origen: "programado", proyectoId: null },
      orderBy: { iniciadoEn: "desc" },
      select: { iniciadoEn: true },
    });
    if (!tocaCopia(ahora, config.hora, ultimo?.iniciadoEn ?? null))
      return false;
    await iniciarCicloDiario();
    return true;
  } catch (err) {
    log.error({ err }, "No se pudo lanzar la copia programada");
    return false;
  }
}

export const MARGEN_NO_EJECUTADA_MS = 2 * 60 * 60 * 1000;

// Failed copies already warn; this is for the day the cycle never started:
// the kit left unconfirmed after a change of destination, a long restore
// holding the lock, a stuck scheduler. Once a day at most.
export async function comprobarCopiaNoEjecutada(
  ahora = new Date(),
): Promise<boolean> {
  try {
    const config = await prisma.configuracionBackup.findUnique({
      where: { id: "default" },
    });
    if (!config?.habilitado) return false;
    const inicio = inicioDelDia(ahora, config.hora);
    if (ahora.getTime() < inicio.getTime() + MARGEN_NO_EJECUTADA_MS)
      return false;
    if (config.avisoNoEjecutadaEn && config.avisoNoEjecutadaEn >= inicio)
      return false;
    const empezada = await prisma.backup.findFirst({
      where: {
        operacion: "copia",
        origen: "programado",
        proyectoId: null,
        iniciadoEn: { gte: inicio },
      },
      select: { id: true },
    });
    if (empezada) return false;
    const motivo = !config.repositorioInicializadoEn
      ? "el destino no está configurado"
      : !config.claveConfirmadaEn
        ? "falta confirmar que has guardado el kit de recuperación"
        : hayOperacionEnCurso()
          ? "otra copia o restauración sigue en curso"
          : null;
    const hora = `${String(config.hora).padStart(2, "0")}:00`;
    await prisma.configuracionBackup.update({
      where: { id: "default" },
      data: { avisoNoEjecutadaEn: ahora },
    });
    await notificarFalloBackup({
      operacion: "copia",
      origen: "programado",
      error: `La copia diaria de las ${hora} no se ha ejecutado${motivo ? `: ${motivo}` : ""}`,
    });
    return true;
  } catch (err) {
    log.error({ err }, "No se pudo comprobar si la copia diaria se ejecutó");
    return false;
  }
}

// Launching first: a copy that starts now is not a missed one.
async function comprobar(): Promise<void> {
  await comprobarProgramacion();
  await comprobarCopiaNoEjecutada();
}

// The state lives in the database, so a restart neither skips nor repeats a day.
export function iniciarProgramador(): void {
  if (global.programadorBackups) return;
  void comprobar();
  global.programadorBackups = setInterval(() => void comprobar(), 60_000);
}
