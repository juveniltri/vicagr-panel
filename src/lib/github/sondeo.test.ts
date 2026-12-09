import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    proyecto: { findMany: vi.fn(), update: vi.fn() },
    deploy: { findFirst: vi.fn() },
    configuracionDeploy: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/docker/deploy", () => ({ shaDeRama: vi.fn() }));
vi.mock("@/lib/backups/restaurando", () => ({ estaRestaurando: vi.fn() }));
vi.mock("@/server/routers/configuracion", () => ({ SONDEO_POR_DEFECTO: 2 }));
vi.mock("@/server/routers/credenciales", () => ({
  descifrarClavePrivada: vi.fn(async () => "CLAVE"),
}));
vi.mock("@/server/routers/proyectos", () => ({ lanzarDeploy: vi.fn() }));

import { estaRestaurando } from "@/lib/backups/restaurando";
import { shaDeRama } from "@/lib/docker/deploy";
import { prisma } from "@/lib/prisma";
import { lanzarDeploy } from "@/server/routers/proyectos";
import {
  iniciarSondeo,
  olvidarSondeo,
  rondaDeSondeo,
  sondearProyectos,
} from "./sondeo";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

const proyecto = (cambios: Record<string, unknown> = {}) => ({
  id: "p1",
  nombre: "web",
  estado: "running",
  repositorioUrl: "git@github.com:org/web.git",
  rama: "main",
  credencialId: null as string | null,
  shaSondeado: SHA_A as string | null,
  cliente: { slug: "acme" },
  ...cambios,
});

const conProyectos = (...ps: ReturnType<typeof proyecto>[]) =>
  vi.mocked(prisma.proyecto.findMany).mockResolvedValue(ps as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(estaRestaurando).mockReturnValue(false);
  vi.mocked(prisma.deploy.findFirst).mockResolvedValue(null);
});

describe("sondearProyectos", () => {
  it("solo mira los Proyectos con auto-deploy y repositorio", async () => {
    conProyectos();
    await sondearProyectos();
    expect(prisma.proyecto.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { autoDeployHabilitado: true, repositorioUrl: { not: null } },
      }),
    );
  });

  it("con un commit nuevo lanza el deploy de ese sha con origen sondeo y lo apunta", async () => {
    const p = proyecto();
    conProyectos(p);
    vi.mocked(shaDeRama).mockResolvedValue(SHA_B);

    await sondearProyectos();

    expect(shaDeRama).toHaveBeenCalledWith({
      clienteSlug: "acme",
      proyectoNombre: "web",
      repoUrl: "git@github.com:org/web.git",
      rama: "main",
      credencial: undefined,
    });
    expect(lanzarDeploy).toHaveBeenCalledWith(p, {
      rama: "main",
      sha: SHA_B,
      origen: "sondeo",
    });
    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { shaSondeado: SHA_B },
    });
  });

  it("usa la clave de deploy del Proyecto", async () => {
    conProyectos(proyecto({ credencialId: "c1" }));
    vi.mocked(shaDeRama).mockResolvedValue(SHA_A);

    await sondearProyectos();

    expect(shaDeRama).toHaveBeenCalledWith(
      expect.objectContaining({ credencial: { clavePrivada: "CLAVE" } }),
    );
  });

  it("sin cambios en la rama no hace nada", async () => {
    conProyectos(proyecto());
    vi.mocked(shaDeRama).mockResolvedValue(SHA_A);

    await sondearProyectos();

    expect(lanzarDeploy).not.toHaveBeenCalled();
    expect(prisma.proyecto.update).not.toHaveBeenCalled();
  });

  it("la primera vez solo apunta dónde está la rama, sin desplegar", async () => {
    conProyectos(proyecto({ shaSondeado: null }));
    vi.mocked(shaDeRama).mockResolvedValue(SHA_B);

    await sondearProyectos();

    expect(lanzarDeploy).not.toHaveBeenCalled();
    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { shaSondeado: SHA_B },
    });
  });

  it("no repite un commit que ya desplegó el webhook o un deploy manual", async () => {
    conProyectos(proyecto());
    vi.mocked(shaDeRama).mockResolvedValue(SHA_B);
    vi.mocked(prisma.deploy.findFirst).mockResolvedValue({
      sha: SHA_B,
    } as never);

    await sondearProyectos();

    expect(lanzarDeploy).not.toHaveBeenCalled();
    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { shaSondeado: SHA_B },
    });
  });

  it.each([
    ["con un deploy en curso", { estado: "deploying" }, false],
    ["mientras se restaura", {}, true],
  ])(
    "%s lo deja para la siguiente ronda sin consultar",
    async (_, cambios, restaurando) => {
      conProyectos(proyecto(cambios));
      vi.mocked(estaRestaurando).mockReturnValue(restaurando);

      await sondearProyectos();

      expect(shaDeRama).not.toHaveBeenCalled();
      expect(prisma.proyecto.update).not.toHaveBeenCalled();
    },
  );

  it("una rama que ya no existe no despliega ni apunta nada", async () => {
    conProyectos(proyecto());
    vi.mocked(shaDeRama).mockResolvedValue(null);

    await sondearProyectos();

    expect(lanzarDeploy).not.toHaveBeenCalled();
    expect(prisma.proyecto.update).not.toHaveBeenCalled();
  });

  it("si un Proyecto falla sigue con los demás y no apunta el commit que no desplegó", async () => {
    conProyectos(proyecto(), proyecto({ id: "p2" }));
    vi.mocked(shaDeRama).mockResolvedValue(SHA_B);
    vi.mocked(lanzarDeploy).mockRejectedValueOnce(new Error("restaurando"));

    await sondearProyectos();

    expect(lanzarDeploy).toHaveBeenCalledTimes(2);
    expect(prisma.proyecto.update).toHaveBeenCalledOnce();
    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p2" },
      data: { shaSondeado: SHA_B },
    });
  });
});

