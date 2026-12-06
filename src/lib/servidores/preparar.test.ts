import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import type { Proceso } from "@/lib/backups/procesos";
import { generarTraefikEstatico } from "@/lib/proxy/estatico";
import { CONFIG_PROXY_POR_DEFECTO } from "@/lib/schemas/proxy";
import type { Ejecutor } from "./probar";
import {
  composeTraefik,
  depsAplicarRemoto,
  idPanel,
  prepararServidor,
  RUTAS_SERVIDOR,
} from "./preparar";

const servidor = { host: "vps.ts.net", puerto: 22, usuario: "vicagr" };
const remoto = (p: Proceso): Proceso => ({
  comando: "ssh",
  args: ["srv", p.comando, ...p.args],
});
const ok = (stdout = "") => ({ codigo: 0, stdout, stderr: "" });
const falla = (stderr = "", codigo = 1) => ({ codigo, stdout: "", stderr });
type Respuesta = ReturnType<typeof ok>;

const orden = (p: Proceso) => p.args.slice(1).join(" ");
const leer = (ruta: string) =>
  `sh -c test -e "$1" || exit 3; cat "$1" sh ${ruta}`;
const escribir = (ruta: string) => `sh -c umask 077 && cat > "$1" sh ${ruta}`;

// The remote machine as a map of files plus answers by command prefix.
function vps(
  ficheros: Record<string, string> = {},
  respuestas: Array<[string, Respuesta | ((n: number) => Respuesta)]> = [],
) {
  const llamadas = new Map<string, number>();
  const ejecutar = vi.fn(async (p: Proceso, entrada?: string) => {
    const o = orden(p);
    const n = (llamadas.get(o) ?? 0) + 1;
    llamadas.set(o, n);
    const r = respuestas.find(([prefijo]) => o.startsWith(prefijo));
    if (r) return typeof r[1] === "function" ? r[1](n) : r[1];
    const lectura = o.match(/^sh -c test -e .* sh (.+)$/);
    if (lectura)
      return lectura[1] in ficheros ? ok(ficheros[lectura[1]]) : falla("", 3);
    const escritura = o.match(/^sh -c umask 077 && cat > "\$1" sh (.+)$/);
    if (escritura) {
      ficheros[escritura[1]] = entrada ?? "";
      return ok();
    }
    if (o.startsWith("docker version")) return ok("29.1.3\n");
    if (o.startsWith("docker exec traefik wget")) return ok("OK");
    return ok();
  });
  return { ficheros, ejecutar: ejecutar as Ejecutor & typeof ejecutar };
}

const datos = {
  panelId: "panel-a",
  imagenTraefik: "traefik:v3.7.15",
  config: CONFIG_PROXY_POR_DEFECTO,
  opciones: {
    acmeStorage: "/letsencrypt/acme.json",
    acmeEmail: "ops@vicagr.es",
    tokenCloudflare: false,
  },
  tokenCloudflare: null,
};
const sinEspera = { intentos: 3, intervaloMs: 0 };

const comandos = (e: ReturnType<typeof vps>["ejecutar"]) =>
  e.mock.calls.map(([p]) => orden(p));

describe("idPanel", () => {
  it("es estable para la misma clave y no la contiene", () => {
    const clave = "ab".repeat(32);
    expect(idPanel(clave)).toBe(idPanel(clave));
    expect(idPanel(clave)).not.toBe(idPanel("cd".repeat(32)));
    expect(idPanel(clave)).toMatch(/^[0-9a-f]{32}$/);
    expect(idPanel(clave)).not.toContain(clave.slice(0, 8));
  });
});

