import { type NextRequest } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { env } from "@/env";
import { destinoDe } from "@/lib/docker/destinoRemoto";
import {
  crearCarpetaEnVolumen,
  crearCarpetaRemota,
  resolverRutaSinEnlaces,
  respuestaErrorRemoto,
  rutaEnVolumen,
  rutaHostVolumen,
  YaExiste,
} from "@/lib/volumenes";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  path: z.string(),
  nombre: z.string().min(1),
});

async function resolveVolumen(id: string) {
  return prisma.volumen.findUnique({
    where: { id },
    include: { proyecto: { include: { cliente: true } } },
  });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  const volumen = await resolveVolumen(id);
  if (!volumen) return new Response("Not Found", { status: 404 });

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    return new Response("Invalid body", { status: 400 });
  }

  const relative = body.path ? `${body.path}/${body.nombre}` : body.nombre;

  if (volumen.proyecto.servidorId) {
    const ruta = rutaEnVolumen(relative, { permitirRaiz: false });
    if (!ruta) return new Response("Invalid path", { status: 400 });
    try {
      const destino = await destinoDe(volumen.proyecto);
      await crearCarpetaRemota(
        destino,
        rutaHostVolumen(
          destino.reposDir,
          volumen.proyecto.cliente.slug,
          volumen.proyecto.nombre,
          volumen.nombre,
        ),
        ruta,
      );
      return new Response(null, { status: 201 });
    } catch (err) {
      if (err instanceof YaExiste)
        return new Response("Already exists", { status: 409 });
      return respuestaErrorRemoto(
        err,
        new Response("No se pudo conectar con el servidor del Proyecto", {
          status: 502,
        }),
      );
    }
  }

  const base = rutaHostVolumen(
    env.REPOS_DIR,
    volumen.proyecto.cliente.slug,
    volumen.proyecto.nombre,
    volumen.nombre,
  );
  const target = await resolverRutaSinEnlaces(base, relative, {
    permitirRaiz: false,
    reposDir: env.REPOS_DIR,
  });
  if (!target) return new Response("Invalid path", { status: 400 });

  try {
    await crearCarpetaEnVolumen(base, target);
    return new Response(null, { status: 201 });
  } catch (err) {
    if (err instanceof YaExiste) {
      return new Response("Already exists", { status: 409 });
    }
    throw err;
  }
}
