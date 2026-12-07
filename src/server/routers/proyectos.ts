// src/server/routers/proyectos.ts
import { captureException } from "@sentry/nextjs";
import { TRPCError } from "@trpc/server";
import type { Destino } from "@/lib/destino";
import { destinoDe } from "@/lib/docker/destinoRemoto";
import { z } from "zod";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  cancelarDeploy,
  ejecutarDeploy,
  limpiarDeploysHuerfanos,
} from "@/lib/docker/deploys";
import {
  borrarFicherosProyecto,
  comandoSshGit,
  prepararRepo,
} from "@/lib/docker/deploy";
import { desconectarTraefikDeRed } from "@/lib/docker/traefik";
import { randomBytes } from "node:crypto";
import { PLANTILLA_WORDPRESS } from "@/lib/compose";
import { cifrar, descifrar } from "@/lib/crypto";
import { env } from "@/env";
import { rutaHostVolumen } from "@/lib/volumenes";
import { TIMEOUT_DEPLOY_POR_DEFECTO } from "@/server/routers/configuracion";
import { descifrarClavePrivada } from "@/server/routers/credenciales";
import {
  DockerError,
  detenerProyecto,
  eliminarContenedoresProyecto,
  estadoContenedores,
  iniciarProyecto,
  listarServicios,
  restartProyecto,
} from "@/lib/docker/proyectos";
import { formatHace } from "@/lib/formatHace";
import { prisma } from "@/lib/prisma";
import { asegurarRedCliente, eliminarRedCliente } from "@/lib/docker/networks";
import { sincronizarTraefikCliente } from "@/lib/traefik/config";
import { protectedProcedure, router } from "@/server/trpc";
import { comprobarRutaDisponible, dominioSchema } from "./rutas";
import { certificadosDelServidor } from "@/lib/ssl/acme";
import { enviarNotificacion } from "@/lib/notificaciones";
import { ultimasLineas } from "@/lib/deploy-stream";
import { logger } from "@/lib/logger";
import { hayOperacionEnCurso, OperacionEnCurso } from "@/lib/backups/operacion";
import { iniciarPurgaProyecto } from "@/lib/backups/retencionProyectos";
import {
  estaRestaurando,
  MENSAJE_RESTAURANDO,
} from "@/lib/backups/restaurando";

const proyectoInput = z.object({
  nombre: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/, {
      message:
        "El nombre solo puede contener letras minúsculas, números y guiones",
    }),
  repositorioUrl: z.string().url().optional(),
  rama: z.string().optional(),
  tipo: z.enum(["compose", "dockerfile", "image", "nodejs"]).optional(),
  puerto: z.number().int().min(1).max(65535).optional(),
  imagenUrl: z.string().optional(),
  dockerfilePath: z.string().optional(),
  buildCommand: z.string().optional(),
  startCommand: z.string().optional(),
  limiteMemoriaMb: z.number().int().min(64).max(1_048_576).optional(),
  limiteCpus: z.number().min(0.1).max(256).optional(),
});

// Opens the SSH connection to the Proyecto's Servidor (or returns the local
// Docker): an unreachable Servidor is the user's to fix, not a Panel bug.
export async function destinoDelProyecto(proyecto: {
  servidorId: string | null;
}): Promise<Destino> {
  try {
    return await destinoDe({ servidorId: proyecto.servidorId ?? null });
  } catch (err) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `No se pudo conectar con el servidor del Proyecto: ${(err as Error).message}`,
    });
  }
}

const idInput = z.object({ id: z.string() });

// Docker Compose service names: alphanumeric start, then [a-zA-Z0-9._-]
const accionInput = idInput.extend({
  servicio: z
    .string()
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, {
      message: "Nombre de servicio no válido",
    })
    .optional(),
});

async function findProyectoOrThrow(id: string) {
  const proyecto = await prisma.proyecto.findUnique({
    where: { id },
    include: {
      cliente: true,
      credencial: true,
      rutas: { orderBy: { creadoEn: "asc" } },
    },
  });
  if (!proyecto)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Proyecto no encontrado",
    });
  return proyecto;
}

// The oldest route is the Proyecto's main domain (Abrir URL, SSL, ⌘K).
const rutaPrincipal = { orderBy: { creadoEn: "asc" as const }, take: 1 };
const dominioPrincipal = (p: { rutas?: { dominio: string }[] }) =>
  p.rutas?.[0]?.dominio ?? null;

type ProyectoConCliente = Awaited<ReturnType<typeof findProyectoOrThrow>>;

// Where each Proyecto runs, for the lists: null is the Panel's own machine.
const servidorDelProyecto = { select: { nombre: true, ultimoError: true } };
const servidorVista = (
  s: { nombre: string; ultimoError: string | null } | null,
) => (s ? { nombre: s.nombre, sinConexion: !!s.ultimoError } : null);

