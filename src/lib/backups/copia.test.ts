import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  cargar: vi.fn(),
  crearSnapshot: vi.fn(),
  retencion: vi.fn(),
  comprobar: vi.fn(),
  pgDump: vi.fn(),
  leerTraefik: vi.fn(),
  notificar: vi.fn(),
  servidores: vi.fn(),
  destinoDeServidor: vi.fn(),
  fs: {
    mkdtemp: vi.fn(),
    mkdir: vi.fn(),
    writeFile: vi.fn(),
    rm: vi.fn(),
    cp: vi.fn(),
  },
}));
vi.mock("@/env", () => ({
  env: {
    DATABASE_URL: "postgresql://u:p@db/bd",
    TRAEFIK_DYNAMIC_DIR: "/etc/traefik/dynamic",
    TRAEFIK_STATIC_DIR: "/etc/traefik/static",
    ACME_JSON_PATH: "/letsencrypt/acme.json",
    REPOS_DIR: "/r",
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    backup: { create: m.create, update: m.update },
    servidor: { findMany: m.servidores },
  },
}));
vi.mock("@/lib/docker/ssh", () => ({
  destinoDeServidor: m.destinoDeServidor,
}));
vi.mock("@/lib/servidores/preparar", () => ({
  RUTAS_SERVIDOR: { dinamica: "/var/vicagr/traefik/dynamic" },
}));
vi.mock("@/lib/logger", () => ({
  logger: { child: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }) },
}));
vi.mock("@/lib/docker/traefik", () => ({ leerFicheroTraefik: m.leerTraefik }));
vi.mock("@/lib/notificaciones", () => ({ notificarFalloBackup: m.notificar }));
vi.mock("node:fs/promises", () => m.fs);
vi.mock("./configuracion", () => ({
  cargarConfigResuelta: m.cargar,
  conRestic: (_c: unknown, signal: AbortSignal, fn: (r: unknown) => unknown) =>
    fn({ env: {}, args: [], signal }),
}));
vi.mock("./restic", () => ({
  crearSnapshot: m.crearSnapshot,
  aplicarRetencion: m.retencion,
  comprobarDestino: m.comprobar,
}));
vi.mock("./postgres", () => ({ pgDump: m.pgDump }));

import {
  copiarPanel,
  hacerCopia,
  iniciarCopia,
  registrarFalloSinIniciar,
} from "./copia";
import {
  OperacionEnCurso,
  hayOperacionEnCurso,
  soltarOperacion,
} from "./operacion";

const esperar = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  soltarOperacion();
  m.create.mockResolvedValue({ id: "b1" });
  m.update.mockResolvedValue({});
  m.cargar.mockResolvedValue({
    clave: "c",
    destino: { tipo: "s3" },
    retencion: { diarias: 5, semanales: 2, mensuales: 3 },
  });
  m.fs.mkdtemp.mockResolvedValue("/tmp/vicagr-backup-x");
  m.fs.cp.mockReset().mockResolvedValue(undefined);
  m.pgDump.mockResolvedValue(undefined);
  m.comprobar.mockResolvedValue(undefined);
  m.leerTraefik.mockResolvedValue('{"letsencrypt":{}}');
  m.servidores.mockResolvedValue([]);
  m.crearSnapshot.mockResolvedValue({
    snapshotId: "snap1",
    bytesAnadidos: 4096,
  });
});

