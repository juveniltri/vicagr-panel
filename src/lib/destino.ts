import type Docker from "dockerode";
import type { Proceso } from "@/lib/backups/procesos";

export type FicherosDestino = {
  // Creates the folders; modo applies when the file is created.
  escribir(
    ruta: string,
    contenido: string,
    opciones?: { modo?: number },
  ): Promise<void>;
  // null when it does not exist.
  leer(ruta: string): Promise<string | null>;
  // Names in the folder; empty when it does not exist.
  listar(carpeta: string): Promise<string[]>;
  // Recursive, and not an error when it is already gone.
  borrar(ruta: string): Promise<void>;
};

// The machine a Proyecto runs on: the Panel's own (local) or a Servidor
// reached over SSH. Everything that touches Docker, runs a command or writes
// a file on that machine goes through it.
export type Destino = {
  // null = the Panel's own machine
  servidorId: string | null;
  nombre: string;
  docker: Docker;
  // A command meant to run on the Destino, as the Panel launches it.
  proceso(p: Proceso): Proceso;
  // Where the Proyectos' repos and generated files live on that machine.
  reposDir: string;
  ficheros: FicherosDestino;
  // Only on a Servidor: git reaches it over the same SSH connection, as
  // GIT_SSH_COMMAND and the host of a "<host>:<ruta>" remote.
  git?: { sshCommand: string; host: string };
};
