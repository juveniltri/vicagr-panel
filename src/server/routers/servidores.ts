import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { env } from "@/env";
import {
  cerrarConexion,
  conectarServidor,
  ejecutarConResultado,
  escanearHostKeys,
} from "@/lib/docker/ssh";
import { imagenTraefikLocal } from "@/lib/docker/traefik";
import { prisma } from "@/lib/prisma";
import { proxyParaServidor } from "@/lib/proxy/operacion";
import {
  idPanel,
  prepararServidor,
  type ResultadoPreparar,
} from "@/lib/servidores/preparar";
import { probarConexion, type ResultadoPrueba } from "@/lib/servidores/probar";
import { metricasSistemaSchema } from "@/lib/system/metrics";
import {
  datosConexionSchema,
  huellaSha256,
  TIPOS_HOST_KEY,
} from "@/lib/servidores/ssh";
import { protectedProcedure, router } from "@/server/trpc";

const idInput = z.object({ id: z.string() });

const hostKeySchema = z.object({
  tipo: z.enum(TIPOS_HOST_KEY),
  clave: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/, "Host key no válida"),
});

const datosSchema = datosConexionSchema.extend({
  nombre: z.string().trim().min(1).max(60),
  credencialId: z.string().min(1),
});

async function servidorOrThrow(id: string) {
  const servidor = await prisma.servidor.findUnique({ where: { id } });
  if (!servidor)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Servidor no encontrado",
    });
  return servidor;
}

async function comprobarCredencial(id: string) {
  const credencial = await prisma.credencial.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!credencial)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Credencial no encontrada",
    });
}

function nombreRepetido(err: unknown): never {
  if ((err as { code?: string }).code === "P2002")
    throw new TRPCError({
      code: "CONFLICT",
      message: "Ya existe un servidor con ese nombre",
    });
  throw err;
}

async function servidorConClave(id: string) {
  const s = await prisma.servidor.findUnique({
    where: { id },
    include: { credencial: true },
  });
  if (!s)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Servidor no encontrado",
    });
  return s;
}

const sinSsh = (err: unknown) =>
  `No se pudo preparar SSH en el Panel: ${(err as Error).message}`;

async function probar(id: string): Promise<ResultadoPrueba> {
  const s = await servidorConClave(id);
  let remoto;
  try {
    remoto = await conectarServidor(s);
  } catch (err) {
    return { ok: false, paso: "conexion", error: "otro", mensaje: sinSsh(err) };
  }
  const resultado = await probarConexion(s, remoto, ejecutarConResultado);
  await prisma.servidor.update({
    where: { id: s.id },
    data: resultado.ok
      ? {
          ultimoContactoEn: new Date(),
          ultimoError: null,
          dockerVersion: resultado.dockerVersion,
        }
      : { ultimoError: resultado.mensaje },
  });
  return resultado;
}

export const servidoresRouter = router({
  listar: protectedProcedure.query(async () => {
    const servidores = await prisma.servidor.findMany({
      include: { credencial: { select: { nombre: true } } },
      orderBy: { nombre: "asc" },
    });
    return servidores.map(({ hostKeyClave, credencial, metricas, ...s }) => ({
      ...s,
      // Written by the vigilancia; anything else reads as no reading yet.
      metricas: metricasSistemaSchema.safeParse(metricas).data ?? null,
      huella: huellaSha256(hostKeyClave),
      credencialNombre: credencial.nombre,
    }));
  }),

  escanear: protectedProcedure
    .input(datosConexionSchema.pick({ host: true, puerto: true }))
    .mutation(async ({ input }) => {
      const claves = await escanearHostKeys(input);
      if (!claves.length)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `No responde: ${input.host}:${input.puerto} no presentó ninguna host key.`,
        });
      return claves;
    }),

  crear: protectedProcedure
    .input(datosSchema.extend({ hostKey: hostKeySchema }))
    .mutation(async ({ input }) => {
      const { hostKey, ...datos } = input;
      await comprobarCredencial(datos.credencialId);
      return prisma.servidor
        .create({
          data: {
            ...datos,
            hostKeyTipo: hostKey.tipo,
            hostKeyClave: hostKey.clave,
          },
          select: { id: true },
        })
        .catch(nombreRepetido);
    }),

  editar: protectedProcedure
    .input(
      datosSchema.extend({ id: z.string(), hostKey: hostKeySchema.optional() }),
    )
    .mutation(async ({ input }) => {
      const { id, hostKey, ...datos } = input;
      const actual = await servidorOrThrow(id);
      // The accepted key belongs to that host and port: another machine
      // answering there must be checked by the user, not inherited.
      const otraMaquina =
        actual.host !== datos.host || actual.puerto !== datos.puerto;
      if (otraMaquina && !hostKey)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Cambiar el host o el puerto exige aceptar de nuevo su host key",
        });
      await comprobarCredencial(datos.credencialId);
      const resultado = await prisma.servidor
        .update({
          where: { id },
          data: {
            ...datos,
            ...(hostKey && {
              hostKeyTipo: hostKey.tipo,
              hostKeyClave: hostKey.clave,
            }),
          },
          select: { id: true },
        })
        .catch(nombreRepetido);
      await cerrarConexion(id);
      return resultado;
    }),

  aceptarHostKey: protectedProcedure
    .input(idInput.extend({ hostKey: hostKeySchema }))
    .mutation(async ({ input }) => {
      await servidorOrThrow(input.id);
      const resultado = await prisma.servidor.update({
        where: { id: input.id },
        data: {
          hostKeyTipo: input.hostKey.tipo,
          hostKeyClave: input.hostKey.clave,
        },
        select: { id: true },
      });
      await cerrarConexion(input.id);
      return resultado;
    }),

  probar: protectedProcedure
    .input(idInput)
    .mutation(({ input }) => probar(input.id)),

  // A master connection left half-dead (VPS rebooted, Tailscale back) keeps
  // failing until it is closed.
  reconectar: protectedProcedure.input(idInput).mutation(async ({ input }) => {
    await cerrarConexion(input.id);
    return probar(input.id);
  }),

  preparar: protectedProcedure
    .input(idInput)
    .mutation(async ({ input }): Promise<ResultadoPreparar> => {
      const s = await servidorConClave(input.id);
      const imagenTraefik = await imagenTraefikLocal();
      if (!imagenTraefik)
        return {
          ok: false,
          mensaje:
            "No se encuentra el Traefik del Panel: el del servidor usa su misma versión.",
        };
      let remoto;
      try {
        remoto = await conectarServidor(s);
      } catch (err) {
        return { ok: false, mensaje: sinSsh(err) };
      }
      const resultado = await prepararServidor(
        s,
        remoto,
        ejecutarConResultado,
        {
          panelId: idPanel(env.ENCRYPTION_KEY),
          imagenTraefik,
          ...(await proxyParaServidor()),
        },
      );
      if (resultado.ok)
        await prisma.servidor.update({
          where: { id: s.id },
          data: { preparadoEn: new Date() },
        });
      return resultado;
    }),

  eliminar: protectedProcedure.input(idInput).mutation(async ({ input }) => {
    await servidorOrThrow(input.id);
    const proyectos = await prisma.proyecto.count({
      where: { servidorId: input.id },
    });
    if (proyectos > 0)
      throw new TRPCError({
        code: "CONFLICT",
        message: `Tiene ${proyectos} ${proyectos === 1 ? "Proyecto" : "Proyectos"}: elimínalos antes de quitar el servidor`,
      });
    await prisma.servidor.delete({ where: { id: input.id } });
    await cerrarConexion(input.id);
  }),
});
