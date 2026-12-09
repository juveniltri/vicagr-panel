import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapshotProyecto } from "./restic";

const m = vi.hoisted(() => ({
  findMany: vi.fn(),
  detectar: vi.fn(),
  listar: vi.fn(),
  olvidar: vi.fn(),
  podar: vi.fn(),
  config: vi.fn(),
  tomar: vi.fn(),
  soltar: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  notificar: vi.fn(),
  destinoDe: vi.fn(),
}));
const LOCAL = vi.hoisted(() => ({ servidorId: null, nombre: "local" }));
const REMOTO = vi.hoisted(() => ({ servidorId: "srv-1", nombre: "vps-1" }));
vi.mock("@/lib/docker/destinoRemoto", () => ({ destinoDe: m.destinoDe }));
vi.mock("@/lib/notificaciones", () => ({ notificarFalloBackup: m.notificar }));
vi.mock("@/lib/logger", () => ({
  logger: { child: () => ({ warn: m.warn, error: m.error }) },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { proyecto: { findMany: m.findMany } },
}));
vi.mock("./deteccion", () => ({ detectarProyecto: m.detectar }));
vi.mock("./restic", () => ({
  listarSnapshotsProyectos: m.listar,
  olvidar: m.olvidar,
  podar: m.podar,
}));
vi.mock("./configuracion", () => ({
  cargarConfigResuelta: m.config,
  conRestic: (
    _c: unknown,
    _s: unknown,
    fn: (r: { env: object; args: string[] }) => Promise<void>,
  ) => fn({ env: {}, args: [] }),
}));
vi.mock("./operacion", async (original) => ({
  ...(await original<typeof import("./operacion")>()),
  tomarOperacion: m.tomar,
  soltarOperacion: m.soltar,
}));

import { hashClave } from "./comandos";
import { ErrorProceso } from "./procesos";
import {
  aplicarRetencionProyectos,
  iniciarPurgaProyecto,
  planRetencion,
} from "./retencionProyectos";

const AHORA = new Date("2026-10-28T12:00:00Z");
const dias = (n: number) => new Date(AHORA.getTime() - n * 86_400_000);

function snap(p: Partial<SnapshotProyecto>): SnapshotProyecto {
  return {
    id: "s",
    fecha: dias(1),
    bytes: 1,
    ruta: "x",
    proyectoId: "p1",
    hashElemento: "h1",
    backupId: "c",
    origen: "programado",
    ...p,
  };
}

const RET = { diarias: 7, semanales: 4, mensuales: 6 };

