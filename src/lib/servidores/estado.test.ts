import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: { servidor: { findMany: vi.fn(), update: vi.fn() } },
}));
vi.mock("@/lib/docker/ssh", () => ({
  conectarServidor: vi.fn(),
  ejecutarConResultado: vi.fn(),
}));
vi.mock("@/lib/notificaciones", () => ({ enviarNotificacion: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { child: () => ({ warn: vi.fn() }) },
}));

import { conectarServidor, ejecutarConResultado } from "@/lib/docker/ssh";
import { enviarNotificacion } from "@/lib/notificaciones";
import { prisma } from "@/lib/prisma";
import {
  comprobarServidores,
  olvidarFallosServidores,
  parsearEstado,
  SCRIPT_ESTADO,
} from "./estado";

// Δtotal = 800, Δocioso = 650 → 18.75 %
const SALIDA = [
  "cpu  100 0 50 750 0 0 0 0",
  "cpu  200 0 100 1400 0 0 0 0",
  "@@",
  "MemTotal:       4194304 kB",
  "MemAvailable:   3145728 kB",
  "@@",
  "/dev/sda1 39062500 9765625 27343750 27% /",
  "@@",
  "3 29.1.3",
  "",
].join("\n");

describe("parsearEstado", () => {
  it("saca CPU, RAM, disco, contenedores en marcha y versión de Docker", () => {
    expect(parsearEstado(SALIDA)).toEqual({
      metricas: {
        cpu: 18.8,
        ram: { usado: 1, total: 4, unidad: "GB" },
        disco: { usado: 11.2, total: 37.3, unidad: "GB" },
      },
      contenedores: 3,
      dockerVersion: "29.1.3",
    });
  });

  it("rechaza una salida incompleta", () => {
    expect(() => parsearEstado("cpu  1 2 3 4\n@@\n")).toThrow(
      "Respuesta inesperada del servidor",
    );
  });

  it("rechaza números que no lo son", () => {
    expect(() =>
      parsearEstado(SALIDA.replace("3 29.1.3", "tres 29.1.3")),
    ).toThrow("Respuesta inesperada del servidor");
  });
});

describe("SCRIPT_ESTADO", () => {
  it("lee dos veces /proc/stat para calcular la CPU y falla si Docker no responde", () => {
    expect(SCRIPT_ESTADO.match(/head -n1 \/proc\/stat/g)).toHaveLength(2);
    expect(SCRIPT_ESTADO).toMatch(/^set -e/);
    expect(SCRIPT_ESTADO).toContain("df -kP /var/vicagr");
    expect(SCRIPT_ESTADO).toContain("docker info --format");
  });
});

const fila = {
  id: "s1",
  nombre: "hetzner-1",
  host: "hetzner-1.ts.net",
  puerto: 22,
  usuario: "vicagr",
  hostKeyTipo: "ssh-ed25519",
  hostKeyClave: "AAAA",
  credencial: {
    clavePublica: "ssh-ed25519 AAAA",
    clavePrivadaCifrada: "c",
    iv: "i",
    authTag: "t",
  },
};

const responde = (codigo: number, stdout = "", stderr = "") =>
  vi.mocked(ejecutarConResultado).mockResolvedValue({
    codigo,
    stdout,
    stderr,
  });