describe("rondaDeSondeo", () => {
  beforeEach(() => {
    olvidarSondeo();
    conProyectos();
  });

  const intervalo = (sondeoMinutos: number | null) =>
    vi
      .mocked(prisma.configuracionDeploy.findUnique)
      .mockResolvedValue(
        sondeoMinutos === null ? null : ({ sondeoMinutos } as never),
      );

  it("sin configuración guardada sondea cada 2 minutos", async () => {
    intervalo(null);

    await rondaDeSondeo(0);
    await rondaDeSondeo(60_000);
    await rondaDeSondeo(120_000);

    expect(prisma.proyecto.findMany).toHaveBeenCalledTimes(2);
  });

  it("sigue el intervalo guardado", async () => {
    intervalo(5);

    await rondaDeSondeo(0);
    await rondaDeSondeo(4 * 60_000);
    await rondaDeSondeo(5 * 60_000);

    expect(prisma.proyecto.findMany).toHaveBeenCalledTimes(2);
  });

  it("con 0 no sondea", async () => {
    intervalo(0);

    await rondaDeSondeo(0);

    expect(prisma.proyecto.findMany).not.toHaveBeenCalled();
  });

  it("no empieza otra ronda mientras la anterior sigue", async () => {
    intervalo(1);
    let terminar!: () => void;
    vi.mocked(prisma.proyecto.findMany).mockReturnValueOnce(
      new Promise((r) => (terminar = () => r([] as never))) as never,
    );

    const primera = rondaDeSondeo(0);
    await rondaDeSondeo(10 * 60_000);
    terminar();
    await primera;

    expect(prisma.proyecto.findMany).toHaveBeenCalledOnce();
  });

  it("un fallo al leer la configuración no detiene las rondas siguientes", async () => {
    vi.mocked(prisma.configuracionDeploy.findUnique).mockRejectedValueOnce(
      new Error("bd caída"),
    );
    await rondaDeSondeo(0);
    intervalo(2);
    await rondaDeSondeo(1_000);

    expect(prisma.proyecto.findMany).toHaveBeenCalledOnce();
  });
});

describe("iniciarSondeo", () => {
  const global = globalThis as { sondeo?: ReturnType<typeof setInterval> };

  afterEach(() => {
    clearInterval(global.sondeo);
    global.sondeo = undefined;
    vi.useRealTimers();
  });

  it("hace una ronda cada minuto, y una segunda llamada no duplica el temporizador", async () => {
    vi.useFakeTimers();
    olvidarSondeo();
    vi.mocked(prisma.configuracionDeploy.findUnique).mockResolvedValue(null);
    conProyectos();

    iniciarSondeo();
    iniciarSondeo();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(prisma.configuracionDeploy.findUnique).toHaveBeenCalledOnce();
  });
});
