import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findConfig: vi.fn(),
  findBackup: vi.fn(),
  iniciarCiclo: vi.fn(),
  hay: vi.fn(),
  updateConfig: vi.fn(),
  notificar: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    configuracionBackup: { findUnique: m.findConfig, update: m.updateConfig },
    backup: { findFirst: m.findBackup },
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { child: () => ({ error: vi.fn(), info: vi.fn() }) },
}));
vi.mock("./ciclo", () => ({ iniciarCicloDiario: m.iniciarCiclo }));
vi.mock("@/lib/notificaciones", () => ({ notificarFalloBackup: m.notificar }));
vi.mock("./operacion", () => ({ hayOperacionEnCurso: m.hay }));

import {
  comprobarCopiaNoEjecutada,
  comprobarProgramacion,
  iniciarProgramador,
} from "./programador";

const listo = {
  habilitado: true,
  hora: 3,
  claveConfirmadaEn: new Date(),
  repositorioInicializadoEn: new Date(),
};
const ahora = new Date("2026-10-14T09:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  m.hay.mockReturnValue(false);
  m.findConfig.mockResolvedValue(listo);
  m.findBackup.mockResolvedValue(null);
  m.iniciarCiclo.mockResolvedValue({ id: "b1" });
});

describe("comprobarProgramacion", () => {
  it("lanza la copia programada cuando toca", async () => {
    expect(await comprobarProgramacion(ahora)).toBe(true);
    expect(m.findBackup).toHaveBeenCalledWith({
      where: { operacion: "copia", origen: "programado", proyectoId: null },
      orderBy: { iniciadoEn: "desc" },
      select: { iniciadoEn: true },
    });
    expect(m.iniciarCiclo).toHaveBeenCalledWith();
  });

  it.each([
    ["deshabilitado", { ...listo, habilitado: false }],
    ["clave sin confirmar", { ...listo, claveConfirmadaEn: null }],
    [
      "repositorio sin inicializar",
      { ...listo, repositorioInicializadoEn: null },
    ],
    ["sin configuración", null],
  ])("no hace nada si está %s", async (_, config) => {
    m.findConfig.mockResolvedValue(config);
    expect(await comprobarProgramacion(ahora)).toBe(false);
    expect(m.iniciarCiclo).not.toHaveBeenCalled();
  });

  it("no hace nada con otra operación en curso", async () => {
    m.hay.mockReturnValue(true);
    expect(await comprobarProgramacion(ahora)).toBe(false);
  });

  it("no repite si hoy ya se intentó", async () => {
    m.findBackup.mockResolvedValue({
      iniciadoEn: new Date("2026-10-14T01:00:05Z"),
    });
    expect(await comprobarProgramacion(ahora)).toBe(false);
  });

  it("un error al lanzar no rompe el programador", async () => {
    m.iniciarCiclo.mockRejectedValue(
      new Error("Backups sin configurar: no hay destino"),
    );
    expect(await comprobarProgramacion(ahora)).toBe(false);
  });
});

