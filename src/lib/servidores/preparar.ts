import { createHmac } from "node:crypto";
import { stringify } from "yaml";
import type { Proceso } from "@/lib/backups/procesos";
import { LIMITE_LOGS } from "@/lib/compose";
import {
  aplicarConfiguracionProxy,
  type DepsAplicar,
} from "@/lib/proxy/aplicar";
import { PUERTO_PING } from "@/lib/proxy/estatico";
import type { ConfiguracionProxy } from "@/lib/schemas/proxy";
import { probarConexion, type Ejecutor } from "./probar";
import type { DatosConexion } from "./ssh";

export const RUTAS_SERVIDOR = {
  panelId: "/var/vicagr/.panel-id",
  compose: "/var/vicagr/traefik/compose.yml",
  estatico: "/var/vicagr/traefik/static/traefik.yml",
  tokenCloudflare: "/var/vicagr/traefik/static/cf-token",
  dinamica: "/var/vicagr/traefik/dynamic",
  tls: "/var/vicagr/traefik/dynamic/_proxy.yml",
};

// Marks which Panel manages a Servidor without revealing anything: two Panels
// deploying to the same VPS would overwrite each other's Traefik config.
export function idPanel(encryptionKey: string): string {
  return createHmac("sha256", encryptionKey)
    .update("vicagr-panel-id")
    .digest("hex")
    .slice(0, 32);
}

// The same Traefik service as the Panel's own docker-compose.yml.
export function composeTraefik(imagen: string): string {
  return stringify({
    name: "vicagr",
    networks: { "vicagr-net": { name: "vicagr-net", external: true } },
    volumes: { letsencrypt: {} },
    services: {
      traefik: {
        image: imagen,
        container_name: "traefik",
        restart: "unless-stopped",
        logging: LIMITE_LOGS,
        command: ["--configFile=/etc/traefik/static/traefik.yml"],
        environment: {
          CF_DNS_API_TOKEN_FILE: "/etc/traefik/static/cf-token",
        },
        networks: ["vicagr-net"],
        ports: ["80:80", "443:443"],
        volumes: [
          "/var/run/docker.sock:/var/run/docker.sock:ro",
          "/var/vicagr/traefik/static:/etc/traefik/static:ro",
          "/var/vicagr/traefik/dynamic:/etc/traefik/dynamic",
          "letsencrypt:/letsencrypt",
        ],
      },
    },
  });
}

class FalloPaso extends Error {}

function enServidor(remoto: (p: Proceso) => Proceso, ejecutar: Ejecutor) {
  const en = (comando: string, args: string[], entrada?: string) =>
    ejecutar(remoto({ comando, args }), entrada);
  const exigir = async (
    mensaje: string,
    comando: string,
    args: string[],
    entrada?: string,
  ) => {
    const r = await en(comando, args, entrada);
    if (r.codigo !== 0) throw new FalloPaso(`${mensaje}: ${r.stderr.trim()}`);
    return r.stdout;
  };
  return {
    en,
    exigir,
    leer: async (ruta: string): Promise<string | null> => {
      const r = await en("sh", [
        "-c",
        'test -e "$1" || exit 3; cat "$1"',
        "sh",
        ruta,
      ]);
      if (r.codigo === 3) return null;
      if (r.codigo !== 0)
        throw new FalloPaso(`No se pudo leer ${ruta}: ${r.stderr.trim()}`);
      return r.stdout;
    },
    // Only the Panel's user may read them: the Cloudflare token is one.
    escribir: async (ruta: string, contenido: string) => {
      await exigir(
        `No se pudo escribir ${ruta}`,
        "sh",
        ["-c", 'umask 077 && cat > "$1"', "sh", ruta],
        contenido,
      );
    },
  };
}

