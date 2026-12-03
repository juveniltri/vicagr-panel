import type { Destino } from "@/lib/destino";
import { docker } from "./client";

export const destinoLocal: Destino = {
  servidorId: null,
  nombre: "local",
  docker,
  proceso: (p) => p,
};