describe("planRetencion", () => {
  it("emite la retención programada por elemento", () => {
    const plan = planRetencion(
      [
        snap({ id: "a" }),
        snap({ id: "b", origen: "manual" }),
        snap({ id: "c", hashElemento: "h2" }),
      ],
      {
        proyectosExistentes: new Set(["p1"]),
        detectados: new Map([["p1", new Set(["h1", "h2"])]]),
        ahora: AHORA,
      },
    );
    expect(plan.purgas).toEqual([]);
    expect(plan.olvidos).toContainEqual({
      etiquetas: ["p:p1", "e:h1", "o:programado"],
      politica: "programadas",
    });
    expect(plan.olvidos).toContainEqual({
      etiquetas: ["p:p1", "e:h2", "o:programado"],
      politica: "programadas",
    });
    expect(plan.olvidos).toHaveLength(2);
  });

  // restic's --keep-within counts from the newest snapshot of the group: a lone
  // manual copy would never expire.
  it("caduca las manuales y previas a los 30 días contados desde hoy", () => {
    const plan = planRetencion(
      [
        snap({ id: "prog", fecha: dias(90) }),
        snap({ id: "man-vieja", fecha: dias(31), origen: "manual" }),
        snap({ id: "man-nueva", fecha: dias(29), origen: "manual" }),
        snap({ id: "previa", fecha: dias(60), origen: "antes_de_restaurar" }),
      ],
      {
        proyectosExistentes: new Set(["p1"]),
        detectados: new Map([["p1", new Set(["h1"])]]),
        ahora: AHORA,
      },
    );
    expect(plan.purgas.sort()).toEqual(["man-vieja", "previa"]);
  });

  it("caduca las manuales viejas aunque la detección haya fallado", () => {
    const plan = planRetencion(
      [snap({ id: "a", fecha: dias(40), origen: "manual" })],
      {
        proyectosExistentes: new Set(["p1"]),
        detectados: new Map([["p1", null]]),
        ahora: AHORA,
      },
    );
    expect(plan.purgas).toEqual(["a"]);
  });

  it("purga un Proyecto inexistente cuyo último snapshot tiene más de 30 días", () => {
    const ctx = {
      proyectosExistentes: new Set<string>(),
      detectados: new Map(),
      ahora: AHORA,
    };
    const viejo = planRetencion(
      [
        snap({ id: "a", fecha: dias(40) }),
        snap({ id: "b", fecha: dias(31), hashElemento: "h2" }),
      ],
      ctx,
    );
    expect(viejo.purgas.sort()).toEqual(["a", "b"]);
    expect(viejo.olvidos).toEqual([]);
    const reciente = planRetencion(
      [snap({ id: "a", fecha: dias(40) }), snap({ id: "b", fecha: dias(29) })],
      ctx,
    );
    expect(reciente.purgas).toEqual([]);
  });

  it("purga el elemento no detectado con más de 30 días y detección válida", () => {
    const plan = planRetencion(
      [
        snap({ id: "a", fecha: dias(35) }),
        snap({ id: "b", fecha: dias(5), hashElemento: "h2" }),
        snap({ id: "c", fecha: dias(35), hashElemento: "h3" }),
        snap({ id: "d", fecha: dias(2), hashElemento: "h3" }),
      ],
      {
        proyectosExistentes: new Set(["p1"]),
        detectados: new Map([["p1", new Set<string>()]]),
        ahora: AHORA,
      },
    );
    expect(plan.purgas).toEqual(["a"]);
  });

  it("no purga nada si la detección no es válida o falta", () => {
    const snaps = [snap({ id: "a", fecha: dias(90) })];
    for (const detectados of [
      new Map([["p1", null]]),
      new Map<string, Set<string> | null>(),
    ]) {
      const plan = planRetencion(snaps, {
        proyectosExistentes: new Set(["p1"]),
        detectados,
        ahora: AHORA,
      });
      expect(plan.purgas).toEqual([]);
      expect(plan.olvidos).toHaveLength(1);
    }
  });
});

const r = { env: {}, args: [] };

beforeEach(() => {
  vi.clearAllMocks();
  m.olvidar.mockResolvedValue(undefined);
  m.podar.mockResolvedValue(undefined);
  m.destinoDe.mockImplementation(async (p: { servidorId?: string | null }) =>
    p.servidorId ? REMOTO : LOCAL,
  );
});