describe("comprobarServidores", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    olvidarFallosServidores();
    vi.mocked(prisma.servidor.findMany).mockResolvedValue([fila] as never);
    vi.mocked(conectarServidor).mockResolvedValue((p) => ({
      comando: "ssh",
      args: ["srv-s1", p.comando, ...p.args],
    }));
  });

  it("guarda el contacto, las métricas y la versión de Docker", async () => {
    responde(0, SALIDA);

    await comprobarServidores();

    expect(conectarServidor).toHaveBeenCalledWith(fila);
    expect(ejecutarConResultado).toHaveBeenCalledWith({
      comando: "ssh",
      args: ["srv-s1", "sh", "-c", SCRIPT_ESTADO],
    });
    expect(prisma.servidor.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: {
        ultimoContactoEn: expect.any(Date),
        ultimoError: null,
        dockerVersion: "29.1.3",
        metricas: parsearEstado(SALIDA).metricas,
        contenedores: 3,
      },
    });
    expect(enviarNotificacion).not.toHaveBeenCalled();
  });

  it("sin servidores no hace nada", async () => {
    vi.mocked(prisma.servidor.findMany).mockResolvedValue([]);

    await comprobarServidores();

    expect(ejecutarConResultado).not.toHaveBeenCalled();
  });

  it("avisa de «sin conexión» a la segunda lectura fallida, una sola vez", async () => {
    responde(255, "", "ssh: connect to host x port 22: Connection timed out");

    await comprobarServidores();
    expect(prisma.servidor.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: {
        ultimoError: expect.stringContaining(
          "No responde: hetzner-1.ts.net:22",
        ),
      },
    });
    expect(enviarNotificacion).not.toHaveBeenCalled();

    await comprobarServidores();
    await comprobarServidores();
    expect(enviarNotificacion).toHaveBeenCalledOnce();
    expect(enviarNotificacion).toHaveBeenCalledWith({
      evento: "servidor",
      proyectoNombre: "hetzner-1",
      clienteSlug: "servidores",
      rama: "—",
      sha: null,
      resultado: "error",
      output: expect.stringContaining("No responde"),
    });
  });

  it("avisa de que se recupera solo si antes avisó de la caída", async () => {
    responde(255, "", "Connection refused");
    await comprobarServidores();
    responde(0, SALIDA);
    await comprobarServidores();
    expect(enviarNotificacion).not.toHaveBeenCalled();

    responde(255, "", "Connection refused");
    await comprobarServidores();
    await comprobarServidores();
    responde(0, SALIDA);
    await comprobarServidores();

    expect(enviarNotificacion).toHaveBeenCalledTimes(2);
    expect(enviarNotificacion).toHaveBeenLastCalledWith(
      expect.objectContaining({
        evento: "servidor",
        resultado: "exito",
        output: "El Panel vuelve a conectar con el servidor.",
      }),
    );
  });

  it("si conecta pero Docker falla lo cuenta como fallo con su motivo", async () => {
    responde(
      1,
      "",
      "Cannot connect to the Docker daemon at unix:///var/run/docker.sock.",
    );

    await comprobarServidores();

    expect(prisma.servidor.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: {
        ultimoError:
          "Docker no responde: Cannot connect to the Docker daemon at unix:///var/run/docker.sock.",
      },
    });
  });

  it("una respuesta que no entiende también es un fallo", async () => {
    responde(0, "basura");

    await comprobarServidores();

    expect(prisma.servidor.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: { ultimoError: "Respuesta inesperada del servidor" },
    });
  });

  it("si no puede preparar SSH en el Panel lo guarda como fallo", async () => {
    vi.mocked(conectarServidor).mockRejectedValue(
      new Error("ssh-agent no arrancó"),
    );

    await comprobarServidores();

    expect(prisma.servidor.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: {
        ultimoError:
          "No se pudo preparar SSH en el Panel: ssh-agent no arrancó",
      },
    });
  });

  it("un servidor que falla no impide comprobar los demás ni rompe la vigilancia", async () => {
    vi.mocked(prisma.servidor.findMany).mockResolvedValue([
      fila,
      { ...fila, id: "s2", nombre: "hetzner-2" },
    ] as never);
    responde(0, SALIDA);
    vi.mocked(prisma.servidor.update)
      .mockRejectedValueOnce(new Error("BD caída"))
      .mockResolvedValue({} as never);

    await expect(comprobarServidores()).resolves.toBeUndefined();
    expect(prisma.servidor.update).toHaveBeenCalledTimes(2);
  });

  it("no empieza otra ronda mientras la anterior sigue esperando a un servidor", async () => {
    let responder: (r: {
      codigo: number;
      stdout: string;
      stderr: string;
    }) => void = () => {};
    vi.mocked(ejecutarConResultado).mockReturnValueOnce(
      new Promise((r) => (responder = r)),
    );

    const primera = comprobarServidores();
    await comprobarServidores();
    expect(prisma.servidor.findMany).toHaveBeenCalledOnce();

    responder({ codigo: 0, stdout: SALIDA, stderr: "" });
    await primera;
    responde(0, SALIDA);
    await comprobarServidores();
    expect(prisma.servidor.findMany).toHaveBeenCalledTimes(2);
  });

  it("si la BD no responde no lanza", async () => {
    vi.mocked(prisma.servidor.findMany).mockRejectedValue(new Error("BD"));

    await expect(comprobarServidores()).resolves.toBeUndefined();
  });
});
