import { describe, expect, it, vi } from "vitest";
import type { Proceso } from "@/lib/backups/procesos";
import { probarConexion, type Ejecutor } from "./probar";

const servidor = { host: "vps.ts.net", puerto: 22, usuario: "vicagr" };
const remoto = (p: Proceso): Proceso => ({
  comando: "ssh",
  args: ["srv", p.comando, ...p.args],
});
const ok = (stdout = "") => ({ codigo: 0, stdout, stderr: "" });
const falla = (stderr: string, codigo = 1) => ({ codigo, stdout: "", stderr });

// Answers by the remote command, so each test only states what differs.
function ejecutor(
  respuestas: Record<string, ReturnType<typeof ok>> = {},
): Ejecutor & ReturnType<typeof vi.fn> {
  return vi.fn(async (p: Proceso) => {
    const orden = p.args.slice(1).join(" ");
    const clave = Object.keys(respuestas).find((k) => orden.startsWith(k));
    if (clave) return respuestas[clave];
    if (orden.startsWith("docker version")) return ok("29.1.3\n");
    return ok();
  });
}

describe("probarConexion", () => {
  it("con todo en orden devuelve la versión de Docker", async () => {
    const ejecutar = ejecutor();
    expect(await probarConexion(servidor, remoto, ejecutar)).toEqual({
      ok: true,
      dockerVersion: "29.1.3",
    });
    expect(ejecutar.mock.calls.map(([p]) => p.args.slice(1).join(" "))).toEqual(
      [
        "true",
        "docker version --format {{.Server.Version}}",
        "docker compose version --short",
        "git --version",
        "test -w /var/vicagr/repos",
        "test -w /var/vicagr/traefik/dynamic",
        "test -w /var/vicagr/traefik/static",
      ],
    );
  });

  it.each([
    [
      "ssh: connect to host vps.ts.net port 22: Connection timed out",
      "no_responde",
      "No responde: vps.ts.net:22",
    ],
    [
      "Host key verification failed.",
      "host_key_desconocida",
      "Host key desconocida",
    ],
    [
      "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.",
      "host_key_cambiada",
      "Host key cambiada",
    ],
    [
      "vicagr@vps.ts.net: Permission denied (publickey).",
      "autenticacion",
      "Clave rechazada para el usuario vicagr",
    ],
    [
      "kex_exchange_identification: read: Connection reset by peer",
      "otro",
      "No se pudo conectar: kex_exchange_identification: read: Connection reset by peer",
    ],
  ])(
    "si ssh falla con «%s» se para en la conexión (%s)",
    async (stderr, error, mensaje) => {
      const ejecutar = ejecutor({ true: falla(stderr, 255) });
      const r = await probarConexion(servidor, remoto, ejecutar);
      expect(r).toMatchObject({ ok: false, paso: "conexion", error });
      expect(r.ok === false && r.mensaje).toContain(mensaje);
      expect(ejecutar).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [
      falla("sh: 1: docker: not found", 127),
      "sin_docker",
      "Docker no está instalado",
    ],
    [
      falla(
        "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock",
      ),
      "sin_permiso_docker",
      "añade vicagr al grupo docker",
    ],
    [
      falla(
        "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
      ),
      "docker_parado",
      "no está en marcha",
    ],
    [falla("algo raro"), "otro", "algo raro"],
  ])(
    "distingue por qué falla Docker (%#)",
    async (respuesta, error, mensaje) => {
      const r = await probarConexion(
        servidor,
        remoto,
        ejecutor({ "docker version": respuesta }),
      );
      expect(r).toMatchObject({ ok: false, paso: "docker", error });
      expect(r.ok === false && r.mensaje).toContain(mensaje);
    },
  );

  it("avisa si falta el plugin compose", async () => {
    const r = await probarConexion(
      servidor,
      remoto,
      ejecutor({
        "docker compose": falla("docker: 'compose' is not a docker command."),
      }),
    );
    expect(r).toMatchObject({
      ok: false,
      paso: "compose",
      error: "sin_compose",
    });
  });

  it("avisa si falta git", async () => {
    const r = await probarConexion(
      servidor,
      remoto,
      ejecutor({ git: falla("sh: 1: git: not found", 127) }),
    );
    expect(r).toMatchObject({ ok: false, paso: "git", error: "sin_git" });
  });

  it("dice en qué carpeta no puede escribir", async () => {
    const r = await probarConexion(
      servidor,
      remoto,
      ejecutor({ "test -w /var/vicagr/traefik/dynamic": falla("") }),
    );
    expect(r).toMatchObject({
      ok: false,
      paso: "escritura",
      error: "sin_escritura",
    });
    expect(r.ok === false && r.mensaje).toContain(
      "/var/vicagr/traefik/dynamic",
    );
  });

  it("si el ejecutor lanza (ssh no instalado en el Panel) lo cuenta como fallo de conexión", async () => {
    const ejecutar = vi.fn().mockRejectedValue(new Error("spawn ssh ENOENT"));
    const r = await probarConexion(servidor, remoto, ejecutar);
    expect(r).toMatchObject({ ok: false, paso: "conexion", error: "otro" });
    expect(r.ok === false && r.mensaje).toContain("spawn ssh ENOENT");
  });
});