describe("composeTraefik", () => {
  it("levanta Traefik en la red vicagr-net con la estática del Panel", () => {
    const c = parse(composeTraefik("traefik:v3.7.15"));
    expect(c.name).toBe("vicagr");
    expect(c.networks["vicagr-net"]).toEqual({
      name: "vicagr-net",
      external: true,
    });
    expect(c.services.traefik).toMatchObject({
      image: "traefik:v3.7.15",
      container_name: "traefik",
      restart: "unless-stopped",
      command: ["--configFile=/etc/traefik/static/traefik.yml"],
      environment: { CF_DNS_API_TOKEN_FILE: "/etc/traefik/static/cf-token" },
      networks: ["vicagr-net"],
      ports: ["80:80", "443:443"],
      logging: { driver: "json-file" },
    });
    expect(c.services.traefik.volumes).toEqual([
      "/var/run/docker.sock:/var/run/docker.sock:ro",
      "/var/vicagr/traefik/static:/etc/traefik/static:ro",
      "/var/vicagr/traefik/dynamic:/etc/traefik/dynamic",
      "letsencrypt:/letsencrypt",
    ]);
  });
});

describe("prepararServidor", () => {
  it("en un VPS nuevo lo marca, crea la red, escribe la config y levanta Traefik", async () => {
    const { ficheros, ejecutar } = vps({}, [
      ["docker network inspect", falla("No such network")],
    ]);

    const r = await prepararServidor(
      servidor,
      remoto,
      ejecutar,
      datos,
      sinEspera,
    );

    expect(r).toEqual({ ok: true });
    expect(ficheros[RUTAS_SERVIDOR.panelId]).toBe("panel-a\n");
    expect(ficheros[RUTAS_SERVIDOR.compose]).toBe(
      composeTraefik("traefik:v3.7.15"),
    );
    expect(ficheros[RUTAS_SERVIDOR.estatico]).toContain(
      "# generado por vicagr-panel",
    );
    expect(ficheros[RUTAS_SERVIDOR.tls]).toContain("minVersion");
    const hechos = comandos(ejecutar);
    expect(hechos).toContain("docker network create vicagr-net");
    expect(hechos).toContain(`rm -f ${RUTAS_SERVIDOR.tokenCloudflare}`);
    const up = hechos.indexOf(
      `docker compose -p vicagr -f ${RUTAS_SERVIDOR.compose} up -d --remove-orphans`,
    );
    expect(up).toBeGreaterThan(-1);
    expect(hechos.indexOf(escribir(RUTAS_SERVIDOR.estatico))).toBeGreaterThan(
      up,
    );
    expect(hechos).toContain("docker restart -t 5 traefik");
  });

  it("no rehace lo que ya está: red existente, mismo Panel y misma estática", async () => {
    const segunda = vps({
      [RUTAS_SERVIDOR.panelId]: "panel-a\n",
      [RUTAS_SERVIDOR.estatico]: generarTraefikEstatico(
        datos.config,
        datos.opciones,
      ),
    });

    expect(
      await prepararServidor(
        servidor,
        remoto,
        segunda.ejecutar,
        datos,
        sinEspera,
      ),
    ).toEqual({ ok: true });
    const hechos = comandos(segunda.ejecutar);
    expect(hechos).not.toContain("docker network create vicagr-net");
    expect(hechos).not.toContain(escribir(RUTAS_SERVIDOR.panelId));
    expect(hechos).not.toContain("docker restart -t 5 traefik");
  });

  it("con token de Cloudflare lo escribe para el desafío DNS-01", async () => {
    const { ficheros, ejecutar } = vps();

    await prepararServidor(
      servidor,
      remoto,
      ejecutar,
      {
        ...datos,
        tokenCloudflare: "cf-123",
        opciones: { ...datos.opciones, tokenCloudflare: true },
      },
      sinEspera,
    );

    expect(ficheros[RUTAS_SERVIDOR.tokenCloudflare]).toBe("cf-123");
    expect(ficheros[RUTAS_SERVIDOR.estatico]).toContain("letsencrypt-dns");
  });

  it("si la prueba de conexión falla devuelve su motivo sin tocar nada", async () => {
    const { ejecutar } = vps({}, [["true", falla("Connection refused", 255)]]);

    const r = await prepararServidor(
      servidor,
      remoto,
      ejecutar,
      datos,
      sinEspera,
    );

    expect(r).toEqual({
      ok: false,
      mensaje: expect.stringContaining("No responde"),
    });
    expect(ejecutar).toHaveBeenCalledOnce();
  });

  it("se niega si el servidor es de otro Panel", async () => {
    const { ejecutar } = vps({ [RUTAS_SERVIDOR.panelId]: "panel-b\n" });

    const r = await prepararServidor(
      servidor,
      remoto,
      ejecutar,
      datos,
      sinEspera,
    );

    expect(r).toEqual({
      ok: false,
      mensaje: expect.stringContaining("lo gestiona otro Panel"),
    });
    expect(comandos(ejecutar)).not.toContain(escribir(RUTAS_SERVIDOR.compose));
  });

  it("explica qué paso falla si un comando del VPS falla", async () => {
    const { ejecutar } = vps({}, [
      ["docker compose -p vicagr", falla("pull access denied")],
    ]);

    expect(
      await prepararServidor(servidor, remoto, ejecutar, datos, sinEspera),
    ).toEqual({
      ok: false,
      mensaje: "No se pudo levantar Traefik: pull access denied",
    });
  });

  it("si Traefik no arranca con la estática nueva vuelve a la anterior", async () => {
    const { ficheros, ejecutar } = vps(
      {
        [RUTAS_SERVIDOR.panelId]: "panel-a\n",
        [RUTAS_SERVIDOR.estatico]: "# anterior\n",
      },
      [
        // Fails while the new file is in place, answers once it is back.
        [
          "docker exec traefik wget",
          () =>
            ficheros[RUTAS_SERVIDOR.estatico] === "# anterior\n"
              ? ok("OK")
              : falla("connection refused"),
        ],
        ["sh -c docker logs", ok("level=error msg=bad config")],
      ],
    );

    const r = await prepararServidor(
      servidor,
      remoto,
      ejecutar,
      datos,
      sinEspera,
    );

    expect(r).toEqual({
      ok: false,
      mensaje:
        "Traefik no arrancó con la nueva configuración; se ha vuelto a la anterior.",
      log: "level=error msg=bad config",
    });
    expect(ficheros[`${RUTAS_SERVIDOR.estatico}.prev`]).toBe("# anterior\n");
    expect(ficheros[RUTAS_SERVIDOR.estatico]).toBe("# anterior\n");
  });

  it("si Traefik no arranca de ninguna manera lo dice sin hablar del túnel del Panel", async () => {
    const { ejecutar } = vps({}, [
      ["docker exec traefik wget", falla("no")],
      ["sh -c docker logs", ok("fatal")],
    ]);

    const r = await prepararServidor(
      servidor,
      remoto,
      ejecutar,
      datos,
      sinEspera,
    );

    expect(r).toEqual({
      ok: false,
      mensaje:
        "Traefik no arranca en el servidor con esta configuración: revisa su log.",
      log: "fatal",
    });
  });
});

describe("depsAplicarRemoto", () => {
  it("leer un fichero que falla por otro motivo que no existir es un error", async () => {
    const { ejecutar } = vps({}, [
      [leer(RUTAS_SERVIDOR.estatico), falla("Permission denied")],
    ]);
    await expect(
      depsAplicarRemoto(remoto, ejecutar).leerEstatico(),
    ).rejects.toThrow("Permission denied");
  });

  it("si no puede escribir lo dice", async () => {
    const { ejecutar } = vps({}, [
      [escribir(RUTAS_SERVIDOR.tls), falla("Read-only file system")],
    ]);
    await expect(
      depsAplicarRemoto(remoto, ejecutar).escribirTls("x"),
    ).rejects.toThrow(
      `No se pudo escribir ${RUTAS_SERVIDOR.tls}: Read-only file system`,
    );
  });

  it("espera lo que se le pide", async () => {
    vi.useFakeTimers();
    const { ejecutar } = vps();
    const espera = depsAplicarRemoto(remoto, ejecutar).esperar(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(espera).resolves.toBeUndefined();
    vi.useRealTimers();
  });
});
