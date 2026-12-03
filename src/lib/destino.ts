import type Docker from "dockerode";
import type { Proceso } from "@/lib/backups/procesos";

// The machine a Proyecto runs on: the Panel's own (local) or a Servidor
// reached over SSH. Everything that touches Docker or runs a command on that
// machine goes through it.
export type Destino = {
  // null = the Panel's own machine
  servidorId: string | null;
  nombre: string;
  docker: Docker;
  // A command meant to run on the Destino, as the Panel launches it.
  proceso(p: Proceso): Proceso;
};