describe("aplicarRetencionProyectos", () => {
  it("planifica con lo detectado y ejecuta sin podar", async () => {
    m.listar.mockResolvedValue([
      snap({ id: "a", hashElemento: hashClave("datos:x") }),
      snap({ id: "z", proyectoId: "gone", fecha: dias(60) }),
      snap({ id: "y", proyectoId: "p2", fecha: dias(60) }),
    ]);
    m.findMany.mockResolvedValue([
      { id: "p1", nombre: "web", cliente: { slug: "uno" } },
      { id: "p2", nombre: "api", cliente: { slug: "uno" } },
    ]);
    m.detectar.mockImplementation(async (_c: string, n: string) =>
      n === "web"
        ? { valida: true, elementos: [{ clave: "datos:x" }], noCopiados: [] }
        : { valida: false, elementos: [], noCopiados: [] },
    );
    await aplicarRetencionProyectos(r, RET);
    expect(m.detectar).toHaveBeenCalledWith("uno", "web", LOCAL);
    expect(m.olvidar).toHaveBeenCalledWith(r, {
      etiquetas: ["p:p1", `e:${hashClave("datos:x")}`, "o:programado"],
      politica: "programadas",
      retencion: RET,
    });
    expect(m.olvidar).toHaveBeenCalledWith(r, {
      etiquetas: [],
      politica: "todo",
      ids: ["z"],
    });
    expect(m.podar).not.toHaveBeenCalled();
  });

  it("detecta en su servidor un Proyecto remoto y purga sus elementos desaparecidos", async () => {
    m.listar.mockResolvedValue([
      snap({ id: "y", proyectoId: "p2", fecha: dias(60) }),
    ]);
    m.findMany.mockResolvedValue([
      {
        id: "p2",
        nombre: "api",
        servidorId: "srv-1",
        cliente: { slug: "uno" },
      },
    ]);
    m.detectar.mockResolvedValue({
      valida: true,
      elementos: [],
      noCopiados: [],
    });

    await aplicarRetencionProyectos(r, RET);

    expect(m.detectar).toHaveBeenCalledWith("uno", "api", REMOTO);
    expect(m.olvidar).toHaveBeenCalledWith(
      r,
      expect.objectContaining({ ids: ["y"] }),
    );
  });

  it("con el servidor sin conexión no purga nada de sus Proyectos", async () => {
    m.listar.mockResolvedValue([
      snap({ id: "y", proyectoId: "p2", fecha: dias(60) }),
    ]);
    m.findMany.mockResolvedValue([
      {
        id: "p2",
        nombre: "api",
        servidorId: "srv-1",
        cliente: { slug: "uno" },
      },
    ]);
    m.destinoDe.mockRejectedValue(new Error("ssh: timeout"));

    await aplicarRetencionProyectos(r, RET);

    expect(m.detectar).not.toHaveBeenCalled();
    expect(m.olvidar).not.toHaveBeenCalledWith(
      r,
      expect.objectContaining({ ids: ["y"] }),
    );
  });

  it("las manuales caducadas se olvidan por id", async () => {
    m.listar.mockResolvedValue([
      snap({
        id: "a",
        hashElemento: hashClave("datos:x"),
        origen: "manual",
        fecha: new Date(Date.now() - 40 * 86_400_000),
      }),
    ]);
    m.findMany.mockResolvedValue([
      { id: "p1", nombre: "web", cliente: { slug: "uno" } },
    ]);
    m.detectar.mockResolvedValue({
      valida: true,
      elementos: [{ clave: "datos:x" }],
      noCopiados: [],
    });
    await aplicarRetencionProyectos(r, RET);
    expect(m.olvidar).toHaveBeenCalledWith(r, {
      etiquetas: [],
      politica: "todo",
      ids: ["a"],
    });
  });

  it("un forget que falla no impide los demás, y al final se informa", async () => {
    m.listar.mockResolvedValue([
      snap({ id: "a", proyectoId: "p1" }),
      snap({ id: "b", proyectoId: "p2" }),
      snap({ id: "z", proyectoId: "gone", fecha: dias(60) }),
    ]);
    m.findMany.mockResolvedValue([
      { id: "p1", nombre: "web", cliente: { slug: "uno" } },
      { id: "p2", nombre: "api", cliente: { slug: "uno" } },
    ]);
    m.detectar.mockResolvedValue({
      valida: false,
      elementos: [],
      noCopiados: [],
    });
    m.olvidar
      .mockRejectedValueOnce(
        new ErrorProceso("restic terminó con código 1:\nlock", 1, ""),
      )
      .mockRejectedValueOnce("raro");

    await expect(aplicarRetencionProyectos(r, RET)).rejects.toThrow(
      /incompleta \(2 de 3\):\nrestic.*\nlock\nraro/s,
    );

    expect(m.olvidar).toHaveBeenCalledTimes(3);
    expect(m.olvidar).toHaveBeenLastCalledWith(r, {
      etiquetas: [],
      politica: "todo",
      ids: ["z"],
    });
  });

  // A dead or hung destination would make each of the remaining calls wait too.
  it("una cancelación o un tiempo agotado paran la retención al momento", async () => {
    m.listar.mockResolvedValue([
      snap({ id: "a", proyectoId: "p1" }),
      snap({ id: "b", proyectoId: "p2" }),
    ]);
    m.findMany.mockResolvedValue([
      { id: "p1", nombre: "web", cliente: { slug: "uno" } },
      { id: "p2", nombre: "api", cliente: { slug: "uno" } },
    ]);
    m.detectar.mockResolvedValue({
      valida: false,
      elementos: [],
      noCopiados: [],
    });
    const cancelado = new ErrorProceso("restic cancelado", null, "");
    cancelado.name = "AbortError";
    m.olvidar.mockRejectedValueOnce(cancelado);

    await expect(aplicarRetencionProyectos(r, RET)).rejects.toBe(cancelado);
    expect(m.olvidar).toHaveBeenCalledOnce();
  });

  it("no purga elementos si la detección trae noCopiados", async () => {
    m.listar.mockResolvedValue([snap({ id: "a", fecha: dias(90) })]);
    m.findMany.mockResolvedValue([
      { id: "p1", nombre: "web", cliente: { slug: "uno" } },
    ]);
    m.detectar.mockResolvedValue({
      valida: true,
      elementos: [],
      noCopiados: [{ origen: "/data", motivo: "enlace simbólico" }],
    });
    await aplicarRetencionProyectos(r, RET);
    expect(m.olvidar).not.toHaveBeenCalledWith(
      r,
      expect.objectContaining({ politica: "todo" }),
    );
    expect(m.olvidar).toHaveBeenCalledWith(
      r,
      expect.objectContaining({ politica: "programadas" }),
    );
  });

  it("frena la purga de Proyectos eliminados si la BD no tiene Proyectos", async () => {
    m.listar.mockResolvedValue([
      snap({ id: "a", fecha: dias(90), proyectoId: "gone" }),
    ]);
    m.findMany.mockResolvedValue([]);
    await aplicarRetencionProyectos(r, RET);
    expect(m.warn).toHaveBeenCalledTimes(1);
    expect(m.olvidar).not.toHaveBeenCalledWith(
      r,
      expect.objectContaining({ politica: "todo" }),
    );
    expect(m.olvidar).toHaveBeenCalledWith(
      r,
      expect.objectContaining({ politica: "programadas" }),
    );
  });

  it("no llama a olvidar 'todo' si no hay purgas", async () => {
    m.listar.mockResolvedValue([]);
    m.findMany.mockResolvedValue([]);
    await aplicarRetencionProyectos(r, RET);
    expect(m.olvidar).not.toHaveBeenCalled();
  });
});

