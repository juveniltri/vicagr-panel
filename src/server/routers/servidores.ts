import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { descifrar } from "@/lib/crypto";
import {
  cerrarConexion,
  ejecutarConResultado,
  escanearHostKeys,
  prepararSsh,
  remotoDe,
} from "@/lib/docker/ssh";
import { prisma } from "@/lib/prisma";
import { probarConexion, type ResultadoPrueba } from "@/lib/servidores/probar";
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

export const servidoresRouter = router({
  listar: protectedProcedure.query(async () => {
    const servidores = await prisma.servidor.findMany({
      include: { credencial: { select: { nombre: true } } },
      orderBy: { nombre: "asc" },
    });
    return servidores.map(({ hostKeyClave, credencial, ...s }) => ({
      ...s,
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
    .mutation(async ({ input }): Promise<ResultadoPrueba> => {
      const s = await prisma.servidor.findUnique({
        where: { id: input.id },
        include: { credencial: true },
      });
      if (!s)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Servidor no encontrado",
        });
      let config: string;
      try {
        config = await prepararSsh({
          id: s.id,
          host: s.host,
          puerto: s.puerto,
          usuario: s.usuario,
          hostKey: { tipo: s.hostKeyTipo, clave: s.hostKeyClave },
          clavePublica: s.credencial.clavePublica,
          clavePrivada: descifrar(
            s.credencial.clavePrivadaCifrada,
            s.credencial.iv,
            s.credencial.authTag,
          ),
        });
      } catch (err) {
        return {
          ok: false,
          paso: "conexion",
          error: "otro",
          mensaje: `No se pudo preparar SSH en el Panel: ${(err as Error).message}`,
        };
      }
      const resultado = await probarConexion(
        s,
        remotoDe(config, s.id),
        ejecutarConResultado,
      );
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
    }),

  eliminar: protectedProcedure.input(idInput).mutation(async ({ input }) => {
    await servidorOrThrow(input.id);
    await prisma.servidor.delete({ where: { id: input.id } });
    await cerrarConexion(input.id);
  }),
});