describe("hacerCopia: Traefik de los servidores", () => {
  const destino = {
    ficheros: {
      listar: vi.fn(),
      leer: vi.fn(),
    },
  };
  const S1 = { id: "s1", nombre: "vps-1" };
  const S2 = { id: "s2", nombre: "vps-2" };
  const base = "/tmp/vicagr-backup-x/traefik/servidores";

  beforeEach(() => {
    destino.ficheros.listar.mockResolvedValue(["acme_web.yml", "_proxy.yml"]);
    destino.ficheros.leer.mockImplementation(async (r: string) =>
      r.endsWith("acme_web.yml") ? "http: {}" : null,
    );
    m.destinoDeServidor.mockResolvedValue(destino);
  });

  it("guarda la config dinámica y el acme.json de cada servidor", async () => {
    m.servidores.mockResolvedValue([S1]);
    m.leerTraefik.mockImplementation(async (_r: string, d?: unknown) =>
      d === destino ? "acme-remoto" : "acme-local",
    );
    await hacerCopia(
      "b1",
      { clave: "c" } as never,
      new AbortController().signal,
    );

    expect(m.servidores).toHaveBeenCalledWith({
      include: { credencial: true },
    });
    expect(m.destinoDeServidor).toHaveBeenCalledWith(S1);
    expect(destino.ficheros.listar).toHaveBeenCalledWith(
      "/var/vicagr/traefik/dynamic",
    );
    expect(m.fs.writeFile).toHaveBeenCalledWith(
      `${base}/s1/servidor.txt`,
      "vps-1\n",
    );
    expect(m.fs.writeFile).toHaveBeenCalledWith(
      `${base}/s1/dynamic/acme_web.yml`,
      "http: {}",
    );
    // A file gone between listing and reading is skipped.
    expect(m.fs.writeFile).not.toHaveBeenCalledWith(
      `${base}/s1/dynamic/_proxy.yml`,
      expect.anything(),
    );
    expect(m.fs.writeFile).toHaveBeenCalledWith(
      `${base}/s1/acme.json`,
      "acme-remoto",
      { mode: 0o600 },
    );
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ resultado: "exito" }),
      }),
    );
  });

  it("un servidor sin conexión no impide copiar el Panel ni los demás", async () => {
    m.servidores.mockResolvedValue([S1, S2]);
    m.destinoDeServidor.mockImplementation(async (s: { id: string }) => {
      if (s.id === "s1") throw new Error("ssh: timeout");
      return destino;
    });
    await hacerCopia(
      "b1",
      { clave: "c" } as never,
      new AbortController().signal,
    );
    expect(m.fs.writeFile).toHaveBeenCalledWith(
      `${base}/s2/acme.json`,
      '{"letsencrypt":{}}',
      { mode: 0o600 },
    );
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ resultado: "exito" }),
      }),
    );
  });

  it("si no se pueden leer los servidores de la BD, la copia sigue", async () => {
    m.servidores.mockRejectedValue(new Error("BD"));
    await hacerCopia(
      "b1",
      { clave: "c" } as never,
      new AbortController().signal,
    );
    expect(m.destinoDeServidor).not.toHaveBeenCalled();
    expect(m.crearSnapshot).toHaveBeenCalled();
  });
});

