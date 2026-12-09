import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "@/env";
import type { Destino, FicherosDestino } from "@/lib/destino";
import { docker } from "./client";

const ficherosLocales: FicherosDestino = {
  async escribir(ruta, contenido, opciones = {}) {
    await mkdir(path.dirname(ruta), { recursive: true });
    await writeFile(ruta, contenido, {
      encoding: "utf-8",
      ...(opciones.modo !== undefined && { mode: opciones.modo }),
    });
  },
  leer: (ruta) =>
    readFile(ruta, "utf-8").catch((err: NodeJS.ErrnoException) =>
      err.code === "ENOENT" ? null : Promise.reject(err),
    ),
  listar: (carpeta) =>
    readdir(carpeta).catch((err: NodeJS.ErrnoException) =>
      err.code === "ENOENT" ? [] : Promise.reject(err),
    ),
  borrar: (ruta) => rm(ruta, { recursive: true, force: true }),
};

export const destinoLocal: Destino = {
  servidorId: null,
  nombre: "local",
  docker,
  proceso: (p) => p,
  get reposDir() {
    return env.REPOS_DIR;
  },
  ficheros: ficherosLocales,
};
