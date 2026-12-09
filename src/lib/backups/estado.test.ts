import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  config: vi.fn(),
  backupFindFirst: vi.fn(),
  proyectos: vi.fn(),
  writeFile: vi.fn(),
  rename: vi.fn(),
  warn: vi.fn(),
}));
vi.mock("@/env", () => ({ env: { BACKUPS_LOCAL_DIR: "/var/vicagr/backups" } }));
vi.mock("@/lib/logger", () => ({
  logger: { child: () => ({ warn: m.warn }) },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    configuracionBackup: { findUnique: m.config },
    backup: { findFirst: m.backupFindFirst },
    proyecto: { findMany: m.proyectos },
  },
}));
vi.mock("node:fs/promises", () => ({
  writeFile: m.writeFile,
  rename: m.rename,
}));

import { actualizarEstado, generarEstado } from "./estado";

const AHORA = new Date("2026-12-09T03:42:10Z");
const T = (h: number) => new Date(Date.UTC(2026, 11, 9, h));

type Where = { proyectoId: string | null; resultado?: string };

// The latest attempt and the latest good copy of each owner.
function historial(
  filas: Record<
    string,
    {
      ultimo?: object | null;
      correcta?: object | null;
    }
  >,
) {
  m.backupFindFirst.mockImplementation(async ({ where }: { where: Where }) => {
    const f = filas[where.proyectoId ?? "panel"] ?? {};
    return (where.resultado ? f.correcta : f.ultimo) ?? null;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.config.mockResolvedValue({ tipoDestino: "local" });
  m.proyectos.mockResolvedValue([]);
  m.writeFile.mockResolvedValue(undefined);
  m.rename.mockResolvedValue(undefined);
  historial({});
});

describe("generarEstado", () => {
  it("resume el Panel y cada Proyecto con copias activas", async () => {
    m.proyectos.mockResolvedValue([
      {
        id: "p1",
        nombre: "web",
        cliente: { slug: "acme" },
        servidor: { nombre: "hetzner-1" },
      },
      { id: "p2", nombre: "crm", cliente: { slug: "beta" }, servidor: null },
    ]);
    historial({
      panel: {
        ultimo: { iniciadoEn: T(3), resultado: "exito", error: null },
        correcta: {
          iniciadoEn: T(3),
          finalizadoEn: T(4),
          bytesAnadidos: 18350000n,
          elementos: [],
        },
      },
      p1: {
        ultimo: {
          iniciadoEn: T(3),
          resultado: "error",
          error: "bd:db: ERROR\nDETAIL: Key (email)=(ana@x.es) already exists",
        },
        correcta: {
          iniciadoEn: T(1),
          finalizadoEn: T(2),
          bytesAnadidos: null,
          elementos: [
            { bytesAnadidos: 400n },
            { bytesAnadidos: null },
            { bytesAnadidos: 12n },
          ],
        },
      },
    });

    const estado = await generarEstado(true, AHORA);

    expect(m.proyectos).toHaveBeenCalledWith({
      where: { backupsHabilitados: true },
      select: {
        id: true,
        nombre: true,
        cliente: { select: { slug: true } },
        servidor: { select: { nombre: true } },
      },
      orderBy: { id: "asc" },
    });
    expect(estado).toEqual({
      version: 1,
      generado: "2026-12-09T03:42:10.000Z",
      copiaEnCurso: true,
      panel: {
        ultimaCorrecta: T(4).toISOString(),
        bytes: 18350000,
        ultimoIntento: T(3).toISOString(),
        resultado: "exito",
        error: null,
      },
      proyectos: [
        {
          id: "p1",
          nombre: "acme/web",
          servidor: "hetzner-1",
          ultimaCorrecta: T(2).toISOString(),
          bytes: 412,
          ultimoIntento: T(3).toISOString(),
          resultado: "error",
          // The file leaves the VPS: no row values from the database errors.
          error: "bd:db: ERROR",
        },
        {
          id: "p2",
          nombre: "beta/crm",
          servidor: "local",
          ultimaCorrecta: null,
          bytes: null,
          ultimoIntento: null,
          resultado: null,
          error: null,
        },
      ],
    });
  });

  it("una copia correcta sin finalizar usa su inicio", async () => {
    historial({
      panel: {
        correcta: {
          iniciadoEn: T(3),
          finalizadoEn: null,
          bytesAnadidos: null,
          elementos: [],
        },
      },
    });
    const estado = await generarEstado(false, AHORA);
    expect(estado.panel.ultimaCorrecta).toBe(T(3).toISOString());
    expect(estado.panel.bytes).toBeNull();
  });
});

describe("actualizarEstado", () => {
  it("con destino local lo escribe de forma atómica y legible para el grupo", async () => {
    await actualizarEstado(false);
    expect(m.writeFile).toHaveBeenCalledWith(
      "/var/vicagr/backups/estado.json.tmp",
      expect.stringContaining('"copiaEnCurso": false'),
      { mode: 0o640 },
    );
    expect(m.rename).toHaveBeenCalledWith(
      "/var/vicagr/backups/estado.json.tmp",
      "/var/vicagr/backups/estado.json",
    );
    expect(m.rename.mock.invocationCallOrder[0]!).toBeGreaterThan(
      m.writeFile.mock.invocationCallOrder[0]!,
    );
  });

  it.each([[{ tipoDestino: "s3" }], [{ tipoDestino: null }], [null]])(
    "sin destino local no escribe nada (%o)",
    async (config) => {
      m.config.mockResolvedValue(config);
      await actualizarEstado(true);
      expect(m.writeFile).not.toHaveBeenCalled();
    },
  );

  it("un fallo se anota y no se propaga", async () => {
    m.writeFile.mockRejectedValue(new Error("EACCES"));
    await expect(actualizarEstado(true)).resolves.toBeUndefined();
    expect(m.warn).toHaveBeenCalled();
  });

  it("escribe en orden: el último estado pedido es el que queda", async () => {
    let soltar!: () => void;
    m.writeFile.mockImplementationOnce(
      () => new Promise<void>((r) => (soltar = r)),
    );
    const primero = actualizarEstado(true);
    const segundo = actualizarEstado(false);
    await vi.waitFor(() => expect(m.writeFile).toHaveBeenCalledTimes(1));
    soltar();
    await Promise.all([primero, segundo]);
    expect(m.writeFile).toHaveBeenCalledTimes(2);
    expect(m.writeFile.mock.calls[1]![1]).toContain('"copiaEnCurso": false');
  });
});