// Docker only sees "<cliente>-<proyecto>". The Cliente "a-b" with the Proyecto
// "c" and the Cliente "a" with the Proyecto "b-c" are one name there: start,
// stop, logs and restores of one would act on the other's containers.
async function rechazarSiNombreColisiona(
  clienteSlug: string,
  nombre: string,
  exceptoId?: string,
): Promise<void> {
  const otros = await prisma.proyecto.findMany({
    where: exceptoId ? { id: { not: exceptoId } } : undefined,
    select: { nombre: true, cliente: { select: { slug: true } } },
  });
  const igual = otros.find(
    (o) => `${o.cliente.slug}-${o.nombre}` === `${clienteSlug}-${nombre}`,
  );
  if (igual)
    throw new TRPCError({
      code: "CONFLICT",
      message: `Ese nombre coincide en Docker con el Proyecto «${igual.nombre}» del Cliente «${igual.cliente.slug}». Elige otro.`,
    });
}

function rechazarSiRestaurando(proyectoId: string): void {
  if (estaRestaurando(proyectoId))
    throw new TRPCError({ code: "CONFLICT", message: MENSAJE_RESTAURANDO });
}

export const REINTENTOS_ESTADO = 3;
export const PAUSA_REINTENTO_MS = 500;

async function volverAlEstado(
  proyectoId: string,
  estado: ProyectoConCliente["estado"],
): Promise<void> {
  for (let intento = 1; ; intento++) {
    try {
      await prisma.proyecto.update({
        where: { id: proyectoId },
        data: { estado },
      });
      return;
    } catch (err) {
      if (intento === REINTENTOS_ESTADO) {
        captureException(err, { tags: { proyectoId } });
        return;
      }
      await new Promise((r) => setTimeout(r, PAUSA_REINTENTO_MS));
    }
  }
}

// Single entry point for every deploy trigger (button, rollback, GitHub webhook)
// so all of them deploy with the same variables, volumes and compose content.
export async function lanzarDeploy(
  proyecto: ProyectoConCliente,
  opts: {
    rama: string;
    sha?: string;
    origen: "manual" | "webhook" | "rollback" | "sondeo";
  },
) {
  rechazarSiRestaurando(proyecto.id);
  const destino = await destinoDelProyecto(proyecto);
  const [variablesDB, volumenesDB, configDeploy] = await Promise.all([
    prisma.variableEntorno.findMany({ where: { proyectoId: proyecto.id } }),
    prisma.volumen.findMany({ where: { proyectoId: proyecto.id } }),
    prisma.configuracionDeploy.findUnique({ where: { id: "default" } }),
  ]);
  // compose+content: build-time flag has no meaning (no docker build step),
  // all vars must reach the --env-file for ${VAR} substitution in the YAML.
  const isComposeDirecto =
    proyecto.tipo === "compose" && !!proyecto.composeContent;
  const descifrada = (v: (typeof variablesDB)[number]) => ({
    clave: v.clave,
    valor: descifrar(v.valorCifrado, v.iv, v.authTag),
  });
  const variables = variablesDB
    .filter((v) => isComposeDirecto || !v.enBuildTime)
    .map(descifrada);
  const variablesBuildTime = isComposeDirecto
    ? []
    : variablesDB.filter((v) => v.enBuildTime).map(descifrada);
  const volumenes = volumenesDB.map((v) => ({
    rutaHost: rutaHostVolumen(
      destino.reposDir,
      proyecto.cliente.slug,
      proyecto.nombre,
      v.nombre,
    ),
    rutaContenedor: v.rutaContenedor,
  }));

  const credencial = proyecto.credencialId
    ? { clavePrivada: await descifrarClavePrivada(proyecto.credencialId) }
    : undefined;

  const proyectoDeploying = await prisma.proyecto.update({
    where: { id: proyecto.id },
    data: { estado: "deploying" },
  });
  // A restore may have been marked during the awaits above; it checks for
  // "deploying" after marking, so one of the two always sees the other.
  if (estaRestaurando(proyecto.id)) {
    // Left "deploying", the restore that is starting would see it and stop
    // too, and nothing would put the Proyecto back until the Panel restarts.
    await volverAlEstado(proyecto.id, proyecto.estado);
    throw new TRPCError({ code: "CONFLICT", message: MENSAJE_RESTAURANDO });
  }

  // HACK: fire-and-forget — Next.js corre en Node.js persistente (no serverless),
  // el event loop mantiene viva la promesa hasta que el deploy termina.
  void ejecutarDeploy({
    proyectoId: proyecto.id,
    origen: opts.origen,
    tipo: proyecto.tipo,
    repoUrl: proyecto.repositorioUrl,
    rama: opts.rama,
    sha: opts.sha,
    clienteSlug: proyecto.cliente.slug,
    proyectoNombre: proyecto.nombre,
    composeContent: proyecto.composeContent,
    variables,
    variablesBuildTime,
    credencial,
    imagenUrl: proyecto.imagenUrl,
    dockerfilePath: proyecto.dockerfilePath,
    buildCommand: proyecto.buildCommand,
    startCommand: proyecto.startCommand,
    puerto: proyecto.puerto,
    volumenes,
    limites: {
      memoriaMb: proyecto.limiteMemoriaMb,
      cpus: proyecto.limiteCpus,
    },
    serviciosConRuta: [
      ...new Set(
        proyecto.rutas.flatMap((r) => (r.servicio ? [r.servicio] : [])),
      ),
    ],
    timeoutMinutos: configDeploy?.timeoutMinutos ?? TIMEOUT_DEPLOY_POR_DEFECTO,
    destino,
  })
    .then(async ({ resultado, output, porTimeout }) => {
      if (resultado === "cancelado") {
        // Cancelling mid-build leaves the previous containers serving traffic.
        const estado = await estadoContenedores(
          proyecto.cliente.slug,
          proyecto.nombre,
          destino,
        ).catch(() => "error" as const);
        await prisma.proyecto.update({
          where: { id: proyecto.id },
          data: { estado },
        });
        if (!porTimeout) return;
      } else {
        await prisma.proyecto.update({
          where: { id: proyecto.id },
          data: {
            estado: resultado === "exito" ? "running" : "error",
            ...(resultado === "exito"
              ? { ultimoDeployEn: new Date(), ultimoDeployRama: opts.rama }
              : {}),
          },
        });
      }
      void enviarNotificacion({
        proyectoNombre: proyecto.nombre,
        clienteSlug: proyecto.cliente.slug,
        rama: opts.rama,
        sha: opts.sha ?? null,
        resultado,
        output,
      });
    })
    .catch(async (err: unknown) => {
      // ejecutarDeploy already turns build failures into a result; reaching
      // this point is a bug, and the fire-and-forget would otherwise hide it.
      captureException(err, { tags: { proyectoId: proyecto.id } });
      await prisma.proyecto.update({
        where: { id: proyecto.id },
        data: { estado: "error" },
      });
    });

  return proyectoDeploying;
}

