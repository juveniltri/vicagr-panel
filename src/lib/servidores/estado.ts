import { conectarServidor, ejecutarConResultado } from "@/lib/docker/ssh";
import type { FilaServidor } from "@/lib/docker/ssh";
import { logger } from "@/lib/logger";
import { enviarNotificacion } from "@/lib/notificaciones";
import { prisma } from "@/lib/prisma";
import {
  lecturaCpu,
  porcentajeCpu,
  ramDesdeMeminfo,
  type MetricasSistema,
} from "@/lib/system/metrics";
import { falloConexion } from "./probar";

const log = logger.child({ module: "servidores" });

// One SSH round trip a minute per Servidor. /proc/stat is read twice because a
// CPU percentage needs an interval; set -e makes a Docker failure the exit code.
export const SCRIPT_ESTADO = [
  "set -e",
  "head -n1 /proc/stat",
  "sleep 1",
  "head -n1 /proc/stat",
  "echo @@",
  "cat /proc/meminfo",
  "echo @@",
  "df -kP /var/vicagr | tail -n1",
  "echo @@",
  "docker info --format '{{.ContainersRunning}} {{.ServerVersion}}'",
].join("\n");

export type EstadoServidor = {
  metricas: MetricasSistema;
  contenedores: number;
  dockerVersion: string;
};

class RespuestaInesperada extends Error {
  constructor() {
    super("Respuesta inesperada del servidor");
  }
}

const gb = (kb: number) => parseFloat((kb / 1_048_576).toFixed(1));

export function parsearEstado(salida: string): EstadoServidor {
  const partes = salida.split(/^@@\n/m);
  if (partes.length !== 4) throw new RespuestaInesperada();
  const [stat, meminfo, df, docker] = partes;
  const [antes, ahora] = stat.trim().split("\n").map(lecturaCpu);
  const [, totalKb, , libreKb] = df.trim().split(/\s+/).map(Number);
  const [contenedores, dockerVersion] = docker.trim().split(" ");
  const numeros = [
    antes?.total,
    ahora?.total,
    totalKb,
    libreKb,
    Number(contenedores),
  ];
  if (numeros.some((n) => n === undefined || !Number.isFinite(n)))
    throw new RespuestaInesperada();
  return {
    metricas: {
      cpu: parseFloat(porcentajeCpu(antes, ahora).toFixed(1)),
      ram: ramDesdeMeminfo(meminfo),
      disco: { usado: gb(totalKb - libreKb), total: gb(totalKb), unidad: "GB" },
    },
    contenedores: Number(contenedores),
    dockerVersion,
  };
}

// Same rule as the Proyectos: a single failed reading can be a network blip.
const LECTURAS_PARA_AVISO = 2;

const global = globalThis as unknown as {
  fallosServidores?: Map<string, number>;
  servidoresAvisados?: Set<string>;
  comprobandoServidores?: boolean;
};
const fallos = (global.fallosServidores ??= new Map<string, number>());
const avisados = (global.servidoresAvisados ??= new Set<string>());

export function olvidarFallosServidores(): void {
  fallos.clear();
  avisados.clear();
}

type Lectura =
  { ok: true; estado: EstadoServidor } | { ok: false; mensaje: string };

async function leer(s: FilaServidor): Promise<Lectura> {
  let remoto;
  try {
    remoto = await conectarServidor(s);
  } catch (err) {
    return {
      ok: false,
      mensaje: `No se pudo preparar SSH en el Panel: ${(err as Error).message}`,
    };
  }
  const r = await ejecutarConResultado(
    remoto({ comando: "sh", args: ["-c", SCRIPT_ESTADO] }),
  );
  // 255 is ssh's own failure; anything else came from the remote script.
  if (r.codigo === 255 || r.codigo === null)
    return { ok: false, mensaje: falloConexion(s, r.stderr).mensaje };
  if (r.codigo !== 0)
    return { ok: false, mensaje: `Docker no responde: ${r.stderr.trim()}` };
  try {
    return { ok: true, estado: parsearEstado(r.stdout) };
  } catch (err) {
    return { ok: false, mensaje: (err as Error).message };
  }
}

async function comprobar(s: FilaServidor & { nombre: string }): Promise<void> {
  const lectura = await leer(s);
  const avisar = (resultado: "exito" | "error", output: string) =>
    void enviarNotificacion({
      evento: "servidor",
      proyectoNombre: s.nombre,
      clienteSlug: "servidores",
      rama: "—",
      sha: null,
      resultado,
      output,
    });

  if (lectura.ok) {
    fallos.delete(s.id);
    await prisma.servidor.update({
      where: { id: s.id },
      data: {
        ultimoContactoEn: new Date(),
        ultimoError: null,
        ...lectura.estado,
      },
    });
    if (avisados.delete(s.id))
      avisar("exito", "El Panel vuelve a conectar con el servidor.");
    return;
  }

  const lecturas = (fallos.get(s.id) ?? 0) + 1;
  fallos.set(s.id, lecturas);
  await prisma.servidor.update({
    where: { id: s.id },
    data: { ultimoError: lectura.mensaje },
  });
  if (lecturas >= LECTURAS_PARA_AVISO && !avisados.has(s.id)) {
    avisados.add(s.id);
    avisar("error", lectura.mensaje);
  }
}

// A hung SSH connection can outlast the minute between rounds (ssh gives up
// after ~45 s without answers): rounds must not pile up behind it.
export async function comprobarServidores(): Promise<void> {
  if (global.comprobandoServidores) return;
  global.comprobandoServidores = true;
  try {
    const servidores = await prisma.servidor.findMany({
      include: { credencial: true },
    });
    const resultados = await Promise.allSettled(servidores.map(comprobar));
    for (const r of resultados)
      if (r.status === "rejected")
        log.warn({ err: r.reason }, "No se pudo comprobar un servidor");
  } catch (err) {
    log.warn({ err }, "No se pudo comprobar el estado de los servidores");
  } finally {
    global.comprobandoServidores = false;
  }
}