// aplicarConfiguracionProxy's steps over SSH, so a remote Traefik gets the same
// apply-and-roll-back as the Panel's own.
export function depsAplicarRemoto(
  remoto: (p: Proceso) => Proceso,
  ejecutar: Ejecutor,
): DepsAplicar {
  const s = enServidor(remoto, ejecutar);
  return {
    leerEstatico: () => s.leer(RUTAS_SERVIDOR.estatico),
    escribirEstatico: (c) => s.escribir(RUTAS_SERVIDOR.estatico, c),
    guardarPrevio: (c) => s.escribir(`${RUTAS_SERVIDOR.estatico}.prev`, c),
    escribirTokenCloudflare: async (token) => {
      if (token !== null)
        return s.escribir(RUTAS_SERVIDOR.tokenCloudflare, token);
      await s.exigir("No se pudo borrar el token de Cloudflare", "rm", [
        "-f",
        RUTAS_SERVIDOR.tokenCloudflare,
      ]);
    },
    escribirTls: (c) => s.escribir(RUTAS_SERVIDOR.tls, c),
    reiniciarTraefik: async () => {
      await s.exigir("No se pudo reiniciar Traefik", "docker", [
        "restart",
        "-t",
        "5",
        "traefik",
      ]);
    },
    // The ping entrypoint is not published on the VPS: asked from inside.
    traefikResponde: async () =>
      (
        await s.en("docker", [
          "exec",
          "traefik",
          "wget",
          "-qO-",
          `http://127.0.0.1:${PUERTO_PING}/ping`,
        ])
      ).codigo === 0,
    ultimasLineasLog: async () =>
      (
        await s.en("sh", ["-c", "docker logs --tail 30 traefik 2>&1"])
      ).stdout.trim(),
    esperar: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

export type DatosPreparar = {
  panelId: string;
  imagenTraefik: string;
  config: ConfiguracionProxy;
  opciones: Parameters<typeof aplicarConfiguracionProxy>[1];
  tokenCloudflare: string | null;
};

export type ResultadoPreparar =
  { ok: true } | { ok: false; mensaje: string; log?: string };

export async function prepararServidor(
  servidor: DatosConexion,
  remoto: (p: Proceso) => Proceso,
  ejecutar: Ejecutor,
  datos: DatosPreparar,
  espera?: { intentos: number; intervaloMs?: number },
): Promise<ResultadoPreparar> {
  const prueba = await probarConexion(servidor, remoto, ejecutar);
  if (!prueba.ok) return { ok: false, mensaje: prueba.mensaje };

  const s = enServidor(remoto, ejecutar);
  try {
    const marca = await s.leer(RUTAS_SERVIDOR.panelId);
    if (marca === null)
      await s.escribir(RUTAS_SERVIDOR.panelId, `${datos.panelId}\n`);
    else if (marca.trim() !== datos.panelId)
      return {
        ok: false,
        mensaje: `Este servidor lo gestiona otro Panel (${RUTAS_SERVIDOR.panelId}). Si es un VPS reutilizado y ese Panel ya no existe, borra el fichero y vuelve a preparar.`,
      };

    if ((await s.en("docker", ["network", "inspect", "vicagr-net"])).codigo)
      await s.exigir("No se pudo crear la red vicagr-net", "docker", [
        "network",
        "create",
        "vicagr-net",
      ]);

    await s.escribir(
      RUTAS_SERVIDOR.compose,
      composeTraefik(datos.imagenTraefik),
    );
    await s.exigir("No se pudo levantar Traefik", "docker", [
      "compose",
      "-p",
      "vicagr",
      "-f",
      RUTAS_SERVIDOR.compose,
      "up",
      "-d",
      "--remove-orphans",
    ]);

    const deps = depsAplicarRemoto(remoto, ejecutar);
    await deps.escribirTokenCloudflare(datos.tokenCloudflare);
    const r = await aplicarConfiguracionProxy(
      datos.config,
      datos.opciones,
      deps,
      espera,
    );
    if (r.resultado === "aplicada") return { ok: true };
    return {
      ok: false,
      // The generic message points to the Panel's own SSH tunnel.
      mensaje:
        r.resultado === "revertida"
          ? r.mensaje
          : "Traefik no arranca en el servidor con esta configuración: revisa su log.",
      log: r.log,
    };
  } catch (err) {
    return { ok: false, mensaje: (err as Error).message };
  }
}