describe("comprobarCopiaNoEjecutada", () => {
  // hora 3 in Madrid (CEST) is 01:00Z: the warning is due from 03:00Z.
  const aLas = (iso: string) => new Date(`2026-10-14T${iso}Z`);

  it("a las 2 h de la hora sin copia del día, avisa una vez y lo anota", async () => {
    expect(await comprobarCopiaNoEjecutada(aLas("03:00:00"))).toBe(true);
    expect(m.findBackup).toHaveBeenCalledWith({
      where: {
        operacion: "copia",
        origen: "programado",
        proyectoId: null,
        iniciadoEn: { gte: aLas("01:00:00") },
      },
      select: { id: true },
    });
    expect(m.updateConfig).toHaveBeenCalledWith({
      where: { id: "default" },
      data: { avisoNoEjecutadaEn: aLas("03:00:00") },
    });
    expect(m.notificar).toHaveBeenCalledWith({
      operacion: "copia",
      origen: "programado",
      error: "La copia diaria de las 03:00 no se ha ejecutado",
    });
  });

  it.each([
    [
      "el kit sin confirmar",
      { ...listo, claveConfirmadaEn: null },
      "falta confirmar que has guardado el kit de recuperación",
    ],
    [
      "el destino sin preparar",
      { ...listo, repositorioInicializadoEn: null },
      "el destino no está configurado",
    ],
  ])("con %s dice por qué", async (_, config, motivo) => {
    m.findConfig.mockResolvedValue(config);
    await comprobarCopiaNoEjecutada(aLas("05:00:00"));
    expect(m.notificar).toHaveBeenCalledWith(
      expect.objectContaining({
        error: `La copia diaria de las 03:00 no se ha ejecutado: ${motivo}`,
      }),
    );
  });

  it("con otra operación ocupando el bloqueo lo dice", async () => {
    m.hay.mockReturnValue(true);
    await comprobarCopiaNoEjecutada(aLas("05:00:00"));
    expect(m.notificar).toHaveBeenCalledWith(
      expect.objectContaining({
        error:
          "La copia diaria de las 03:00 no se ha ejecutado: otra copia o restauración sigue en curso",
      }),
    );
  });

  it.each([
    ["antes de las 2 h", aLas("02:59:00"), listo, null],
    ["con la copia del día empezada", aLas("05:00:00"), listo, { id: "b" }],
    [
      "si ya avisó hoy",
      aLas("05:00:00"),
      { ...listo, avisoNoEjecutadaEn: aLas("03:00:00") },
      null,
    ],
    [
      "con la copia diaria desactivada",
      aLas("05:00:00"),
      { ...listo, habilitado: false },
      null,
    ],
    ["sin configuración", aLas("05:00:00"), null, null],
  ])("no avisa %s", async (_, cuando, config, fila) => {
    m.findConfig.mockResolvedValue(config);
    m.findBackup.mockResolvedValue(fila);
    expect(await comprobarCopiaNoEjecutada(cuando)).toBe(false);
    expect(m.notificar).not.toHaveBeenCalled();
    expect(m.updateConfig).not.toHaveBeenCalled();
  });

  it("vuelve a avisar otro día", async () => {
    m.findConfig.mockResolvedValue({
      ...listo,
      avisoNoEjecutadaEn: new Date("2026-10-13T03:00:00Z"),
    });
    expect(await comprobarCopiaNoEjecutada(aLas("05:00:00"))).toBe(true);
  });

  it("un error no rompe el programador", async () => {
    m.findConfig.mockRejectedValue(new Error("BD caída"));
    expect(await comprobarCopiaNoEjecutada(aLas("05:00:00"))).toBe(false);
  });
});

describe("iniciarProgramador", () => {
  it("comprueba al arrancar y después cada minuto, sin arrancarse dos veces", () => {
    vi.useFakeTimers();
    const espia = vi.spyOn(globalThis, "setInterval");
    iniciarProgramador();
    iniciarProgramador();
    // A restart late in the day must not wait a full minute to catch up.
    expect(m.hay).toHaveBeenCalledTimes(1);
    expect(espia).toHaveBeenCalledTimes(1);
    expect(espia).toHaveBeenCalledWith(expect.any(Function), 60_000);
    m.hay.mockReturnValue(true);
    vi.advanceTimersByTime(60_000);
    expect(m.hay).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("tras lanzar la copia comprueba si alguna no se ejecutó", async () => {
    const g = globalThis as { programadorBackups?: NodeJS.Timeout };
    clearInterval(g.programadorBackups);
    g.programadorBackups = undefined;
    m.findConfig.mockResolvedValue({ ...listo, habilitado: false });
    iniciarProgramador();
    // comprobarProgramacion and then the warning: two config reads.
    await vi.waitFor(() => expect(m.findConfig).toHaveBeenCalledTimes(2));
    clearInterval(g.programadorBackups);
  });
});