describe("iniciarPurgaProyecto", () => {
  it("toma el bloqueo de forma síncrona y lanza si está ocupado", async () => {
    m.tomar.mockImplementation(() => {
      throw new Error("ocupado");
    });
    await expect(iniciarPurgaProyecto("p1", "uno/web")).rejects.toThrow(
      "ocupado",
    );
    expect(m.listar).not.toHaveBeenCalled();
  });

  it("olvida los snapshots del Proyecto, poda y suelta el bloqueo", async () => {
    const controlador = new AbortController();
    m.tomar.mockReturnValue(controlador);
    m.listar.mockResolvedValue([snap({ id: "a" }), snap({ id: "b" })]);
    m.config.mockResolvedValue({});
    await iniciarPurgaProyecto("p1", "uno/web");
    await vi.waitFor(() => expect(m.soltar).toHaveBeenCalled());
    expect(m.olvidar).toHaveBeenCalledWith(expect.anything(), {
      etiquetas: [],
      politica: "todo",
      ids: ["a", "b"],
    });
    expect(m.podar).toHaveBeenCalled();
  });

  it("registra el fallo, avisa y suelta el bloqueo", async () => {
    m.tomar.mockReturnValue(new AbortController());
    m.config.mockRejectedValue(new Error("sin destino"));
    await iniciarPurgaProyecto("p1", "uno/web");
    await vi.waitFor(() => expect(m.soltar).toHaveBeenCalled());
    expect(m.error).toHaveBeenCalled();
    expect(m.podar).not.toHaveBeenCalled();
    expect(m.notificar).toHaveBeenCalledWith({
      operacion: "borrado",
      origen: "manual",
      error: "sin destino\nSe borrarán solas a los 30 días.",
      proyecto: "uno/web",
    });
  });
});
