import { estaRestaurando } from "@/lib/backups/restaurando";
import { shaDeRama } from "@/lib/docker/deploy";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { SONDEO_POR_DEFECTO } from "@/server/routers/configuracion";
import { descifrarClavePrivada } from "@/server/routers/credenciales";
import { lanzarDeploy } from "@/server/routers/proyectos";

// A Panel behind NAT never gets GitHub's webhooks: it asks for the head of
// each auto-deploy branch instead (`git ls-remote`, outgoing, with the
// Proyecto's deploy key). Where the webhook does arrive both run, and the
// second one finds the commit already deployed.

const log = logger.child({ module: "sondeo" });

const global = globalThis as unknown as {
  sondeo?: NodeJS.Timeout;
  sondeoEnCurso?: boolean;
  ultimoSondeo?: number;
};

// setInterval drifts by a few ms: a round due "now" must not wait a minute more.
const HOLGURA_MS = 5_000;

async function proyectosConAutoDeploy() {
  return prisma.proyecto.findMany({
    where: { autoDeployHabilitado: true, repositorioUrl: { not: null } },
    include: {
      cliente: true,
      credencial: true,
      rutas: { orderBy: { creadoEn: "asc" } },
    },
  });
}

type ProyectoSondeado = Awaited<
  ReturnType<typeof proyectosConAutoDeploy>
>[number];

async function sondearProyecto(p: ProyectoSondeado): Promise<void> {
  // Nothing is recorded, so the next round sees the same commit as new.
  if (p.estado === "deploying" || estaRestaurando(p.id)) return;

  const sha = await shaDeRama({
    clienteSlug: p.cliente.slug,
    proyectoNombre: p.nombre,
    repoUrl: p.repositorioUrl!,
    rama: p.rama,
    credencial: p.credencialId
      ? { clavePrivada: await descifrarClavePrivada(p.credencialId) }
      : undefined,
  });
  if (!sha) {
    log.warn(
      { proyectoId: p.id, rama: p.rama },
      "La rama del Proyecto no existe en el repositorio",
    );
    return;
  }
  if (sha === p.shaSondeado) return;

  // The first round only records where the branch is: enabling auto-deploy
  // or updating the Panel must not deploy on its own.
  if (p.shaSondeado !== null) {
    // A rollback is not undone: only a new head deploys, and not one that
    // the webhook or a manual deploy already took.
    const ultimo = await prisma.deploy.findFirst({
      where: { proyectoId: p.id, sha: { not: null } },
      orderBy: { iniciadoEn: "desc" },
      select: { sha: true },
    });
    if (ultimo?.sha !== sha) {
      log.info({ proyectoId: p.id, sha }, "Commit nuevo: deploy por sondeo");
      await lanzarDeploy(p, { rama: p.rama, sha, origen: "sondeo" });
    }
  }
  await prisma.proyecto.update({
    where: { id: p.id },
    data: { shaSondeado: sha },
  });
}

export async function sondearProyectos(): Promise<void> {
  for (const p of await proyectosConAutoDeploy()) {
    try {
      await sondearProyecto(p);
    } catch (err) {
      log.warn(
        { err, proyectoId: p.id },
        "No se pudo comprobar si hay commits nuevos",
      );
    }
  }
}

// Called every minute; the interval is read each time, so a change in
// Configuración → Deploys applies without restarting the Panel.
export async function rondaDeSondeo(ahora = Date.now()): Promise<void> {
  if (global.sondeoEnCurso) return;
  global.sondeoEnCurso = true;
  try {
    const config = await prisma.configuracionDeploy.findUnique({
      where: { id: "default" },
    });
    const minutos = config?.sondeoMinutos ?? SONDEO_POR_DEFECTO;
    if (minutos === 0) return;
    if (
      global.ultimoSondeo !== undefined &&
      ahora - global.ultimoSondeo < minutos * 60_000 - HOLGURA_MS
    )
      return;
    global.ultimoSondeo = ahora;
    await sondearProyectos();
  } catch (err) {
    log.error({ err }, "Falló la ronda de sondeo");
  } finally {
    global.sondeoEnCurso = false;
  }
}

export function olvidarSondeo(): void {
  global.ultimoSondeo = undefined;
  global.sondeoEnCurso = false;
}

export function iniciarSondeo(): void {
  if (global.sondeo) return;
  global.sondeo = setInterval(() => void rondaDeSondeo(), 60_000);
}