describe("iniciarCopia", () => {
  it("prepara dump + Traefik, sube, aplica retención, marca éxito y borra la carpeta", async () => {
    expect(await iniciarCopia("manual")).toEqual({ id: "b1" });
    await esperar();

    expect(m.create).toHaveBeenCalledWith({
      data: { operacion: "copia", origen: "manual" },
    });
    expect(m.pgDump).toHaveBeenCalledWith(
      "postgresql://u:p@db/bd",
      "/tmp/vicagr-backup-x/panel-db.dump",
      expect.any(AbortSignal),
    );
    expect(m.fs.cp).toHaveBeenCalledWith(
      "/etc/traefik/dynamic",
      "/tmp/vicagr-backup-x/traefik/dynamic",
      { recursive: true },
    );
    expect(m.fs.cp).toHaveBeenCalledWith(
      "/etc/traefik/static",
      "/tmp/vicagr-backup-x/traefik/static",
      { recursive: true },
    );
    expect(m.fs.writeFile).toHaveBeenCalledWith(
      "/tmp/vicagr-backup-x/traefik/acme.json",
      '{"letsencrypt":{}}',
      { mode: 0o600 },
    );
    expect(m.crearSnapshot).toHaveBeenCalledWith(
      expect.anything(),
      "/tmp/vicagr-backup-x",
    );
    expect(m.retencion).toHaveBeenCalledWith(expect.anything(), {
      diarias: 5,
      semanales: 2,
      mensuales: 3,
    });
    // A dead destination must fail in seconds, not after restic's retries.
    expect(m.comprobar.mock.invocationCallOrder[0]!).toBeLessThan(
      m.pgDump.mock.invocationCallOrder[0]!,
    );
    expect(m.update).toHaveBeenCalledWith({
      where: { id: "b1" },
      data: {
        resultado: "exito",
        snapshotId: "snap1",
        bytesAnadidos: BigInt(4096),
        finalizadoEn: expect.any(Date),
      },
    });
    expect(m.fs.rm).toHaveBeenCalledWith("/tmp/vicagr-backup-x", {
      recursive: true,
      force: true,
    });
    expect(hayOperacionEnCurso()).toBe(false);
  });

  it("sin acme.json legible la copia sigue (los certificados se regeneran)", async () => {
    m.leerTraefik.mockRejectedValue(new Error("no such container"));
    await iniciarCopia("manual");
    await esperar();
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ resultado: "exito" }),
      }),
    );
  });

  it("sin config estática de Traefik (instalación anterior a 2.3.0) la copia sigue", async () => {
    m.fs.cp.mockImplementation(async (origen: string) => {
      if (origen === "/etc/traefik/static")
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    await iniciarCopia("manual");
    await esperar();
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ resultado: "exito" }),
      }),
    );
  });

  it("si falla un paso: error con el motivo, aviso y carpeta borrada", async () => {
    m.pgDump.mockRejectedValue(
      new Error("pg_dump terminó con código 1:\nconnection refused"),
    );
    await iniciarCopia("manual");
    await esperar();
    expect(m.update).toHaveBeenCalledWith({
      where: { id: "b1" },
      data: {
        resultado: "error",
        error: "pg_dump terminó con código 1:\nconnection refused",
        finalizadoEn: expect.any(Date),
      },
    });
    expect(m.notificar).toHaveBeenCalledWith({
      operacion: "copia",
      origen: "manual",
      error: expect.stringContaining("connection refused"),
    });
    expect(m.fs.rm).toHaveBeenCalled();
    expect(hayOperacionEnCurso()).toBe(false);
  });

  it("con el destino caído falla enseguida, sin hacer el dump", async () => {
    m.comprobar.mockRejectedValue(
      new Error("El destino no responde (30 s): Stat: no such host"),
    );
    await iniciarCopia("manual");
    await esperar();
    expect(m.pgDump).not.toHaveBeenCalled();
    expect(m.update).toHaveBeenCalledWith({
      where: { id: "b1" },
      data: {
        resultado: "error",
        error: "El destino no responde (30 s): Stat: no such host",
        finalizadoEn: expect.any(Date),
      },
    });
  });

  it("rechaza una segunda copia mientras hay otra en curso sin crear otra fila", async () => {
    m.crearSnapshot.mockReturnValue(new Promise(() => {}));
    await iniciarCopia("manual");
    await expect(iniciarCopia("manual")).rejects.toBeInstanceOf(
      OperacionEnCurso,
    );
    expect(m.create).toHaveBeenCalledTimes(1);
  });

  it("sin configuración no toma la operación ni crea fila", async () => {
    m.cargar.mockRejectedValue(
      new Error("Backups sin configurar: no hay destino"),
    );
    await expect(iniciarCopia("manual")).rejects.toThrow("no hay destino");
    expect(m.create).not.toHaveBeenCalled();
    expect(hayOperacionEnCurso()).toBe(false);
  });

  it("si no se puede crear la fila, suelta la operación", async () => {
    m.create.mockRejectedValue(new Error("BD caída"));
    await expect(iniciarCopia("manual")).rejects.toThrow("BD caída");
    expect(hayOperacionEnCurso()).toBe(false);
  });

  it("si no se puede registrar el fallo, no lanza y suelta la operación", async () => {
    m.pgDump.mockRejectedValue("fallo sin Error");
    m.update.mockRejectedValue(new Error("BD caída"));
    await iniciarCopia("manual");
    await esperar();
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ error: "fallo sin Error" }),
      }),
    );
    expect(m.notificar).not.toHaveBeenCalled();
    expect(hayOperacionEnCurso()).toBe(false);
  });

  it("al superar el límite se cancela con un motivo claro", async () => {
    vi.useFakeTimers();
    m.crearSnapshot.mockImplementation(
      (r: { signal: AbortSignal }) =>
        new Promise((_, rej) =>
          r.signal.addEventListener("abort", () =>
            rej(new DOMException("This operation was aborted", "AbortError")),
          ),
        ),
    );
    await iniciarCopia("manual");
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    vi.useRealTimers();
    await esperar();
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          resultado: "error",
          error: "Cancelado: superó 60 minutos",
        }),
      }),
    );
  });
});