// Routes whose Servicio has no running container: Traefik answers 502 there.
async function rutasSinServicio() {
  const proyectos = await prisma.proyecto.findMany({
    where: {
      estado: "running",
      rutas: { some: { servicio: { not: null } } },
    },
    orderBy: { nombre: "asc" },
    select: {
      id: true,
      nombre: true,
      servidorId: true,
      cliente: { select: { nombre: true, slug: true } },
      rutas: {
        where: { servicio: { not: null } },
        orderBy: { creadoEn: "asc" },
        select: { dominio: true, servicio: true },
      },
    },
  });
  const porProyecto = await Promise.all(
    proyectos.map(async (p) => {
      // Without Docker there's nothing to compare against: no warning.
      const servicios = await destinoDe(p)
        .then((destino) => listarServicios(p.cliente.slug, p.nombre, destino))
        .catch(() => null);
      if (!servicios) return [];
      const enMarcha = new Set(
        servicios.filter((s) => s.estado === "running").map((s) => s.servicio),
      );
      const faltan = new Map<string, string[]>();
      for (const r of p.rutas)
        if (r.servicio && !enMarcha.has(r.servicio))
          faltan.set(r.servicio, [
            ...(faltan.get(r.servicio) ?? []),
            r.dominio,
          ]);
      return [...faltan].map(([servicio, dominios]) => ({
        proyectoId: p.id,
        proyecto: p.nombre,
        cliente: p.cliente.nombre,
        servicio,
        dominios,
      }));
    }),
  );
  return porProyecto.flat();
}

