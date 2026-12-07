import type { Destino } from "@/lib/destino";
import { prisma } from "@/lib/prisma";
import { destinoLocal } from "./destino";
import { destinoDeServidor } from "./ssh";

// Where a Proyecto runs: the Panel's own machine when it has no Servidor.
// Built on each call, so a master connection that died in between is opened
// again with its Docker forward.
export async function destinoDe(proyecto: {
  servidorId: string | null;
}): Promise<Destino> {
  if (!proyecto.servidorId) return destinoLocal;
  const servidor = await prisma.servidor.findUnique({
    where: { id: proyecto.servidorId },
    include: { credencial: true },
  });
  if (!servidor) throw new Error("El servidor del Proyecto ya no existe");
  return destinoDeServidor(servidor);
}