describe("hacerCopia", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.fs.mkdtemp.mockResolvedValue("/tmp/vicagr-backup-x");
    m.pgDump.mockResolvedValue(undefined);
    m.comprobar.mockResolvedValue(undefined);
    m.update.mockResolvedValue({});
    m.crearSnapshot.mockResolvedValue({ snapshotId: "s", bytesAnadidos: 1 });
  });

  it("sin retención no poda el repositorio (la copia previa a restaurar)", async () => {
    await hacerCopia(
      "b1",
      { clave: "c", destino: { tipo: "s3" } } as never,
      new AbortController().signal,
      { retencion: false },
    );
    expect(m.crearSnapshot).toHaveBeenCalled();
    expect(m.retencion).not.toHaveBeenCalled();
  });
});

describe("copiarPanel (dentro del ciclo diario)", () => {
  const config = { clave: "c", destino: { tipo: "s3" } } as never;
  const abortable = (r: { signal: AbortSignal }) =>
    new Promise((_, rej) =>
      r.signal.addEventListener("abort", () =>
        rej(new DOMException("This operation was aborted", "AbortError")),
      ),
    );

  it("sin comprobar el destino ni retención: copia y marca éxito", async () => {
    const ciclo = new AbortController();
    expect(
      await copiarPanel("b1", config, ciclo.signal, {
        origen: "programado",
        comprobar: false,
        retencion: false,
      }),
    ).toBe(true);
    expect(m.comprobar).not.toHaveBeenCalled();
    expect(m.retencion).not.toHaveBeenCalled();
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ resultado: "exito" }),
      }),
    );
  });

  it("si falla: fila en error, aviso y false", async () => {
    m.pgDump.mockRejectedValue(new Error("connection refused"));
    expect(
      await copiarPanel("b1", config, new AbortController().signal, {
        origen: "programado",
      }),
    ).toBe(false);
    expect(m.update).toHaveBeenCalledWith({
      where: { id: "b1" },
      data: {
        resultado: "error",
        error: "connection refused",
        finalizadoEn: expect.any(Date),
      },
    });
    expect(m.notificar).toHaveBeenCalledWith({
      operacion: "copia",
      origen: "programado",
      error: "connection refused",
    });
  });

  it("su límite de 60 minutos corta la copia del Panel, no el ciclo", async () => {
    vi.useFakeTimers();
    m.crearSnapshot.mockImplementation(abortable);
    const ciclo = new AbortController();
    const hecho = copiarPanel("b1", config, ciclo.signal, {
      origen: "programado",
    });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    vi.useRealTimers();
    expect(await hecho).toBe(false);
    expect(ciclo.signal.aborted).toBe(false);
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          error: "Cancelado: superó 60 minutos",
        }),
      }),
    );
  });

  it("cancelar el ciclo la corta con el motivo de la cancelación", async () => {
    m.crearSnapshot.mockImplementation(abortable);
    const ciclo = new AbortController();
    const hecho = copiarPanel("b1", config, ciclo.signal, {
      origen: "programado",
    });
    await vi.waitFor(() => expect(m.crearSnapshot).toHaveBeenCalled());
    ciclo.abort("Cancelado por ana");
    expect(await hecho).toBe(false);
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ error: "Cancelado por ana" }),
      }),
    );
  });
});

describe("registrarFalloSinIniciar", () => {
  it("deja una fila programada en error y avisa", async () => {
    await registrarFalloSinIniciar(
      new Error("Backups sin configurar: destino SFTP incompleto"),
    );
    expect(m.create).toHaveBeenCalledWith({
      data: {
        operacion: "copia",
        origen: "programado",
        resultado: "error",
        error: "Backups sin configurar: destino SFTP incompleto",
        finalizadoEn: expect.any(Date),
      },
    });
    expect(m.notificar).toHaveBeenCalledWith({
      operacion: "copia",
      origen: "programado",
      error: "Backups sin configurar: destino SFTP incompleto",
    });
  });

  it("también registra un fallo que no es Error", async () => {
    await registrarFalloSinIniciar("clave ilegible");
    expect(m.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ error: "clave ilegible" }),
    });
  });
});