export const proyectosRouter = router({
  obtener: protectedProcedure.input(idInput).query(async ({ input }) => {
    const proyecto = await findProyectoOrThrow(input.id);
    const dominio = dominioPrincipal(proyecto);
    const cert = dominio
      ? (await certificadosDelServidor(proyecto.servidorId ?? null))[dominio]
      : undefined;
    const conSecretoPropio = await prisma.proyecto.count({
      where: { id: proyecto.id, secretoWebhookCifrado: { not: null } },
    });
    const servidor = proyecto.servidorId
      ? await prisma.servidor.findUnique({
          where: { id: proyecto.servidorId },
          select: { id: true, nombre: true, ultimoError: true },
        })
      : null;
    return {
      secretoWebhookPropio: conSecretoPropio > 0,
      ssl: dominio
        ? { activo: !!cert, caducaEn: cert?.caducaEn ?? null }
        : null,
      id: proyecto.id,
      nombre: proyecto.nombre,
      clienteSlug: proyecto.cliente.slug,
      clienteNombre: proyecto.cliente.nombre,
      servidor: servidor && {
        id: servidor.id,
        ...servidorVista(servidor)!,
      },
      estado: proyecto.estado,
      dominio,
      repositorioUrl: proyecto.repositorioUrl,
      rama: proyecto.rama,
      autoDeployHabilitado: proyecto.autoDeployHabilitado,
      credencialId: proyecto.credencialId ?? null,
      tipo: proyecto.tipo,
      puerto: proyecto.puerto,
      imagenUrl: proyecto.imagenUrl,
      dockerfilePath: proyecto.dockerfilePath,
      buildCommand: proyecto.buildCommand,
      startCommand: proyecto.startCommand,
      limiteMemoriaMb: proyecto.limiteMemoriaMb,
      limiteCpus: proyecto.limiteCpus,
      composeContent: proyecto.composeContent ?? null,
      ultimoDeploy:
        proyecto.ultimoDeployEn && proyecto.ultimoDeployRama
          ? {
              hace: formatHace(proyecto.ultimoDeployEn),
              rama: proyecto.ultimoDeployRama,
            }
          : null,
    };
  }),

  servicios: protectedProcedure.input(idInput).query(async ({ input }) => {
    const proyecto = await findProyectoOrThrow(input.id);
    return listarServicios(
      proyecto.cliente.slug,
      proyecto.nombre,
      await destinoDelProyecto(proyecto),
    );
  }),

  iniciar: protectedProcedure.input(accionInput).mutation(async ({ input }) => {
    const proyecto = await findProyectoOrThrow(input.id);
    rechazarSiRestaurando(proyecto.id);
    const destino = await destinoDelProyecto(proyecto);
    try {
      await iniciarProyecto(
        proyecto.cliente.slug,
        proyecto.nombre,
        input.servicio,
        destino,
      );
    } catch (err) {
      if (err instanceof DockerError)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: err.message,
        });
      throw err;
    }
    return prisma.proyecto.update({
      where: { id: input.id },
      data: { estado: "running" },
    });
  }),

  detener: protectedProcedure.input(accionInput).mutation(async ({ input }) => {
    const proyecto = await findProyectoOrThrow(input.id);
    rechazarSiRestaurando(proyecto.id);
    const destino = await destinoDelProyecto(proyecto);
    try {
      await detenerProyecto(
        proyecto.cliente.slug,
        proyecto.nombre,
        input.servicio,
        destino,
      );
    } catch (err) {
      if (err instanceof DockerError)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: err.message,
        });
      throw err;
    }
    // Stopping one service leaves the project running if others still are
    const estado = input.servicio
      ? await estadoContenedores(
          proyecto.cliente.slug,
          proyecto.nombre,
          destino,
        )
      : "stopped";
    return prisma.proyecto.update({
      where: { id: input.id },
      data: { estado },
    });
  }),

  restart: protectedProcedure.input(accionInput).mutation(async ({ input }) => {
    const proyecto = await findProyectoOrThrow(input.id);
    rechazarSiRestaurando(proyecto.id);
    const destino = await destinoDelProyecto(proyecto);
    try {
      await restartProyecto(
        proyecto.cliente.slug,
        proyecto.nombre,
        input.servicio,
        destino,
      );
    } catch (err) {
      if (err instanceof DockerError)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: err.message,
        });
      throw err;
    }
    return prisma.proyecto.update({
      where: { id: input.id },
      data: { estado: "running" },
    });
  }),

  crear: protectedProcedure
    .input(
      proyectoInput.extend({
        clienteId: z.string(),
        // Shortcut for the first route; the rest live in the Dominios tab.
        dominio: dominioSchema.optional(),
        // Starts the Proyecto from a ready-made compose and its variables.
        plantilla: z.enum(["wordpress"]).optional(),
        // Absent: the Panel's own machine.
        servidorId: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const cliente = await prisma.cliente.findUnique({
        where: { id: input.clienteId },
      });
      if (!cliente)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Cliente no encontrado",
        });
      await rechazarSiNombreColisiona(cliente.slug, input.nombre);
      if (
        input.servidorId &&
        !(await prisma.servidor.findUnique({ where: { id: input.servidorId } }))
      )
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Servidor no encontrado",
        });
      const destino = await destinoDelProyecto({
        servidorId: input.servidorId ?? null,
      });
      if (input.dominio)
        await comprobarRutaDisponible({
          dominio: input.dominio,
          path: "",
          redireccionWww: "ninguna",
        });
      const wordpress = input.plantilla === "wordpress";
      // Hex, so the value can be dropped into the compose as it is.
      const secreto = (clave: string) => ({
        clave,
        ...cifrar(randomBytes(24).toString("hex")),
      });
      const creado = await prisma.proyecto.create({
        data: {
          nombre: input.nombre,
          clienteId: input.clienteId,
          servidorId: input.servidorId,
          ...(input.dominio && {
            rutas: {
              create: { dominio: input.dominio, puerto: input.puerto ?? 80 },
            },
          }),
          ...(wordpress && {
            composeContent: PLANTILLA_WORDPRESS,
            variables: {
              create: [secreto("DB_PASSWORD"), secreto("DB_ROOT_PASSWORD")],
            },
          }),
          repositorioUrl: input.repositorioUrl,
          rama: input.rama ?? "main",
          tipo: wordpress ? "compose" : (input.tipo ?? "compose"),
          puerto: wordpress ? 80 : input.puerto,
          imagenUrl: input.imagenUrl,
          dockerfilePath: input.dockerfilePath,
          buildCommand: input.buildCommand,
          startCommand: input.startCommand,
        },
        include: { cliente: true },
      });

      await asegurarRedCliente(creado.cliente.slug, destino);
      if (input.dominio) await sincronizarTraefikCliente(creado.clienteId);

      return creado;
    }),

  editar: protectedProcedure
    .input(proyectoInput.extend({ id: z.string() }))
    .mutation(async ({ input }) => {
      const proyecto = await findProyectoOrThrow(input.id);
      if (
        input.nombre !== proyecto.nombre &&
        (proyecto.estado === "running" || proyecto.estado === "deploying")
      )
        throw new TRPCError({
          code: "CONFLICT",
          message: "No se puede renombrar un proyecto en ejecución",
        });
      if (input.nombre !== proyecto.nombre)
        await rechazarSiNombreColisiona(
          proyecto.cliente.slug,
          input.nombre,
          proyecto.id,
        );

      // Another branch or repository: the sondeo starts over from its head
      // instead of deploying it as if it were a push.
      const otraRama =
        (input.repositorioUrl ?? null) !== proyecto.repositorioUrl ||
        input.rama !== proyecto.rama;
      const actualizado = await prisma.proyecto.update({
        where: { id: input.id },
        data: {
          ...(otraRama ? { shaSondeado: null } : {}),
          nombre: input.nombre,
          repositorioUrl: input.repositorioUrl,
          rama: input.rama,
          tipo: input.tipo,
          puerto: input.puerto,
          imagenUrl: input.imagenUrl,
          dockerfilePath: input.dockerfilePath,
          buildCommand: input.buildCommand,
          startCommand: input.startCommand,
          limiteMemoriaMb: input.limiteMemoriaMb,
          limiteCpus: input.limiteCpus,
        },
        include: { cliente: true },
      });

      // Routes that followed the Proyecto's port keep following it; the ones
      // pointed at another port on purpose stay as they are.
      if (
        proyecto.puerto != null &&
        input.puerto != null &&
        input.puerto !== proyecto.puerto
      )
        await prisma.rutaProyecto.updateMany({
          where: { proyectoId: proyecto.id, puerto: proyecto.puerto },
          data: { puerto: input.puerto },
        });
      // A rename changes the file name and the network aliases.
      await sincronizarTraefikCliente(proyecto.clienteId);

      return actualizado;
    }),

  eliminar: protectedProcedure
    .input(
      idInput.extend({
        borrarCopias: z.boolean().optional(),
        // Also its clone, the data inside it and its named volumes.
        borrarDatos: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const proyecto = await findProyectoOrThrow(input.id);
      rechazarSiRestaurando(proyecto.id);
      if (proyecto.estado === "running" || proyecto.estado === "deploying")
        throw new TRPCError({
          code: "CONFLICT",
          message: "No se puede eliminar un proyecto en ejecución",
        });
      if (input.borrarCopias && hayOperacionEnCurso())
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "Hay una copia o restauración en curso: inténtalo cuando termine",
        });
      const { slug } = proyecto.cliente;
      const borrarDatos = input.borrarDatos ?? false;
      const destino = await destinoDelProyecto(proyecto);
      // Before the row goes: if Docker refuses, the Proyecto is still in the
      // Panel to try again, instead of leaving containers nobody can stop.
      await eliminarContenedoresProyecto(
        slug,
        proyecto.nombre,
        { volumenes: borrarDatos },
        destino,
      );
      await prisma.proyecto.delete({ where: { id: input.id } });
      await borrarFicherosProyecto(slug, proyecto.nombre, borrarDatos, destino);
      if (proyecto.rutas.length > 0)
        await sincronizarTraefikCliente(
          proyecto.clienteId,
          ...(proyecto.servidorId
            ? [{ servidores: [proyecto.servidorId] }]
            : []),
        );
      // The Cliente's network lives on each machine that runs its Proyectos.
      const restantes = await prisma.proyecto.count({
        where: {
          clienteId: proyecto.clienteId,
          servidorId: proyecto.servidorId ?? null,
        },
      });
      if (restantes === 0) {
        // Docker refuses to remove a network Traefik is still attached to.
        await desconectarTraefikDeRed(slug, destino);
        await eliminarRedCliente(slug, destino);
      }
      // Last, so an unexpected error here cannot skip the cleanup above.
      if (input.borrarCopias) {
        try {
          await iniciarPurgaProyecto(input.id, `${slug}/${proyecto.nombre}`);
        } catch (err) {
          if (!(err instanceof OperacionEnCurso)) throw err;
          // Lost a race: the 30-day rule purges these copies later.
          logger
            .child({ module: "backups" })
            .warn(
              { proyectoId: input.id },
              "No se borraron las copias del Proyecto: había otra operación en curso",
            );
        }
      }
    }),

  deploy: protectedProcedure.input(idInput).mutation(async ({ input }) => {
    const proyecto = await findProyectoOrThrow(input.id);
    if (proyecto.estado === "deploying")
      throw new TRPCError({
        code: "CONFLICT",
        message: "El proyecto ya está en proceso de deploy",
      });
    if (proyecto.tipo === "image" && !proyecto.imagenUrl)
      throw new TRPCError({
        code: "CONFLICT",
        message: "El proyecto no tiene imagen configurada",
      });
    const needsRepo =
      proyecto.tipo !== "image" &&
      !(proyecto.tipo === "compose" && proyecto.composeContent);
    if (needsRepo && !proyecto.repositorioUrl)
      throw new TRPCError({
        code: "CONFLICT",
        message: "El proyecto no tiene repositorio configurado",
      });

    return lanzarDeploy(proyecto, { rama: proyecto.rama, origen: "manual" });
  }),

  asignarCredencial: protectedProcedure
    .input(z.object({ id: z.string(), credencialId: z.string().nullable() }))
    .mutation(async ({ input }) => {
      await findProyectoOrThrow(input.id);
      return prisma.proyecto.update({
        where: { id: input.id },
        data: { credencialId: input.credencialId },
      });
    }),

  cancelarDeploy: protectedProcedure
    .input(idInput)
    .mutation(async ({ input, ctx }) => {
      const proyecto = await findProyectoOrThrow(input.id);
      const motivo = `Cancelado por ${ctx.session.user?.email ?? "un usuario"}`;
      if (cancelarDeploy(proyecto.id, motivo)) return { ok: true };
      if (proyecto.estado !== "deploying") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "El proyecto no tiene ningún deploy en curso",
        });
      }
      await limpiarDeploysHuerfanos(motivo, proyecto.id);
      return { ok: true };
    }),

  toggleAutoDeploy: protectedProcedure
    .input(idInput)
    .mutation(async ({ input }) => {
      const proyecto = await findProyectoOrThrow(input.id);
      return prisma.proyecto.update({
        where: { id: input.id },
        // Enabling it does not deploy the commits pushed while it was off.
        data: {
          autoDeployHabilitado: !proyecto.autoDeployHabilitado,
          shaSondeado: null,
        },
      });
    }),

  // Shown once: only the encrypted copy is kept.
  generarSecretoWebhook: protectedProcedure
    .input(idInput)
    .mutation(async ({ input }) => {
      await findProyectoOrThrow(input.id);
      const secreto = randomBytes(32).toString("hex");
      const { valorCifrado, iv, authTag } = cifrar(secreto);
      await prisma.proyecto.update({
        where: { id: input.id },
        data: {
          secretoWebhookCifrado: valorCifrado,
          secretoWebhookIv: iv,
          secretoWebhookAuthTag: authTag,
        },
        select: { id: true },
      });
      return { secreto };
    }),

  quitarSecretoWebhook: protectedProcedure
    .input(idInput)
    .mutation(async ({ input }) => {
      await findProyectoOrThrow(input.id);
      await prisma.proyecto.update({
        where: { id: input.id },
        data: {
          secretoWebhookCifrado: null,
          secretoWebhookIv: null,
          secretoWebhookAuthTag: null,
        },
        select: { id: true },
      });
      return { ok: true };
    }),

  listarDeploys: protectedProcedure
    .input(z.object({ proyectoId: z.string() }))
    .query(async ({ input }) => {
      return prisma.deploy.findMany({
        where: { proyectoId: input.proyectoId },
        orderBy: { iniciadoEn: "desc" },
        take: 20,
        select: {
          id: true,
          rama: true,
          sha: true,
          resultado: true,
          origen: true,
          output: true,
          iniciadoEn: true,
          finalizadoEn: true,
        },
      });
    }),

  rollback: protectedProcedure
    .input(z.object({ deployId: z.string() }))
    .mutation(async ({ input }) => {
      const deploy = await prisma.deploy.findUnique({
        where: { id: input.deployId },
      });
      if (!deploy)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Deploy no encontrado",
        });
      if (deploy.resultado !== "exito" || !deploy.sha)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Solo se puede hacer rollback de deploys exitosos con SHA registrado",
        });

      const proyecto = await findProyectoOrThrow(deploy.proyectoId);
      if (proyecto.estado === "deploying")
        throw new TRPCError({
          code: "CONFLICT",
          message: "El proyecto ya está en proceso de deploy",
        });

      return lanzarDeploy(proyecto, {
        rama: deploy.rama,
        sha: deploy.sha,
        origen: "rollback",
      });
    }),

  indice: protectedProcedure.query(async () => {
    const proyectos = await prisma.proyecto.findMany({
      orderBy: [{ cliente: { nombre: "asc" } }, { nombre: "asc" }],
      select: {
        id: true,
        nombre: true,
        estado: true,
        rutas: { ...rutaPrincipal, select: { dominio: true } },
        cliente: { select: { nombre: true, slug: true } },
      },
    });
    return proyectos.map((p) => ({
      id: p.id,
      nombre: p.nombre,
      estado: p.estado,
      dominio: dominioPrincipal(p),
      cliente: p.cliente.nombre,
      clienteSlug: p.cliente.slug,
    }));
  }),

  actividad: protectedProcedure.query(async () => {
    const [deploys, enAtencion] = await Promise.all([
      prisma.deploy.findMany({
        orderBy: { iniciadoEn: "desc" },
        take: 8,
        select: {
          id: true,
          proyectoId: true,
          rama: true,
          sha: true,
          resultado: true,
          origen: true,
          iniciadoEn: true,
          proyecto: {
            select: {
              nombre: true,
              cliente: { select: { nombre: true } },
              servidor: servidorDelProyecto,
            },
          },
        },
      }),
      prisma.proyecto.findMany({
        where: { estado: { in: ["error", "deploying"] } },
        orderBy: { nombre: "asc" },
        select: {
          id: true,
          nombre: true,
          estado: true,
          cliente: { select: { nombre: true } },
          servidor: servidorDelProyecto,
          deploys: {
            orderBy: { iniciadoEn: "desc" },
            take: 1,
            select: {
              id: true,
              sha: true,
              rama: true,
              origen: true,
              output: true,
              iniciadoEn: true,
            },
          },
        },
      }),
    ]);

    return {
      recientes: deploys.map((d) => ({
        id: d.id,
        proyectoId: d.proyectoId,
        proyecto: d.proyecto.nombre,
        cliente: d.proyecto.cliente.nombre,
        servidor: servidorVista(d.proyecto.servidor),
        rama: d.rama,
        sha: d.sha,
        resultado: d.resultado,
        origen: d.origen,
        hace: formatHace(d.iniciadoEn),
      })),
      atencion: await Promise.all(
        enAtencion.map(async (p) => {
          const ultimo = p.deploys[0];
          const ultimoBueno =
            p.estado === "error"
              ? await prisma.deploy.findFirst({
                  where: {
                    proyectoId: p.id,
                    resultado: "exito",
                    sha: { not: null },
                  },
                  orderBy: { iniciadoEn: "desc" },
                  select: { id: true, sha: true },
                })
              : null;
          // A running deploy has no stored output yet: read its live stream.
          const lineas =
            p.estado === "deploying"
              ? ultimasLineas(p.id, 3)
              : (ultimo?.output ?? "")
                  .split("\n")
                  .filter((l) => l.trim())
                  .slice(-3);
          return {
            id: p.id,
            nombre: p.nombre,
            cliente: p.cliente.nombre,
            servidor: servidorVista(p.servidor),
            estado: p.estado,
            deployId: ultimo?.id ?? null,
            sha: ultimo?.sha ?? null,
            rama: ultimo?.rama ?? null,
            origen: ultimo?.origen ?? null,
            hace: ultimo ? formatHace(ultimo.iniciadoEn) : null,
            lineas,
            rollback: ultimoBueno?.sha
              ? { deployId: ultimoBueno.id, sha: ultimoBueno.sha }
              : null,
          };
        }),
      ),
      rutasSinServicio: await rutasSinServicio(),
    };
  }),

  listar: protectedProcedure.query(async () => {
    const [clientes, certificadosLocales] = await Promise.all([
      prisma.cliente.findMany({
        include: {
          proyectos: {
            orderBy: { nombre: "asc" },
            include: {
              rutas: { ...rutaPrincipal, select: { dominio: true } },
              servidor: servidorDelProyecto,
              deploys: {
                orderBy: { iniciadoEn: "desc" },
                take: 1,
                select: {
                  sha: true,
                  resultado: true,
                  origen: true,
                  iniciadoEn: true,
                },
              },
            },
          },
        },
        orderBy: { nombre: "asc" },
      }),
      certificadosDelServidor(null),
    ]);
    // One read per Servidor, in parallel: one that does not answer only
    // leaves its own domains without a certificate.
    const remotos = [
      ...new Set(
        clientes.flatMap((c) =>
          c.proyectos.flatMap((p) => (p.servidorId ? [p.servidorId] : [])),
        ),
      ),
    ];
    const certificadosPorServidor = new Map<
      string | null,
      Awaited<ReturnType<typeof certificadosDelServidor>>
    >([
      [null, certificadosLocales],
      ...(await Promise.all(
        remotos.map(
          async (id) => [id, await certificadosDelServidor(id)] as const,
        ),
      )),
    ]);

    const result = await Promise.all(
      clientes.map(async (cliente) => ({
        id: cliente.id,
        slug: cliente.slug,
        nombre: cliente.nombre,
        proyectos: await Promise.all(
          cliente.proyectos.map(async (p) => {
            const dominio = dominioPrincipal(p);
            const cert = dominio
              ? certificadosPorServidor.get(p.servidorId ?? null)?.[dominio]
              : undefined;
            const ssl = dominio
              ? { activo: !!cert, caducaEn: cert?.caducaEn ?? null }
              : null;
            const ultimo = p.deploys?.[0];
            return {
              id: p.id,
              nombre: p.nombre,
              clienteSlug: cliente.slug,
              estado: p.estado,
              servidor: servidorVista(p.servidor),
              dominio,
              repositorioUrl: p.repositorioUrl,
              rama: p.rama,
              autoDeployHabilitado: p.autoDeployHabilitado,
              tipo: p.tipo,
              puerto: p.puerto,
              imagenUrl: p.imagenUrl,
              dockerfilePath: p.dockerfilePath,
              buildCommand: p.buildCommand,
              startCommand: p.startCommand,
              sslActivo: ssl?.activo ?? null,
              ssl,
              ultimoDeploy:
                p.ultimoDeployEn && p.ultimoDeployRama
                  ? {
                      hace: formatHace(p.ultimoDeployEn),
                      rama: p.ultimoDeployRama,
                      sha: ultimo?.sha ?? null,
                      resultado: ultimo?.resultado ?? null,
                      origen: ultimo?.origen ?? null,
                    }
                  : null,
            };
          }),
        ),
      })),
    );
    return result;
  }),

  obtenerCompose: protectedProcedure.input(idInput).query(async ({ input }) => {
    const proyecto = await findProyectoOrThrow(input.id);
    return { composeContent: proyecto.composeContent ?? null };
  }),

  guardarCompose: protectedProcedure
    .input(z.object({ id: z.string(), composeContent: z.string() }))
    .mutation(async ({ input }) => {
      await findProyectoOrThrow(input.id);
      return prisma.proyecto.update({
        where: { id: input.id },
        data: { composeContent: input.composeContent },
      });
    }),

  cargarComposeDesdeRepo: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      const proyecto = await findProyectoOrThrow(input.id);

      if (!proyecto.repositorioUrl) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "El proyecto no tiene repositorio configurado",
        });
      }

      const { cliente, nombre, repositorioUrl, rama, credencialId } = proyecto;
      const repoDir = `${env.REPOS_DIR}/${cliente.slug}/${nombre}`;
      const panelDir = `${env.REPOS_DIR}/${cliente.slug}/.panel`;
      const keyFilePath = `${panelDir}/${nombre}.deploy_key`;

      await mkdir(panelDir, { recursive: true });

      let gitEnv: NodeJS.ProcessEnv = { ...process.env };
      let effectiveRepoUrl = repositorioUrl;

      if (credencialId) {
        const clavePrivada = await descifrarClavePrivada(credencialId);
        const normalizedKey =
          clavePrivada.replace(/\r\n/g, "\n").trimEnd() + "\n";
        await writeFile(keyFilePath, normalizedKey, { mode: 0o600 });
        gitEnv = {
          ...process.env,
          GIT_SSH_COMMAND: comandoSshGit(keyFilePath),
        };
        effectiveRepoUrl = repositorioUrl.replace(
          /^https:\/\/github\.com\/(.+?)(?:\.git)?$/,
          "git@github.com:$1.git",
        );
      }

      await prepararRepo(effectiveRepoUrl, repoDir, rama, gitEnv);

      let rawContent: string;
      try {
        rawContent = await readFile(`${repoDir}/docker-compose.yml`, "utf-8");
      } catch {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "No se encontró docker-compose.yml en el repositorio",
        });
      }

      // Replace build: . (or ./subdir) and context: . (or ./subdir) with the equivalent
      // path relative from panelDir to repoDir. docker compose resolves relative paths
      // from the compose file's directory (.panel/), so ../{nombre}[/subdir] always
      // points to the sibling repo directory (or a subdirectory within it, e.g. a
      // frontend built from ./frontend in the original repo-root compose).
      const relativePath = `../${nombre}`;
      const sustituirRelativo = (
        _match: string,
        prefijo: string,
        subruta: string | undefined,
        sufijo: string,
      ) => `${prefijo}${relativePath}${subruta ?? ""}${sufijo}`;
      const composeContent = rawContent
        .replace(/^(\s*build:\s*)\.(\/\S*)?(\s*)$/gm, sustituirRelativo)
        .replace(/^(\s*context:\s*)\.(\/\S*)?(\s*)$/gm, sustituirRelativo);

      return { composeContent };
    }),
});
