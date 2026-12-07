// src/server/routers/proyectos.test.ts
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/env", () => ({
  env: {
    REPOS_DIR: "/var/vicagr/repos",
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://test",
    NEXTAUTH_SECRET: "test-secret",
    ENCRYPTION_KEY: "0".repeat(64),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    cliente: { findMany: vi.fn(), findUnique: vi.fn() },
    proyecto: {
      findUnique: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(),
    },
    variableEntorno: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    volumen: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    deploy: { findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn() },
    credencial: { findUnique: vi.fn() },
    rutaProyecto: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn(),
    },
    configuracionDeploy: { findUnique: vi.fn().mockResolvedValue(null) },
    servidor: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@/lib/docker/proyectos", () => ({
  iniciarProyecto: vi.fn(),
  detenerProyecto: vi.fn(),
  restartProyecto: vi.fn(),
  listarServicios: vi.fn(),
  eliminarContenedoresProyecto: vi.fn().mockResolvedValue(undefined),
  estadoContenedores: vi.fn().mockResolvedValue("running"),
  DockerError: class DockerError extends Error {
    constructor(
      public code: string,
      message: string,
    ) {
      super(message);
      this.name = "DockerError";
    }
  },
}));

vi.mock("@/lib/traefik/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/traefik/config")>()),
  sincronizarTraefikCliente: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/docker/deploys", () => ({
  ejecutarDeploy: vi.fn().mockResolvedValue({ resultado: "exito", output: "" }),
  cancelarDeploy: vi.fn().mockReturnValue(true),
  limpiarDeploysHuerfanos: vi.fn().mockResolvedValue(1),
}));

vi.mock("@/lib/docker/deploy", () => ({
  prepararRepo: vi.fn().mockResolvedValue(undefined),
  comandoSshGit: (clave: string) => `ssh -i ${clave}`,
  borrarFicherosProyecto: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn(),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/docker/networks", () => ({
  asegurarRedCliente: vi.fn().mockResolvedValue(undefined),
  eliminarRedCliente: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/crypto", () => ({
  cifrar: vi.fn().mockReturnValue({
    valorCifrado: "cifrado-base64",
    iv: "iv-hex",
    authTag: "tag-hex",
  }),
  descifrar: vi.fn().mockReturnValue("valor-descifrado"),
}));

vi.mock("@/lib/docker/traefik", () => ({
  conectarTraefikARed: vi.fn().mockResolvedValue(undefined),
  desconectarTraefikDeRed: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/ssl/acme", () => {
  const leerCertificados = vi.fn().mockResolvedValue({});
  return {
    leerCertificados,
    certificadosDelServidor: vi.fn(() => leerCertificados()),
  };
});

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

vi.mock("@/lib/logger", () => ({
  logger: {
    child: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }),
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/lib/backups/operacion", () => ({
  hayOperacionEnCurso: vi.fn().mockReturnValue(false),
  OperacionEnCurso: class OperacionEnCurso extends Error {},
}));

vi.mock("@/lib/backups/retencionProyectos", () => ({
  iniciarPurgaProyecto: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/backups/restaurando", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/backups/restaurando")>()),
  estaRestaurando: vi.fn().mockReturnValue(false),
}));

vi.mock("@/lib/notificaciones", () => ({
  enviarNotificacion: vi.fn().mockResolvedValue(undefined),
}));

// The Docker of the Proyecto's machine: the Panel's own, or a Servidor's.
const { DESTINO_LOCAL, DESTINO_REMOTO } = vi.hoisted(() => ({
  DESTINO_LOCAL: {
    servidorId: null,
    nombre: "local",
    reposDir: "/var/vicagr/repos",
  },
  DESTINO_REMOTO: {
    servidorId: "srv-1",
    nombre: "hetzner-1",
    reposDir: "/remoto/repos",
  },
}));
vi.mock("@/lib/docker/destinoRemoto", () => ({
  destinoDe: vi.fn(async (p: { servidorId: string | null }) =>
    p.servidorId ? DESTINO_REMOTO : DESTINO_LOCAL,
  ),
}));

import { prisma } from "@/lib/prisma";
import { estaRestaurando } from "@/lib/backups/restaurando";
import { destinoDe } from "@/lib/docker/destinoRemoto";
import { auth } from "@/lib/auth";
import {
  iniciarProyecto,
  detenerProyecto,
  restartProyecto,
  listarServicios,
  estadoContenedores,
  DockerError,
} from "@/lib/docker/proyectos";
import { sincronizarTraefikCliente } from "@/lib/traefik/config";
import {
  cancelarDeploy,
  ejecutarDeploy,
  limpiarDeploysHuerfanos,
} from "@/lib/docker/deploys";
import { borrarFicherosProyecto, prepararRepo } from "@/lib/docker/deploy";
import { eliminarContenedoresProyecto } from "@/lib/docker/proyectos";
import { desconectarTraefikDeRed } from "@/lib/docker/traefik";
import { readFile } from "node:fs/promises";
import { asegurarRedCliente, eliminarRedCliente } from "@/lib/docker/networks";
import { cifrar, descifrar } from "@/lib/crypto";
import { certificadosDelServidor, leerCertificados } from "@/lib/ssl/acme";
import { enviarNotificacion } from "@/lib/notificaciones";
import { hayOperacionEnCurso, OperacionEnCurso } from "@/lib/backups/operacion";
import { iniciarPurgaProyecto } from "@/lib/backups/retencionProyectos";
import { captureException } from "@sentry/nextjs";
import {
  clearDeployEmitter,
  getOrCreateDeployEmitter,
} from "@/lib/deploy-stream";
import { createCallerFactory, createContext } from "@/server/trpc";
import { appRouter } from "@/server/routers/_app";
import { REINTENTOS_ESTADO } from "@/server/routers/proyectos";

const createCaller = createCallerFactory(appRouter);

const mockSession = {
  user: { id: "u1", email: "admin@vicagr.local", name: "Admin" },
  expires: "2099-01-01",
};

const mockDbData = [
  {
    id: "c1",
    slug: "cliente-uno",
    nombre: "Cliente Uno",
    creadoEn: new Date(),
    proyectos: [
      {
        id: "p1",
        nombre: "web-app",
        clienteId: "c1",
        estado: "running" as const,
        rutas: [{ dominio: "app.cliente-uno.com" }],
        repositorioUrl: "https://github.com/org/web-app",
        rama: "main",
        autoDeployHabilitado: false,
        ultimoDeployEn: new Date(Date.now() - 2 * 60 * 60 * 1000),
        ultimoDeployRama: "main",
        tipo: "compose" as const,
        puerto: null,
        creadoEn: new Date(),
        actualizadoEn: new Date(),
      },
    ],
  },
];

describe("proyectos.listar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns clientes with proyectos when authenticated", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.cliente.findMany).mockResolvedValue(mockDbData as never);

    const ctx = await createContext();
    const caller = createCaller(ctx);
    const result = await caller.proyectos.listar();

    expect(result).toHaveLength(1);
    expect(result[0].slug).toBe("cliente-uno");
    expect(result[0].proyectos[0].estado).toBe("running");
    expect(result[0].proyectos[0].dominio).toBe("app.cliente-uno.com");
  });

  it("listar does not include servicios in returned projects", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.cliente.findMany).mockResolvedValue(mockDbData as never);

    const ctx = await createContext();
    const caller = createCaller(ctx);
    const result = await caller.proyectos.listar();

    expect(result[0].proyectos[0]).not.toHaveProperty("servicios");
  });

  it("maps ultimoDeployEn + rama to ultimoDeploy object", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.cliente.findMany).mockResolvedValue(mockDbData as never);

    const ctx = await createContext();
    const caller = createCaller(ctx);
    const result = await caller.proyectos.listar();

    expect(result[0].proyectos[0].ultimoDeploy).not.toBeNull();
    expect(result[0].proyectos[0].ultimoDeploy?.rama).toBe("main");
    expect(result[0].proyectos[0].ultimoDeploy?.hace).toMatch(/hace \d+[mhd]/);
  });

  it("returns null ultimoDeploy when ultimoDeployEn is null", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.cliente.findMany).mockResolvedValue([
      {
        ...mockDbData[0],
        proyectos: [
          {
            ...mockDbData[0].proyectos[0],
            ultimoDeployEn: null,
            ultimoDeployRama: null,
          },
        ],
      },
    ] as never);

    const ctx = await createContext();
    const caller = createCaller(ctx);
    const result = await caller.proyectos.listar();

    expect(result[0].proyectos[0].ultimoDeploy).toBeNull();
  });

  it("calls prisma without servicios include", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.cliente.findMany).mockResolvedValue(mockDbData as never);

    const ctx = await createContext();
    const caller = createCaller(ctx);
    await caller.proyectos.listar();

    const callArg = vi.mocked(prisma.cliente.findMany).mock
      .calls[0][0] as Record<string, unknown>;
    const proyectosInclude = (
      callArg?.include as { proyectos?: { include?: object } }
    )?.proyectos;
    expect(Object.keys(proyectosInclude?.include ?? {})).toEqual([
      "rutas",
      "servidor",
      "deploys",
    ]);
  });

  it("lee los certificados una sola vez y devuelve estado y caducidad por proyecto", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.cliente.findMany).mockResolvedValue([
      {
        ...mockDbData[0],
        proyectos: [
          mockDbData[0].proyectos[0],
          {
            ...mockDbData[0].proyectos[0],
            id: "p2",
            rutas: [{ dominio: "sin-cert.com" }],
          },
          { ...mockDbData[0].proyectos[0], id: "p3", rutas: [] },
        ],
      },
    ] as never);
    vi.mocked(leerCertificados).mockResolvedValue({
      "app.cliente-uno.com": { caducaEn: "2026-11-11T23:12:51.000Z" },
    });

    const ctx = await createContext();
    const [cliente] = await createCaller(ctx).proyectos.listar();

    expect(cliente.proyectos.map((p) => p.ssl)).toEqual([
      { activo: true, caducaEn: "2026-11-11T23:12:51.000Z" },
      { activo: false, caducaEn: null },
      null,
    ]);
    expect(cliente.proyectos[0].sslActivo).toBe(true);
    expect(leerCertificados).toHaveBeenCalledOnce();
  });

  it("incluye commit, resultado y origen del último deploy", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.cliente.findMany).mockResolvedValue([
      {
        ...mockDbData[0],
        proyectos: [
          {
            ...mockDbData[0].proyectos[0],
            deploys: [
              {
                sha: "e881352abcdef",
                resultado: "error",
                origen: "webhook",
                iniciadoEn: new Date(),
              },
            ],
          },
        ],
      },
    ] as never);

    const ctx = await createContext();
    const [cliente] = await createCaller(ctx).proyectos.listar();

    expect(cliente.proyectos[0].ultimoDeploy).toMatchObject({
      rama: "main",
      sha: "e881352abcdef",
      resultado: "error",
      origen: "webhook",
    });
  });

  it("throws UNAUTHORIZED when not authenticated", async () => {
    vi.mocked(auth).mockResolvedValue(null);

    const ctx = await createContext();
    const caller = createCaller(ctx);

    await expect(caller.proyectos.listar()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
});

const mockProyecto = {
  id: "p1",
  nombre: "web-app",
  clienteId: "c1",
  estado: "stopped" as const,
  rutas: [{ dominio: "app.cliente-uno.com" }],
  repositorioUrl: "https://github.com/org/web-app",
  rama: "main",
  autoDeployHabilitado: false,
  ultimoDeployEn: null,
  ultimoDeployRama: null,
  tipo: "compose" as const,
  puerto: null,
  credencialId: null,
  creadoEn: new Date(),
  actualizadoEn: new Date(),
  cliente: {
    id: "c1",
    slug: "cliente-uno",
    nombre: "Cliente Uno",
    creadoEn: new Date(),
  },
};

describe("proyectos.iniciar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("calls iniciarProyecto without servicios and updates estado to running", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      estado: "running",
    } as never);
    vi.mocked(iniciarProyecto).mockResolvedValue(undefined);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.iniciar({ id: "p1" });

    expect(iniciarProyecto).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      undefined,
      DESTINO_LOCAL,
    );
    expect(iniciarProyecto).toHaveBeenCalledTimes(1);
    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { estado: "running" },
    });
    expect(result.estado).toBe("running");
  });

  it("throws NOT_FOUND when project does not exist", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.iniciar({ id: "p1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("throws INTERNAL_SERVER_ERROR when Docker returns DockerError", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    vi.mocked(iniciarProyecto).mockRejectedValue(
      new DockerError("NOT_FOUND", "Container not found"),
    );

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.iniciar({ id: "p1" }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });

  it("rethrows non-DockerError from iniciarProyecto", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    const unexpected = new Error("Unexpected failure");
    vi.mocked(iniciarProyecto).mockRejectedValue(unexpected);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.iniciar({ id: "p1" }),
    ).rejects.toThrow("Unexpected failure");
  });

  it("throws UNAUTHORIZED when not authenticated", async () => {
    vi.mocked(auth).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.iniciar({ id: "p1" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("proyectos.detener", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("calls detenerProyecto without servicios and updates estado to stopped", async () => {
    const runningProyecto = { ...mockProyecto, estado: "running" as const };
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      runningProyecto as never,
    );
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...runningProyecto,
      estado: "stopped",
    } as never);
    vi.mocked(detenerProyecto).mockResolvedValue(undefined);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.detener({ id: "p1" });

    expect(detenerProyecto).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      undefined,
      DESTINO_LOCAL,
    );
    expect(detenerProyecto).toHaveBeenCalledTimes(1);
    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { estado: "stopped" },
    });
    expect(result.estado).toBe("stopped");
  });

  it("throws NOT_FOUND when project does not exist", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.detener({ id: "p1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("throws INTERNAL_SERVER_ERROR when Docker returns DockerError", async () => {
    const runningProyecto = { ...mockProyecto, estado: "running" as const };
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      runningProyecto as never,
    );
    vi.mocked(detenerProyecto).mockRejectedValue(
      new DockerError("NOT_FOUND", "Container not found"),
    );

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.detener({ id: "p1" }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });

  it("rethrows non-DockerError from detenerProyecto", async () => {
    const runningProyecto = { ...mockProyecto, estado: "running" as const };
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      runningProyecto as never,
    );
    const unexpected = new Error("Unexpected failure");
    vi.mocked(detenerProyecto).mockRejectedValue(unexpected);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.detener({ id: "p1" }),
    ).rejects.toThrow("Unexpected failure");
  });

  it("throws UNAUTHORIZED when not authenticated", async () => {
    vi.mocked(auth).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.detener({ id: "p1" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("proyectos.restart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("calls restartProyecto without servicios and updates estado to running", async () => {
    const runningProyecto = { ...mockProyecto, estado: "running" as const };
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      runningProyecto as never,
    );
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...runningProyecto,
      estado: "running",
    } as never);
    vi.mocked(restartProyecto).mockResolvedValue(undefined);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.restart({ id: "p1" });

    expect(restartProyecto).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      undefined,
      DESTINO_LOCAL,
    );
    expect(restartProyecto).toHaveBeenCalledTimes(1);
    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { estado: "running" },
    });
    expect(result.estado).toBe("running");
  });

  it("throws NOT_FOUND when project does not exist", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.restart({ id: "p1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("throws INTERNAL_SERVER_ERROR when Docker returns DockerError", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    vi.mocked(restartProyecto).mockRejectedValue(
      new DockerError("NOT_FOUND", "Container not found"),
    );

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.restart({ id: "p1" }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });

  it("rethrows non-DockerError from restartProyecto", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    vi.mocked(restartProyecto).mockRejectedValue(
      new Error("Unexpected failure"),
    );

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.restart({ id: "p1" }),
    ).rejects.toThrow("Unexpected failure");
  });

  it("throws UNAUTHORIZED when not authenticated", async () => {
    vi.mocked(auth).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.restart({ id: "p1" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("proyectos — acciones sobre un servicio", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    vi.mocked(prisma.proyecto.update).mockImplementation(
      (args) => Promise.resolve(args.data) as never,
    );
    vi.mocked(iniciarProyecto).mockResolvedValue(undefined);
    vi.mocked(detenerProyecto).mockResolvedValue(undefined);
    vi.mocked(restartProyecto).mockResolvedValue(undefined);
  });

  it("iniciar arranca solo el servicio indicado y deja el proyecto running", async () => {
    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.iniciar({
      id: "p1",
      servicio: "worker",
    });

    expect(iniciarProyecto).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      "worker",
      DESTINO_LOCAL,
    );
    expect(result.estado).toBe("running");
  });

  it("restart reinicia solo el servicio indicado", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.restart({ id: "p1", servicio: "db" });

    expect(restartProyecto).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      "db",
      DESTINO_LOCAL,
    );
  });

  it("detener un servicio deja el proyecto running si siguen otros en marcha", async () => {
    vi.mocked(estadoContenedores).mockResolvedValueOnce("running");

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.detener({
      id: "p1",
      servicio: "worker",
    });

    expect(detenerProyecto).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      "worker",
      DESTINO_LOCAL,
    );
    expect(estadoContenedores).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      DESTINO_LOCAL,
    );
    expect(result.estado).toBe("running");
  });

  it("detener el último servicio en marcha deja el proyecto stopped", async () => {
    vi.mocked(estadoContenedores).mockResolvedValueOnce("stopped");

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.detener({
      id: "p1",
      servicio: "web",
    });

    expect(result.estado).toBe("stopped");
  });

  it.each(["", "-web", "web app", "web;rm", "a".repeat(129)])(
    "rechaza el nombre de servicio %j",
    async (servicio) => {
      const ctx = await createContext();
      await expect(
        createCaller(ctx).proyectos.restart({ id: "p1", servicio }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(restartProyecto).not.toHaveBeenCalled();
    },
  );
});

describe("proyectos.servicios", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("devuelve los servicios del proyecto con su estado en Docker", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    const servicios = [
      { servicio: "db", estado: "running" as const, detalle: "Up 1 hour" },
    ];
    vi.mocked(listarServicios).mockResolvedValue(servicios);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.servicios({ id: "p1" });

    expect(listarServicios).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      DESTINO_LOCAL,
    );
    expect(result).toEqual(servicios);
  });

  it("lanza NOT_FOUND si el proyecto no existe", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.servicios({ id: "p1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

const mockClienteRow = {
  id: "c1",
  slug: "cliente-uno",
  nombre: "Cliente Uno",
  creadoEn: new Date(),
};

describe("proyectos.crear", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("creates proyecto without servicios and returns it", async () => {
    vi.mocked(prisma.cliente.findUnique).mockResolvedValue(
      mockClienteRow as never,
    );
    const created = {
      ...mockProyecto,
      nombre: "nuevo-proyecto",
      cliente: mockClienteRow,
    };
    vi.mocked(prisma.proyecto.create).mockResolvedValue(created as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.crear({
      clienteId: "c1",
      nombre: "nuevo-proyecto",
      dominio: "nuevo.example.com",
    });

    expect(result.nombre).toBe("nuevo-proyecto");
    expect(prisma.proyecto.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          nombre: "nuevo-proyecto",
          clienteId: "c1",
        }),
      }),
    );
    const createData = vi.mocked(prisma.proyecto.create).mock.calls[0][0]
      .data as Record<string, unknown>;
    expect(createData).not.toHaveProperty("servicios");
  });

  it("throws NOT_FOUND when cliente does not exist", async () => {
    vi.mocked(prisma.cliente.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.crear({
        clienteId: "nope",
        nombre: "x",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("throws BAD_REQUEST when nombre contains path traversal characters", async () => {
    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.crear({
        clienteId: "c1",
        nombre: "../../etc",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("throws BAD_REQUEST when nombre contains uppercase letters", async () => {
    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.crear({
        clienteId: "c1",
        nombre: "MyProject",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("llama asegurarRedCliente con el slug del cliente tras crear", async () => {
    vi.mocked(prisma.cliente.findUnique).mockResolvedValue(
      mockClienteRow as never,
    );
    vi.mocked(prisma.proyecto.create).mockResolvedValue({
      ...mockProyecto,
      cliente: mockClienteRow,
    } as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.crear({
      clienteId: "c1",
      nombre: "web-app",
    });

    expect(asegurarRedCliente).toHaveBeenCalledWith(
      "cliente-uno",
      DESTINO_LOCAL,
    );
  });
});

describe("proyectos.editar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("updates proyecto and returns it", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      nombre: "web-app-v2",
      cliente: mockClienteRow,
    } as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.editar({
      id: "p1",
      nombre: "web-app-v2",
    });

    expect(result.nombre).toBe("web-app-v2");
    expect(prisma.proyecto.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "p1" } }),
    );
    const updateData = vi.mocked(prisma.proyecto.update).mock.calls[0][0]
      .data as Record<string, unknown>;
    expect(updateData).not.toHaveProperty("servicios");
  });

  it.each([
    ["la misma rama y repositorio", {}, false],
    ["otra rama", { rama: "develop" }, true],
    [
      "otro repositorio",
      { repositorioUrl: "https://github.com/org/otro" },
      true,
    ],
  ])(
    "con %s el sondeo vuelve a empezar solo si cambian",
    async (_, cambios, reinicia) => {
      vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
        mockProyecto as never,
      );
      vi.mocked(prisma.proyecto.update).mockResolvedValue({
        ...mockProyecto,
        cliente: mockClienteRow,
      } as never);

      const ctx = await createContext();
      await createCaller(ctx).proyectos.editar({
        id: "p1",
        nombre: mockProyecto.nombre,
        repositorioUrl: mockProyecto.repositorioUrl,
        rama: mockProyecto.rama,
        ...cambios,
      });

      const data = vi.mocked(prisma.proyecto.update).mock.calls[0][0]
        .data as Record<string, unknown>;
      if (reinicia) expect(data.shaSondeado).toBeNull();
      else expect(data).not.toHaveProperty("shaSondeado");
    },
  );

  it("throws NOT_FOUND when proyecto does not exist", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.editar({
        id: "nope",
        nombre: "x",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("throws CONFLICT only when nombre changes AND proyecto is running", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      nombre: "web-app",
      estado: "running",
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.editar({
        id: "p1",
        nombre: "new-name",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("allows editar without name change even when running", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      nombre: "web-app",
      estado: "running",
    } as never);
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      nombre: "web-app",
      repositorioUrl: "https://github.com/org/otro",
      cliente: mockClienteRow,
    } as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.editar({
      id: "p1",
      nombre: "web-app",
      repositorioUrl: "https://github.com/org/otro",
    });

    expect(result.repositorioUrl).toBe("https://github.com/org/otro");
  });

  it("throws CONFLICT when nombre changes AND proyecto is deploying", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      nombre: "web-app",
      estado: "deploying",
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.editar({
        id: "p1",
        nombre: "different-name",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("throws BAD_REQUEST when nombre contains path traversal characters", async () => {
    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.editar({
        id: "p1",
        nombre: "../../etc",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("proyectos.eliminar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.delete).mockResolvedValue(mockProyecto as never);
    vi.mocked(prisma.proyecto.count).mockResolvedValue(0);
  });

  it("deletes proyecto directly without deleteMany servicios", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.eliminar({ id: "p1" });

    expect(result).toBeUndefined();
    expect(prisma.proyecto.delete).toHaveBeenCalledWith({
      where: { id: "p1" },
    });
  });

  it("throws NOT_FOUND when proyecto does not exist", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.eliminar({ id: "nope" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("throws CONFLICT when proyecto is running", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      estado: "running",
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.eliminar({ id: "p1" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("llama eliminarRedCliente cuando era el último proyecto del cliente", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    vi.mocked(prisma.proyecto.count).mockResolvedValue(0);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.eliminar({ id: "p1" });

    expect(eliminarRedCliente).toHaveBeenCalledWith(
      "cliente-uno",
      DESTINO_LOCAL,
    );
  });

  it("no llama eliminarRedCliente si quedan proyectos en el cliente", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    vi.mocked(prisma.proyecto.count).mockResolvedValue(1);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.eliminar({ id: "p1" });

    expect(eliminarRedCliente).not.toHaveBeenCalled();
  });

  describe("borrarCopias", () => {
    beforeEach(() => {
      vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
        mockProyecto as never,
      );
      vi.mocked(hayOperacionEnCurso).mockReturnValue(false);
    });

    it("no purga las copias sin la casilla", async () => {
      const ctx = await createContext();
      await createCaller(ctx).proyectos.eliminar({ id: "p1" });
      expect(iniciarPurgaProyecto).not.toHaveBeenCalled();
    });

    it("rechaza con CONFLICT y no borra si hay una operación en curso", async () => {
      vi.mocked(hayOperacionEnCurso).mockReturnValue(true);
      const ctx = await createContext();
      await expect(
        createCaller(ctx).proyectos.eliminar({ id: "p1", borrarCopias: true }),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message:
          "Hay una copia o restauración en curso: inténtalo cuando termine",
      });
      expect(prisma.proyecto.delete).not.toHaveBeenCalled();
      expect(iniciarPurgaProyecto).not.toHaveBeenCalled();
    });

    it("borra y lanza la purga cuando está libre", async () => {
      const ctx = await createContext();
      await createCaller(ctx).proyectos.eliminar({
        id: "p1",
        borrarCopias: true,
      });
      expect(prisma.proyecto.delete).toHaveBeenCalled();
      expect(iniciarPurgaProyecto).toHaveBeenCalledWith(
        "p1",
        "cliente-uno/web-app",
      );
    });

    it("sigue adelante si otra operación gana la carrera", async () => {
      vi.mocked(iniciarPurgaProyecto).mockRejectedValueOnce(
        new OperacionEnCurso(),
      );
      const ctx = await createContext();
      await expect(
        createCaller(ctx).proyectos.eliminar({ id: "p1", borrarCopias: true }),
      ).resolves.toBeUndefined();
      expect(prisma.proyecto.delete).toHaveBeenCalled();
    });

    it("propaga cualquier otro error al iniciar la purga, tras la limpieza", async () => {
      vi.mocked(prisma.proyecto.count).mockResolvedValue(0);
      vi.mocked(iniciarPurgaProyecto).mockRejectedValueOnce(new Error("boom"));
      const ctx = await createContext();
      await expect(
        createCaller(ctx).proyectos.eliminar({ id: "p1", borrarCopias: true }),
      ).rejects.toThrow("boom");
      expect(eliminarRedCliente).toHaveBeenCalledWith(
        "cliente-uno",
        DESTINO_LOCAL,
      );
    });
  });
});

describe("proyectos — dominios y Traefik", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.cliente.findUnique).mockResolvedValue(
      mockClienteRow as never,
    );
    vi.mocked(prisma.proyecto.create).mockResolvedValue({
      ...mockProyecto,
      cliente: mockClienteRow,
    } as never);
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      cliente: mockClienteRow,
    } as never);
    vi.mocked(prisma.rutaProyecto.findMany).mockResolvedValue([]);
  });

  it("crear con dominio lo guarda como primera ruta con el puerto del Proyecto y sincroniza Traefik", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.crear({
      clienteId: "c1",
      nombre: "web-app",
      dominio: "App.Cliente-uno.com",
      puerto: 3000,
    });

    expect(
      vi.mocked(prisma.proyecto.create).mock.calls[0][0].data,
    ).toMatchObject({
      rutas: { create: { dominio: "app.cliente-uno.com", puerto: 3000 } },
    });
    expect(sincronizarTraefikCliente).toHaveBeenCalledWith("c1");
  });

  it("crear con dominio y sin puerto usa el 80", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.crear({
      clienteId: "c1",
      nombre: "web-app",
      dominio: "app.cliente-uno.com",
    });

    expect(
      vi.mocked(prisma.proyecto.create).mock.calls[0][0].data,
    ).toMatchObject({ rutas: { create: { puerto: 80 } } });
  });

  it("crear sin dominio no crea rutas ni toca Traefik", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.crear({ clienteId: "c1", nombre: "web" });

    expect(
      vi.mocked(prisma.proyecto.create).mock.calls[0][0].data,
    ).not.toHaveProperty("rutas");
    expect(sincronizarTraefikCliente).not.toHaveBeenCalled();
  });

  it("crear con un dominio que ya usa otra ruta da CONFLICT y no crea el Proyecto", async () => {
    vi.mocked(prisma.rutaProyecto.findMany).mockResolvedValue([
      {
        id: "r9",
        dominio: "app.cliente-uno.com",
        path: "",
        redireccionWww: "ninguna",
      },
    ] as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.crear({
        clienteId: "c1",
        nombre: "web-app",
        dominio: "app.cliente-uno.com",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(prisma.proyecto.create).not.toHaveBeenCalled();
  });

  it("editar sincroniza Traefik del Cliente (un renombrado cambia fichero y alias)", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );

    const ctx = await createContext();
    await createCaller(ctx).proyectos.editar({ id: "p1", nombre: "tienda" });

    expect(sincronizarTraefikCliente).toHaveBeenCalledWith("c1");
  });

  it("editar el puerto arrastra las rutas que tenían el puerto anterior", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      puerto: 3000,
    } as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.editar({
      id: "p1",
      nombre: "web-app",
      puerto: 4000,
    });

    expect(prisma.rutaProyecto.updateMany).toHaveBeenCalledWith({
      where: { proyectoId: "p1", puerto: 3000 },
      data: { puerto: 4000 },
    });
  });

  it.each([
    ["no tenía puerto", null, 4000],
    ["el puerto no cambia", 3000, 3000],
    ["no se envía puerto", 3000, undefined],
  ])("editar no toca las rutas si %s", async (_caso, anterior, nuevo) => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      puerto: anterior,
    } as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.editar({
      id: "p1",
      nombre: "web-app",
      puerto: nuevo,
    });

    expect(prisma.rutaProyecto.updateMany).not.toHaveBeenCalled();
  });

  it("eliminar un Proyecto con rutas sincroniza Traefik; sin rutas no", async () => {
    vi.mocked(prisma.proyecto.delete).mockResolvedValue(mockProyecto as never);
    vi.mocked(prisma.proyecto.count).mockResolvedValue(1);
    const ctx = await createContext();

    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    await createCaller(ctx).proyectos.eliminar({ id: "p1" });
    expect(sincronizarTraefikCliente).toHaveBeenCalledWith("c1");

    vi.mocked(sincronizarTraefikCliente).mockClear();
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      rutas: [],
    } as never);
    await createCaller(ctx).proyectos.eliminar({ id: "p1" });
    expect(sincronizarTraefikCliente).not.toHaveBeenCalled();
  });
});

describe("proyectos.deploy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "exito",
      output: "",
    });
  });

  it("pasa al deploy los Servicios a los que apuntan las rutas, sin repetir", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      rutas: [
        { dominio: "a.com", servicio: "web" },
        { dominio: "b.com", servicio: null },
        { dominio: "c.com", servicio: "api" },
        { dominio: "d.com", servicio: "web" },
      ],
    } as never);
    vi.mocked(prisma.proyecto.update).mockResolvedValue(mockProyecto as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({ serviciosConRuta: ["web", "api"] }),
    );
  });

  it("llama a ejecutarDeploy sin servicios y retorna estado deploying inmediatamente", async () => {
    const proyecto = {
      ...mockProyecto,
      repositorioUrl: "https://github.com/org/repo",
      rama: "main",
    };
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(proyecto as never);
    vi.mocked(prisma.proyecto.update)
      .mockResolvedValueOnce({ ...proyecto, estado: "deploying" } as never)
      .mockResolvedValueOnce({ ...proyecto, estado: "running" } as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.deploy({ id: "p1" });

    expect(result.estado).toBe("deploying");
    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        proyectoId: "p1",
        repoUrl: "https://github.com/org/repo",
        rama: "main",
        clienteSlug: "cliente-uno",
        proyectoNombre: "web-app",
        origen: "manual",
      }),
    );
    const deployCall = vi.mocked(ejecutarDeploy).mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(deployCall).not.toHaveProperty("servicios");

    await vi.waitFor(() => {
      expect(prisma.proyecto.update).toHaveBeenCalledTimes(2);
    });
    expect(prisma.proyecto.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: expect.objectContaining({ estado: "running" }),
      }),
    );
  });

  it("actualiza estado a error en background cuando ejecutarDeploy retorna error", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      repositorioUrl: "https://github.com/org/repo",
    } as never);
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "error",
      output: "build failed",
    });
    vi.mocked(prisma.proyecto.update)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "deploying" } as never)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "error" } as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.deploy({ id: "p1" });

    expect(result.estado).toBe("deploying");
    await vi.waitFor(() => {
      expect(prisma.proyecto.update).toHaveBeenCalledTimes(2);
    });
    expect(prisma.proyecto.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ estado: "error" }),
      }),
    );
  });

  it("lanza CONFLICT si el proyecto está en estado deploying", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      estado: "deploying",
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.deploy({ id: "p1" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("lanza CONFLICT si falta repositorioUrl", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      repositorioUrl: null,
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.deploy({ id: "p1" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("lanza NOT_FOUND si el proyecto no existe", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.deploy({ id: "nope" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("usa credencial cuando el proyecto tiene credencialId configurado", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      credencialId: "cred-1",
      repositorioUrl: "https://github.com/org/repo",
    } as never);
    vi.mocked(prisma.credencial.findUnique).mockResolvedValue({
      id: "cred-1",
      nombre: "GitHub key",
      clavePublica: "ssh-rsa AAAA...",
      clavePrivadaCifrada: "enc-key",
      iv: "iv-hex",
      authTag: "auth-hex",
      creadoEn: new Date(),
      actualizadoEn: new Date(),
    } as never);
    vi.mocked(prisma.proyecto.update)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "deploying" } as never)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "running" } as never);
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([]);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    await vi.waitFor(() => {
      expect(ejecutarDeploy).toHaveBeenCalledWith(
        expect.objectContaining({
          credencial: { clavePrivada: "valor-descifrado" },
        }),
      );
    });
  });

  it("lanza CONFLICT si tipo es image y imagenUrl no está configurada", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      tipo: "image" as const,
      imagenUrl: null,
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.deploy({ id: "p1" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("imagen"),
    });
  });

  it("actualiza estado a error cuando ejecutarDeploy lanza una excepción", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      repositorioUrl: "https://github.com/org/repo",
    } as never);
    vi.mocked(ejecutarDeploy).mockRejectedValue(new Error("fatal build error"));
    vi.mocked(prisma.proyecto.update)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "deploying" } as never)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "error" } as never);
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([]);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    await vi.waitFor(() => {
      expect(prisma.proyecto.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { estado: "error" } }),
      );
    });
  });

  it("envía a Sentry la excepción inesperada del deploy", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      repositorioUrl: "https://github.com/org/repo",
    } as never);
    const fallo = new Error("fatal build error");
    vi.mocked(ejecutarDeploy).mockRejectedValue(fallo);
    vi.mocked(prisma.proyecto.update).mockResolvedValue(mockProyecto as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    await vi.waitFor(() =>
      expect(captureException).toHaveBeenCalledWith(fallo, {
        tags: { proyectoId: "p1" },
      }),
    );
  });
});

describe("proyectos.toggleAutoDeploy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("activa autoDeployHabilitado cuando estaba false", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      autoDeployHabilitado: false,
    } as never);
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      autoDeployHabilitado: true,
    } as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.toggleAutoDeploy({
      id: "p1",
    });

    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { autoDeployHabilitado: true, shaSondeado: null },
    });
    expect(result.autoDeployHabilitado).toBe(true);
  });

  it("desactiva autoDeployHabilitado cuando estaba true", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      autoDeployHabilitado: true,
    } as never);
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      autoDeployHabilitado: false,
    } as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.toggleAutoDeploy({
      id: "p1",
    });

    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { autoDeployHabilitado: false, shaSondeado: null },
    });
    expect(result.autoDeployHabilitado).toBe(false);
  });

  it("lanza NOT_FOUND si el proyecto no existe", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.toggleAutoDeploy({ id: "nope" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("secreto de webhook propio", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
  });

  it("generar guarda un secreto nuevo cifrado y lo devuelve una vez", async () => {
    const ctx = await createContext();
    const { secreto } = await createCaller(ctx).proyectos.generarSecretoWebhook(
      { id: "p1" },
    );

    expect(secreto).toMatch(/^[0-9a-f]{64}$/);
    expect(cifrar).toHaveBeenCalledWith(secreto);
    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: {
        secretoWebhookCifrado: "cifrado-base64",
        secretoWebhookIv: "iv-hex",
        secretoWebhookAuthTag: "tag-hex",
      },
      select: { id: true },
    });
  });

  it("generar dos veces da secretos distintos", async () => {
    const ctx = await createContext();
    const caller = createCaller(ctx).proyectos;
    const a = await caller.generarSecretoWebhook({ id: "p1" });
    const b = await caller.generarSecretoWebhook({ id: "p1" });

    expect(a.secreto).not.toBe(b.secreto);
  });

  it("quitar vuelve al secreto global", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.quitarSecretoWebhook({ id: "p1" });

    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: {
        secretoWebhookCifrado: null,
        secretoWebhookIv: null,
        secretoWebhookAuthTag: null,
      },
      select: { id: true },
    });
  });

  it.each(["generarSecretoWebhook", "quitarSecretoWebhook"] as const)(
    "%s lanza NOT_FOUND si el Proyecto no existe",
    async (procedure) => {
      vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

      const ctx = await createContext();
      await expect(
        createCaller(ctx).proyectos[procedure]({ id: "nope" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(prisma.proyecto.update).not.toHaveBeenCalled();
    },
  );

  it("obtener dice si tiene secreto propio, sin devolverlo", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      cliente: { id: "c1", slug: "cliente-uno", nombre: "Cliente Uno" },
    } as never);
    vi.mocked(prisma.proyecto.count).mockResolvedValueOnce(1);

    const ctx = await createContext();
    const p = await createCaller(ctx).proyectos.obtener({ id: "p1" });

    expect(p.secretoWebhookPropio).toBe(true);
    expect(prisma.proyecto.count).toHaveBeenCalledWith({
      where: { id: "p1", secretoWebhookCifrado: { not: null } },
    });
    expect(JSON.stringify(p)).not.toContain("cifrado");
  });
});

describe("proyectos.obtener", () => {
  const mockProyectoConCliente = {
    id: "p1",
    nombre: "web-app",
    clienteId: "c1",
    estado: "running" as const,
    rutas: [{ dominio: "app.cliente-uno.com" }],
    repositorioUrl: "https://github.com/org/web-app",
    rama: "main",
    autoDeployHabilitado: false,
    ultimoDeployEn: new Date(Date.now() - 2 * 60 * 60 * 1000),
    ultimoDeployRama: "main",
    tipo: "compose" as const,
    puerto: null,
    creadoEn: new Date(),
    actualizadoEn: new Date(),
    credencialId: null,
    cliente: {
      id: "c1",
      slug: "cliente-uno",
      nombre: "Cliente Uno",
      creadoEn: new Date(),
    },
    credencial: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("incluye el estado y la caducidad del certificado del dominio", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      cliente: { id: "c1", slug: "cliente-uno", nombre: "Cliente Uno" },
    } as never);
    vi.mocked(leerCertificados).mockResolvedValueOnce({
      "app.cliente-uno.com": { caducaEn: "2026-11-11T23:12:51.000Z" },
    });

    const ctx = await createContext();
    const p = await createCaller(ctx).proyectos.obtener({ id: "p1" });

    expect(p.ssl).toEqual({
      activo: true,
      caducaEn: "2026-11-11T23:12:51.000Z",
    });
  });

  it("dice en qué servidor corre: ninguno si es el del Panel", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValueOnce({
      ...mockProyectoConCliente,
      servidorId: null,
    } as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValueOnce({
      ...mockProyectoConCliente,
      servidorId: "srv-1",
    } as never);
    vi.mocked(prisma.servidor.findUnique).mockResolvedValueOnce({
      id: "srv-1",
      nombre: "vps-prod",
      ultimoError: "Connection timed out",
    } as never);

    const ctx = await createContext();
    const caller = createCaller(ctx).proyectos;

    expect((await caller.obtener({ id: "p1" })).servidor).toBeNull();
    expect((await caller.obtener({ id: "p1" })).servidor).toEqual({
      id: "srv-1",
      nombre: "vps-prod",
      sinConexion: true,
    });
  });

  it("marca el certificado como ausente si el dominio no tiene ninguno", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      cliente: { id: "c1", slug: "cliente-uno", nombre: "Cliente Uno" },
    } as never);
    vi.mocked(leerCertificados).mockResolvedValueOnce({});

    const ctx = await createContext();
    const p = await createCaller(ctx).proyectos.obtener({ id: "p1" });

    expect(p.ssl).toEqual({ activo: false, caducaEn: null });
  });

  it("no lee certificados si el proyecto no tiene dominio", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      rutas: [],
      cliente: { id: "c1", slug: "cliente-uno", nombre: "Cliente Uno" },
    } as never);

    const ctx = await createContext();
    const p = await createCaller(ctx).proyectos.obtener({ id: "p1" });

    expect(p.ssl).toBeNull();
    expect(leerCertificados).not.toHaveBeenCalled();
  });

  it("devuelve el proyecto con cliente sin servicios y con credencialId", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyectoConCliente as never,
    );
    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.obtener({ id: "p1" });
    expect(result.nombre).toBe("web-app");
    expect(result.clienteNombre).toBe("Cliente Uno");
    expect(result.clienteSlug).toBe("cliente-uno");
    expect(result.credencialId).toBeNull();
    expect(result.tipo).toBe("compose");
    expect(result.puerto).toBeNull();
    expect(result).not.toHaveProperty("servicios");
  });

  it("mapea ultimoDeployEn a objeto ultimoDeploy", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyectoConCliente as never,
    );
    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.obtener({ id: "p1" });
    expect(result.ultimoDeploy).not.toBeNull();
    expect(result.ultimoDeploy?.rama).toBe("main");
  });

  it("lanza NOT_FOUND si el proyecto no existe", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);
    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.obtener({ id: "no-existe" }),
    ).rejects.toThrow("no encontrado");
  });

  it("devuelve ultimoDeploy como null cuando ultimoDeployEn es null", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyectoConCliente,
      ultimoDeployEn: null,
      ultimoDeployRama: null,
    } as never);
    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.obtener({ id: "p1" });
    expect(result.ultimoDeploy).toBeNull();
  });
});

describe("proyectos.deploy — con variables de entorno", () => {
  const mockProyectoConRepo = {
    id: "p1",
    nombre: "web-app",
    clienteId: "c1",
    estado: "stopped" as const,
    rutas: [],
    repositorioUrl: "https://github.com/org/web-app",
    rama: "main",
    autoDeployHabilitado: false,
    ultimoDeployEn: null,
    ultimoDeployRama: null,
    creadoEn: new Date(),
    actualizadoEn: new Date(),
    cliente: {
      id: "c1",
      slug: "cliente-uno",
      nombre: "Cliente Uno",
      creadoEn: new Date(),
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyectoConRepo as never,
    );
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyectoConRepo,
      estado: "running",
    } as never);
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "exito",
      output: "",
    });
  });

  it("descifra variables y las pasa a ejecutarDeploy", async () => {
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([
      {
        id: "v1",
        proyectoId: "p1",
        clave: "DATABASE_URL",
        valorCifrado: "cifrado",
        iv: "iv",
        authTag: "tag",
        creadoEn: new Date(),
        actualizadoEn: new Date(),
      },
    ] as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    expect(descifrar).toHaveBeenCalledWith("cifrado", "iv", "tag");
    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: [{ clave: "DATABASE_URL", valor: "valor-descifrado" }],
      }),
    );
  });

  it("llama a ejecutarDeploy con variables vacías si no hay ninguna", async () => {
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([]);
    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });
    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({ variables: [] }),
    );
  });

  it("descifra variablesBuildTime y las pasa a ejecutarDeploy", async () => {
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([
      {
        id: "v1",
        proyectoId: "p1",
        clave: "BUILD_VAR",
        valorCifrado: "cifrado-build",
        iv: "iv-build",
        authTag: "tag-build",
        enBuildTime: true,
        creadoEn: new Date(),
        actualizadoEn: new Date(),
      },
    ] as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        variablesBuildTime: [{ clave: "BUILD_VAR", valor: "valor-descifrado" }],
      }),
    );
  });

  it("pasa volumenes con rutaHost calculada a ejecutarDeploy", async () => {
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([]);
    vi.mocked(prisma.volumen.findMany).mockResolvedValue([
      {
        id: "v1",
        proyectoId: "p1",
        nombre: "galeria",
        rutaContenedor: "/app/public/galeria",
        creadoEn: new Date(),
      },
    ] as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        volumenes: [
          {
            rutaHost: "/var/vicagr/repos/cliente-uno/web-app/volumes/galeria",
            rutaContenedor: "/app/public/galeria",
          },
        ],
      }),
    );
  });

  it("en un servidor remoto calcula la rutaHost en la carpeta de repos del servidor", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyectoConRepo,
      servidorId: "srv-1",
    } as never);
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([]);
    vi.mocked(prisma.volumen.findMany).mockResolvedValue([
      {
        id: "v1",
        proyectoId: "p1",
        nombre: "galeria",
        rutaContenedor: "/app/public/galeria",
        creadoEn: new Date(),
      },
    ] as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        volumenes: [
          {
            rutaHost: "/remoto/repos/cliente-uno/web-app/volumes/galeria",
            rutaContenedor: "/app/public/galeria",
          },
        ],
      }),
    );
  });
});

describe("proyectos.listarDeploys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("incluye el origen de cada deploy", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.deploy.findMany).mockResolvedValue([]);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.listarDeploys({ proyectoId: "p1" });

    expect(prisma.deploy.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ origen: true }),
      }),
    );
  });

  it("devuelve los últimos deploys del proyecto incluyendo sha", async () => {
    const deploys = [
      {
        id: "d1",
        rama: "main",
        sha: "abc123",
        resultado: "exito",
        output: "ok",
        iniciadoEn: new Date(),
        finalizadoEn: new Date(),
      },
    ];
    vi.mocked(prisma.deploy.findMany).mockResolvedValue(deploys as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.listarDeploys({
      proyectoId: "p1",
    });

    expect(result).toHaveLength(1);
    expect(result[0].rama).toBe("main");
    expect(result[0].resultado).toBe("exito");
    expect(result[0].sha).toBe("abc123");
    expect(prisma.deploy.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { proyectoId: "p1" },
        orderBy: { iniciadoEn: "desc" },
        take: 20,
        select: expect.objectContaining({ sha: true }),
      }),
    );
  });

  it("requiere autenticación", async () => {
    vi.mocked(auth).mockResolvedValue(null);
    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.listarDeploys({ proyectoId: "p1" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("proyectos.rollback", () => {
  const mockDeploy = {
    id: "d1",
    proyectoId: "p1",
    rama: "main",
    sha: "abc123",
    resultado: "exito" as const,
    output: "ok",
    iniciadoEn: new Date(),
    finalizadoEn: new Date(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.deploy.findUnique).mockResolvedValue(mockDeploy as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      estado: "running",
    } as never);
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "exito",
      output: "",
    });
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([]);
  });

  it("llama a ejecutarDeploy sin servicios con sha, proyectoId y rama del deploy anterior", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.rollback({ deployId: "d1" });

    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        proyectoId: "p1",
        sha: "abc123",
        rama: "main",
        clienteSlug: "cliente-uno",
        proyectoNombre: "web-app",
      }),
    );
    const rollbackCall = vi.mocked(ejecutarDeploy).mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(rollbackCall).not.toHaveProperty("servicios");
  });

  it("marca el deploy como rollback", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.rollback({ deployId: "d1" });

    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({ origen: "rollback" }),
    );
  });

  it("despliega con los mismos volúmenes y composeContent que un deploy normal", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      composeContent: "services:\n  web:\n    image: nginx\n",
    } as never);
    vi.mocked(prisma.volumen.findMany).mockResolvedValue([
      {
        id: "v1",
        proyectoId: "p1",
        nombre: "galeria",
        rutaContenedor: "/app/public/galeria",
        creadoEn: new Date(),
      },
    ] as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.rollback({ deployId: "d1" });

    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        composeContent: "services:\n  web:\n    image: nginx\n",
        volumenes: [
          {
            rutaHost: "/var/vicagr/repos/cliente-uno/web-app/volumes/galeria",
            rutaContenedor: "/app/public/galeria",
          },
        ],
      }),
    );
  });

  it("retorna deploying inmediatamente y actualiza a running en background", async () => {
    vi.mocked(prisma.proyecto.update)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "deploying" } as never)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "running" } as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.rollback({
      deployId: "d1",
    });

    expect(result.estado).toBe("deploying");
    await vi.waitFor(() => {
      expect(prisma.proyecto.update).toHaveBeenCalledTimes(2);
    });
    expect(prisma.proyecto.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: expect.objectContaining({ estado: "running" }),
      }),
    );
  });

  it("actualiza estado a error en background cuando ejecutarDeploy retorna error", async () => {
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "error",
      output: "fallo",
    });
    vi.mocked(prisma.proyecto.update)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "deploying" } as never)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "error" } as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.rollback({ deployId: "d1" });

    await vi.waitFor(() => {
      expect(prisma.proyecto.update).toHaveBeenCalledTimes(2);
    });
    expect(prisma.proyecto.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ estado: "error" }),
      }),
    );
  });

  it("lanza NOT_FOUND si el deploy no existe", async () => {
    vi.mocked(prisma.deploy.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.rollback({ deployId: "nope" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lanza BAD_REQUEST si resultado no es exito", async () => {
    vi.mocked(prisma.deploy.findUnique).mockResolvedValue({
      ...mockDeploy,
      resultado: "error" as const,
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.rollback({ deployId: "d1" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("lanza BAD_REQUEST si sha es null", async () => {
    vi.mocked(prisma.deploy.findUnique).mockResolvedValue({
      ...mockDeploy,
      sha: null,
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.rollback({ deployId: "d1" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("lanza CONFLICT si el proyecto está en estado deploying", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      estado: "deploying" as const,
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.rollback({ deployId: "d1" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("requiere autenticación", async () => {
    vi.mocked(auth).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.rollback({ deployId: "d1" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("usa credencial cuando el proyecto tiene credencialId en rollback", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      credencialId: "cred-1",
    } as never);
    vi.mocked(prisma.credencial.findUnique).mockResolvedValue({
      id: "cred-1",
      nombre: "GitHub key",
      clavePublica: "ssh-rsa AAAA...",
      clavePrivadaCifrada: "enc-key",
      iv: "iv-hex",
      authTag: "auth-hex",
      creadoEn: new Date(),
      actualizadoEn: new Date(),
    } as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.rollback({ deployId: "d1" });

    await vi.waitFor(() => {
      expect(ejecutarDeploy).toHaveBeenCalledWith(
        expect.objectContaining({
          credencial: { clavePrivada: "valor-descifrado" },
        }),
      );
    });
  });

  it("descifra variables y las pasa a ejecutarDeploy en rollback", async () => {
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([
      {
        id: "v1",
        clave: "API_KEY",
        valorCifrado: "enc-val",
        iv: "iv-val",
        authTag: "tag-val",
        proyectoId: "p1",
      },
    ] as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.rollback({ deployId: "d1" });

    expect(descifrar).toHaveBeenCalledWith("enc-val", "iv-val", "tag-val");
    await vi.waitFor(() => {
      expect(ejecutarDeploy).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: [{ clave: "API_KEY", valor: "valor-descifrado" }],
        }),
      );
    });
  });

  it("actualiza estado a error cuando ejecutarDeploy lanza una excepción en rollback", async () => {
    vi.mocked(ejecutarDeploy).mockRejectedValue(
      new Error("fatal rollback error"),
    );
    vi.mocked(prisma.proyecto.update)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "deploying" } as never)
      .mockResolvedValueOnce({ ...mockProyecto, estado: "error" } as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.rollback({ deployId: "d1" });

    await vi.waitFor(() => {
      expect(prisma.proyecto.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { estado: "error" } }),
      );
    });
  });

  it("descifra variablesBuildTime y las pasa a ejecutarDeploy en rollback", async () => {
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([
      {
        id: "v1",
        proyectoId: "p1",
        clave: "BUILD_VAR",
        valorCifrado: "cifrado-build",
        iv: "iv-build",
        authTag: "tag-build",
        enBuildTime: true,
        creadoEn: new Date(),
        actualizadoEn: new Date(),
      },
    ] as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.rollback({ deployId: "d1" });

    await vi.waitFor(() => {
      expect(ejecutarDeploy).toHaveBeenCalledWith(
        expect.objectContaining({
          variablesBuildTime: [
            { clave: "BUILD_VAR", valor: "valor-descifrado" },
          ],
        }),
      );
    });
  });

  it("no separa variables build-time en rollback de proyecto compose con composeContent", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      tipo: "compose" as const,
      composeContent: "services:\n  app:\n    image: nginx\n",
    } as never);
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([
      {
        id: "v1",
        proyectoId: "p1",
        clave: "BUILD_VAR",
        valorCifrado: "cifrado-build",
        iv: "iv-build",
        authTag: "tag-build",
        enBuildTime: true,
        creadoEn: new Date(),
        actualizadoEn: new Date(),
      },
    ] as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.rollback({ deployId: "d1" });

    await vi.waitFor(() => {
      expect(ejecutarDeploy).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: [{ clave: "BUILD_VAR", valor: "valor-descifrado" }],
          variablesBuildTime: [],
        }),
      );
    });
  });
});

describe("proyectos.asignarCredencial", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
  });

  it("asigna una credencial al proyecto", async () => {
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      credencialId: "cred-1",
    } as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.asignarCredencial({
      id: "p1",
      credencialId: "cred-1",
    });

    expect(prisma.proyecto.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { credencialId: "cred-1" },
      }),
    );
  });

  it("desasigna credencial al pasar null", async () => {
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      credencialId: null,
    } as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.asignarCredencial({
      id: "p1",
      credencialId: null,
    });

    expect(prisma.proyecto.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { credencialId: null },
      }),
    );
  });
});

describe("proyectos.deploy — notificaciones", () => {
  const mockProyectoParaDeploy = {
    id: "p1",
    nombre: "web-app",
    clienteId: "c1",
    estado: "stopped" as const,
    rutas: [],
    repositorioUrl: "https://github.com/org/repo",
    rama: "main",
    autoDeployHabilitado: false,
    ultimoDeployEn: null,
    ultimoDeployRama: null,
    creadoEn: new Date(),
    actualizadoEn: new Date(),
    cliente: {
      id: "c1",
      slug: "cliente-uno",
      nombre: "Cliente Uno",
      creadoEn: new Date(),
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyectoParaDeploy as never,
    );
    vi.mocked(prisma.proyecto.update).mockResolvedValue(
      mockProyectoParaDeploy as never,
    );
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([]);
    vi.mocked(enviarNotificacion).mockResolvedValue(undefined);
  });

  it("llama enviarNotificacion tras deploy exitoso", async () => {
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "exito",
      output: "Build OK",
    });

    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    expect(enviarNotificacion).toHaveBeenCalledWith(
      expect.objectContaining({
        proyectoNombre: "web-app",
        clienteSlug: "cliente-uno",
        rama: "main",
        resultado: "exito",
        output: "Build OK",
      }),
    );
  });

  it("llama enviarNotificacion tras deploy fallido", async () => {
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "error",
      output: "Build failed",
    });

    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    expect(enviarNotificacion).toHaveBeenCalledWith(
      expect.objectContaining({ resultado: "error", output: "Build failed" }),
    );
  });

  it("enviarNotificacion que falla no rompe el resultado del deploy", async () => {
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "exito",
      output: "ok",
    });
    vi.mocked(enviarNotificacion).mockRejectedValue(new Error("notif falló"));

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.deploy({ id: "p1" }),
    ).resolves.toBeDefined();
  });
});

describe("proyectos.rollback — notificaciones", () => {
  const mockDeploy = {
    id: "d1",
    proyectoId: "p1",
    rama: "main",
    sha: "deadbeef",
    resultado: "exito" as const,
    output: "prev build",
    iniciadoEn: new Date(),
    finalizadoEn: new Date(),
  };

  const mockProyectoParaRollback = {
    id: "p1",
    nombre: "web-app",
    clienteId: "c1",
    estado: "running" as const,
    rutas: [],
    repositorioUrl: "https://github.com/org/repo",
    rama: "main",
    autoDeployHabilitado: false,
    ultimoDeployEn: null,
    ultimoDeployRama: null,
    creadoEn: new Date(),
    actualizadoEn: new Date(),
    cliente: {
      id: "c1",
      slug: "cliente-uno",
      nombre: "Cliente Uno",
      creadoEn: new Date(),
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.deploy.findUnique).mockResolvedValue(mockDeploy as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyectoParaRollback as never,
    );
    vi.mocked(prisma.proyecto.update).mockResolvedValue(
      mockProyectoParaRollback as never,
    );
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([]);
    vi.mocked(enviarNotificacion).mockResolvedValue(undefined);
  });

  it("llama enviarNotificacion tras rollback exitoso con el sha correcto", async () => {
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "exito",
      output: "Rollback OK",
    });

    const ctx = await createContext();
    await createCaller(ctx).proyectos.rollback({ deployId: "d1" });

    expect(enviarNotificacion).toHaveBeenCalledWith(
      expect.objectContaining({
        proyectoNombre: "web-app",
        sha: "deadbeef",
        resultado: "exito",
        output: "Rollback OK",
      }),
    );
  });

  it("llama enviarNotificacion tras rollback fallido", async () => {
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "error",
      output: "Rollback failed",
    });

    const ctx = await createContext();
    await createCaller(ctx).proyectos.rollback({ deployId: "d1" });

    expect(enviarNotificacion).toHaveBeenCalledWith(
      expect.objectContaining({ resultado: "error" }),
    );
  });

  it("enviarNotificacion que falla no rompe el resultado del rollback", async () => {
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "exito",
      output: "ok",
    });
    vi.mocked(enviarNotificacion).mockRejectedValue(new Error("notif falló"));

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.rollback({ deployId: "d1" }),
    ).resolves.toBeDefined();
  });

  it("pasa sha null cuando el deploy no tiene sha → lanza BAD_REQUEST", async () => {
    vi.mocked(prisma.deploy.findUnique).mockResolvedValue({
      ...mockDeploy,
      sha: null,
    } as never);
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "exito",
      output: "ok",
    });

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.rollback({ deployId: "d1" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("proyectos.obtenerCompose", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("devuelve composeContent del proyecto", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      composeContent: "services:\n  web:\n    image: nginx\n",
    } as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.obtenerCompose({
      id: "p1",
    });

    expect(result.composeContent).toBe("services:\n  web:\n    image: nginx\n");
  });

  it("devuelve composeContent null cuando no hay compose guardado", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      composeContent: null,
    } as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.obtenerCompose({
      id: "p1",
    });

    expect(result.composeContent).toBeNull();
  });

  it("lanza NOT_FOUND si el proyecto no existe", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.obtenerCompose({ id: "nope" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("proyectos.guardarCompose", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("guarda composeContent en BD y lo devuelve", async () => {
    const content = "services:\n  app:\n    image: myapp:latest\n";
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      mockProyecto as never,
    );
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      composeContent: content,
    } as never);

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.guardarCompose({
      id: "p1",
      composeContent: content,
    });

    expect(prisma.proyecto.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { composeContent: content },
    });
    expect(result.composeContent).toBe(content);
  });

  it("lanza NOT_FOUND si el proyecto no existe", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.guardarCompose({
        id: "nope",
        composeContent: "services: {}",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("proyectos.deploy — composeContent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "exito",
      output: "",
    });
  });

  it("pasa composeContent a ejecutarDeploy cuando el proyecto lo tiene", async () => {
    const content = "services:\n  web:\n    image: nginx\n";
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      composeContent: content,
      repositorioUrl: null,
    } as never);
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      estado: "deploying",
    } as never);

    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({ composeContent: content }),
    );
  });

  it("permite deploy de tipo compose sin repositorioUrl cuando hay composeContent", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      repositorioUrl: null,
      composeContent: "services:\n  app:\n    image: nginx\n",
    } as never);
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...mockProyecto,
      estado: "deploying",
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.deploy({ id: "p1" }),
    ).resolves.toBeDefined();
  });

  it("sigue lanzando CONFLICT para compose sin repositorioUrl ni composeContent", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      repositorioUrl: null,
      composeContent: null,
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.deploy({ id: "p1" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("proyectos.cargarComposeDesdeRepo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("lanza NOT_FOUND si el proyecto no existe", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.cargarComposeDesdeRepo({ id: "nope" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lanza BAD_REQUEST si el proyecto no tiene repositorio configurado", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      repositorioUrl: null,
    } as never);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.cargarComposeDesdeRepo({ id: "p1" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("clona/actualiza el repo y sustituye build/context por ruta relativa, sin credencial", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      credencialId: null,
    } as never);
    vi.mocked(readFile).mockResolvedValue(
      [
        "services:",
        "  app:",
        "    build: .",
        "    image: myapp",
        "  other:",
        "    build:",
        "      context: .",
      ].join("\n") as never,
    );

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.cargarComposeDesdeRepo({
      id: "p1",
    });

    expect(prepararRepo).toHaveBeenCalledWith(
      "https://github.com/org/web-app",
      "/var/vicagr/repos/cliente-uno/web-app",
      "main",
      expect.any(Object),
    );
    expect(readFile).toHaveBeenCalledWith(
      "/var/vicagr/repos/cliente-uno/web-app/docker-compose.yml",
      "utf-8",
    );
    expect(result.composeContent).toContain("build: ../web-app");
    expect(result.composeContent).toContain("context: ../web-app");
  });

  it("sustituye build/context con subdirectorio (./frontend) preservando la subruta", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      credencialId: null,
    } as never);
    vi.mocked(readFile).mockResolvedValue(
      [
        "services:",
        "  web:",
        "    build: .",
        "  frontend:",
        "    build: ./frontend",
        "  other:",
        "    build:",
        "      context: ./apps/other",
      ].join("\n") as never,
    );

    const ctx = await createContext();
    const result = await createCaller(ctx).proyectos.cargarComposeDesdeRepo({
      id: "p1",
    });

    expect(result.composeContent).toContain("build: ../web-app");
    expect(result.composeContent).toContain("build: ../web-app/frontend");
    expect(result.composeContent).toContain("context: ../web-app/apps/other");
  });

  it("usa clave SSH de la credencial y convierte la URL a formato git@ cuando el proyecto tiene credencialId", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      credencialId: "cred-1",
    } as never);
    vi.mocked(prisma.credencial.findUnique).mockResolvedValue({
      id: "cred-1",
      nombre: "GitHub key",
      clavePublica: "ssh-rsa AAAA...",
      clavePrivadaCifrada: "enc-key",
      iv: "iv-hex",
      authTag: "auth-hex",
      creadoEn: new Date(),
      actualizadoEn: new Date(),
    } as never);
    vi.mocked(readFile).mockResolvedValue(
      "services:\n  app:\n    image: x\n" as never,
    );

    const ctx = await createContext();
    await createCaller(ctx).proyectos.cargarComposeDesdeRepo({ id: "p1" });

    expect(prepararRepo).toHaveBeenCalledWith(
      "git@github.com:org/web-app.git",
      "/var/vicagr/repos/cliente-uno/web-app",
      "main",
      expect.objectContaining({
        GIT_SSH_COMMAND: expect.stringContaining(
          "/var/vicagr/repos/cliente-uno/.panel/web-app.deploy_key",
        ),
      }),
    );
  });

  it("lanza NOT_FOUND si no encuentra docker-compose.yml en el repositorio", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      credencialId: null,
    } as never);
    vi.mocked(readFile).mockRejectedValue(new Error("ENOENT"));

    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.cargarComposeDesdeRepo({ id: "p1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("proyectos.actividad", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.deploy.findMany).mockResolvedValue([]);
    vi.mocked(prisma.proyecto.findMany).mockResolvedValue([]);
  });

  it("avisa de las rutas a Servicios sin contenedor en marcha, sin contar los Proyectos sin Docker", async () => {
    vi.mocked(prisma.proyecto.findMany).mockImplementation((async (args: {
      where?: { rutas?: unknown };
    }) =>
      args.where?.rutas
        ? [
            {
              id: "p1",
              nombre: "crm",
              cliente: { nombre: "Microcapilar", slug: "micro" },
              rutas: [
                { dominio: "crm.com", servicio: "web" },
                { dominio: "api.crm.com", servicio: "api" },
                { dominio: "admin.crm.com", servicio: "api" },
              ],
            },
            {
              id: "p2",
              nombre: "blog",
              cliente: { nombre: "Tienda", slug: "tienda" },
              rutas: [{ dominio: "blog.com", servicio: "ghost" }],
            },
          ]
        : []) as never);
    vi.mocked(listarServicios).mockImplementation(async (slug: string) => {
      if (slug === "tienda") throw new Error("docker caído");
      return [
        { servicio: "web", estado: "running", detalle: "Up" },
        { servicio: "api", estado: "stopped", detalle: "Exited (1)" },
      ];
    });

    const ctx = await createContext();
    const { rutasSinServicio } = await createCaller(ctx).proyectos.actividad();

    expect(rutasSinServicio).toEqual([
      {
        proyectoId: "p1",
        proyecto: "crm",
        cliente: "Microcapilar",
        servicio: "api",
        dominios: ["api.crm.com", "admin.crm.com"],
      },
    ]);
  });

  it("devuelve los últimos deploys de todos los proyectos con su cliente", async () => {
    vi.mocked(prisma.deploy.findMany).mockResolvedValue([
      {
        id: "d1",
        proyectoId: "p1",
        rama: "main",
        sha: "e881352abcdef",
        resultado: "exito",
        origen: "webhook",
        iniciadoEn: new Date(),
        proyecto: {
          nombre: "crm",
          cliente: { nombre: "microcapilar" },
          servidor: { nombre: "vps-prod", ultimoError: null },
        },
      },
    ] as never);

    const ctx = await createContext();
    const { recientes } = await createCaller(ctx).proyectos.actividad();

    expect(prisma.deploy.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 8, orderBy: { iniciadoEn: "desc" } }),
    );
    expect(recientes).toEqual([
      {
        id: "d1",
        proyectoId: "p1",
        proyecto: "crm",
        cliente: "microcapilar",
        servidor: { nombre: "vps-prod", sinConexion: false },
        rama: "main",
        sha: "e881352abcdef",
        resultado: "exito",
        origen: "webhook",
        hace: "hace 0m",
      },
    ]);
  });

  it("lista en atención los proyectos en error con el final del log de su último deploy", async () => {
    vi.mocked(prisma.proyecto.findMany).mockResolvedValueOnce([
      {
        id: "p9",
        nombre: "api",
        estado: "error",
        cliente: { nombre: "acme" },
        deploys: [
          {
            id: "d9",
            sha: "7b02d4e9",
            rama: "main",
            origen: "manual",
            output: "#0 inicio\n#1 paso\n\n#2 npm ci\nexit code 1\n",
            iniciadoEn: new Date(),
          },
        ],
      },
    ] as never);

    const ctx = await createContext();
    const { atencion } = await createCaller(ctx).proyectos.actividad();

    expect(prisma.proyecto.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { estado: { in: ["error", "deploying"] } },
      }),
    );
    expect(atencion).toEqual([
      expect.objectContaining({
        id: "p9",
        nombre: "api",
        cliente: "acme",
        estado: "error",
        deployId: "d9",
        sha: "7b02d4e9",
        rama: "main",
        lineas: ["#1 paso", "#2 npm ci", "exit code 1"],
      }),
    ]);
  });

  it("ofrece rollback al último deploy correcto de un proyecto en error", async () => {
    vi.mocked(prisma.proyecto.findMany).mockResolvedValueOnce([
      {
        id: "p9",
        nombre: "api",
        estado: "error",
        cliente: { nombre: "acme" },
        deploys: [],
      },
    ] as never);
    vi.mocked(prisma.deploy.findFirst).mockResolvedValue({
      id: "d5",
      sha: "a3f9c21ff",
    } as never);

    const ctx = await createContext();
    const { atencion } = await createCaller(ctx).proyectos.actividad();

    expect(prisma.deploy.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { proyectoId: "p9", resultado: "exito", sha: { not: null } },
      }),
    );
    expect(atencion[0].rollback).toEqual({ deployId: "d5", sha: "a3f9c21ff" });
  });

  it("para un proyecto desplegando usa las líneas en vivo del deploy", async () => {
    getOrCreateDeployEmitter("p1").emit("line", "#12 RUN npm run build");
    vi.mocked(prisma.proyecto.findMany).mockResolvedValueOnce([
      {
        id: "p1",
        nombre: "crm",
        estado: "deploying",
        cliente: { nombre: "microcapilar" },
        deploys: [
          {
            id: "d1",
            sha: null,
            rama: "main",
            origen: "webhook",
            output: null,
            iniciadoEn: new Date(),
          },
        ],
      },
    ] as never);

    const ctx = await createContext();
    const { atencion } = await createCaller(ctx).proyectos.actividad();

    expect(atencion[0].lineas).toEqual(["#12 RUN npm run build"]);
    clearDeployEmitter("p1");
  });

  it("tolera un proyecto en atención que aún no tiene deploys", async () => {
    vi.mocked(prisma.proyecto.findMany).mockResolvedValueOnce([
      {
        id: "p2",
        nombre: "nuevo",
        estado: "error",
        cliente: { nombre: "acme" },
        deploys: [],
      },
    ] as never);

    const ctx = await createContext();
    const { atencion } = await createCaller(ctx).proyectos.actividad();

    expect(atencion[0]).toMatchObject({
      deployId: null,
      sha: null,
      lineas: [],
    });
  });
});

describe("proyectos.indice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("devuelve id, nombre, cliente y estado de cada proyecto sin leer certificados", async () => {
    vi.mocked(prisma.proyecto.findMany).mockResolvedValueOnce([
      {
        id: "p1",
        nombre: "crm",
        estado: "deploying",
        rutas: [{ dominio: "crm.ejemplo.com" }],
        cliente: { nombre: "microcapilar", slug: "microcapilar" },
      },
    ] as never);

    const ctx = await createContext();
    const indice = await createCaller(ctx).proyectos.indice();

    expect(indice).toEqual([
      {
        id: "p1",
        nombre: "crm",
        estado: "deploying",
        dominio: "crm.ejemplo.com",
        cliente: "microcapilar",
        clienteSlug: "microcapilar",
      },
    ]);
    expect(leerCertificados).not.toHaveBeenCalled();
  });
});

describe("proyectos.deploy — cancelación y timeout", () => {
  const proyecto = {
    id: "p1",
    nombre: "web-app",
    clienteId: "c1",
    estado: "running" as const,
    rutas: [],
    repositorioUrl: "https://github.com/org/repo",
    rama: "main",
    tipo: "compose" as const,
    cliente: { id: "c1", slug: "cliente-uno", nombre: "Cliente Uno" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(proyecto as never);
    vi.mocked(prisma.proyecto.update).mockResolvedValue(proyecto as never);
    vi.mocked(prisma.configuracionDeploy.findUnique).mockResolvedValue(null);
    vi.mocked(estadoContenedores).mockResolvedValue("running");
  });

  async function desplegar() {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });
  }

  it("pasa a ejecutarDeploy el timeout guardado en la configuración", async () => {
    vi.mocked(prisma.configuracionDeploy.findUnique).mockResolvedValue({
      id: "default",
      timeoutMinutos: 45,
    });
    await desplegar();
    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({ timeoutMinutos: 45 }),
    );
  });

  it("usa 30 minutos si no hay configuración guardada", async () => {
    await desplegar();
    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({ timeoutMinutos: 30 }),
    );
  });

  it("tras cancelar deja el proyecto en el estado real de sus contenedores y no notifica", async () => {
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "cancelado",
      output: "Cancelado por admin@vicagr.local",
      porTimeout: false,
    });
    vi.mocked(estadoContenedores).mockResolvedValue("stopped");

    await desplegar();

    await vi.waitFor(() =>
      expect(prisma.proyecto.update).toHaveBeenLastCalledWith({
        where: { id: "p1" },
        data: { estado: "stopped" },
      }),
    );
    expect(estadoContenedores).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      DESTINO_LOCAL,
    );
    expect(enviarNotificacion).not.toHaveBeenCalled();
  });

  it("si se cancela por timeout notifica el deploy como cancelado", async () => {
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "cancelado",
      output: "Cancelado por timeout (30 min)",
      porTimeout: true,
    });

    await desplegar();

    await vi.waitFor(() =>
      expect(enviarNotificacion).toHaveBeenCalledWith(
        expect.objectContaining({
          resultado: "cancelado",
          output: "Cancelado por timeout (30 min)",
        }),
      ),
    );
  });

  it("si Docker no responde tras cancelar marca el proyecto como error", async () => {
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "cancelado",
      output: "Cancelado por admin@vicagr.local",
      porTimeout: false,
    });
    vi.mocked(estadoContenedores).mockRejectedValue(new Error("socket caído"));

    await desplegar();

    await vi.waitFor(() =>
      expect(prisma.proyecto.update).toHaveBeenLastCalledWith({
        where: { id: "p1" },
        data: { estado: "error" },
      }),
    );
  });
});

describe("proyectos.cancelarDeploy", () => {
  const proyecto = {
    id: "p1",
    nombre: "web-app",
    estado: "deploying" as const,
    cliente: { id: "c1", slug: "cliente-uno", nombre: "Cliente Uno" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(proyecto as never);
    vi.mocked(cancelarDeploy).mockReturnValue(true);
  });

  async function cancelar() {
    const ctx = await createContext();
    return createCaller(ctx).proyectos.cancelarDeploy({ id: "p1" });
  }

  it("cancela el deploy en curso indicando quién lo cancela", async () => {
    await expect(cancelar()).resolves.toEqual({ ok: true });
    expect(cancelarDeploy).toHaveBeenCalledWith(
      "p1",
      "Cancelado por admin@vicagr.local",
    );
    expect(limpiarDeploysHuerfanos).not.toHaveBeenCalled();
  });

  it("si el proceso ya no existe (p. ej. tras reiniciar el panel) cierra el deploy huérfano", async () => {
    vi.mocked(cancelarDeploy).mockReturnValue(false);

    await expect(cancelar()).resolves.toEqual({ ok: true });
    expect(limpiarDeploysHuerfanos).toHaveBeenCalledWith(
      "Cancelado por admin@vicagr.local",
      "p1",
    );
  });

  it("falla si el proyecto no está desplegando", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...proyecto,
      estado: "running",
    } as never);
    vi.mocked(cancelarDeploy).mockReturnValue(false);

    await expect(cancelar()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: "El proyecto no tiene ningún deploy en curso",
    });
  });

  it("falla con NOT_FOUND si el proyecto no existe", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(null);
    await expect(cancelar()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("usa un nombre genérico si la sesión no tiene email", async () => {
    vi.mocked(auth).mockResolvedValue({ ...mockSession, user: {} } as never);
    await cancelar();
    expect(cancelarDeploy).toHaveBeenCalledWith(
      "p1",
      "Cancelado por un usuario",
    );
  });
});

describe("proyectos — Proyecto restaurando", () => {
  const MENSAJE = "El Proyecto se está restaurando: espera a que termine";

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      estado: "stopped",
    } as never);
    vi.mocked(prisma.deploy.findUnique).mockResolvedValue({
      id: "d1",
      proyectoId: "p1",
      rama: "main",
      sha: "abc123",
      resultado: "exito",
    } as never);
    vi.mocked(estaRestaurando).mockReturnValue(true);
  });

  const casos: [string, () => Promise<unknown>][] = [
    [
      "deploy",
      async () =>
        createCaller(await createContext()).proyectos.deploy({ id: "p1" }),
    ],
    [
      "rollback",
      async () =>
        createCaller(await createContext()).proyectos.rollback({
          deployId: "d1",
        }),
    ],
    [
      "iniciar",
      async () =>
        createCaller(await createContext()).proyectos.iniciar({ id: "p1" }),
    ],
    [
      "detener",
      async () =>
        createCaller(await createContext()).proyectos.detener({ id: "p1" }),
    ],
    [
      "restart",
      async () =>
        createCaller(await createContext()).proyectos.restart({ id: "p1" }),
    ],
    [
      "eliminar",
      async () =>
        createCaller(await createContext()).proyectos.eliminar({
          id: "p1",
          borrarCopias: true,
        }),
    ],
  ];

  it.each(casos)(
    "%s rechaza con CONFLICT sin tocar nada",
    async (_n, llamar) => {
      await expect(llamar()).rejects.toMatchObject({
        code: "CONFLICT",
        message: MENSAJE,
      });
      expect(estaRestaurando).toHaveBeenCalledWith("p1");
      expect(iniciarProyecto).not.toHaveBeenCalled();
      expect(detenerProyecto).not.toHaveBeenCalled();
      expect(restartProyecto).not.toHaveBeenCalled();
      expect(prisma.proyecto.delete).not.toHaveBeenCalled();
      expect(ejecutarDeploy).not.toHaveBeenCalled();
    },
  );

  it("deploy: si la restauración se marca mientras se prepara, vuelve al estado previo y rechaza", async () => {
    vi.mocked(estaRestaurando)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    await expect(
      createCaller(await createContext()).proyectos.deploy({ id: "p1" }),
    ).rejects.toMatchObject({ code: "CONFLICT", message: MENSAJE });
    expect(prisma.proyecto.update).toHaveBeenNthCalledWith(1, {
      where: { id: "p1" },
      data: { estado: "deploying" },
    });
    expect(prisma.proyecto.update).toHaveBeenNthCalledWith(2, {
      where: { id: "p1" },
      data: { estado: "stopped" },
    });
    expect(ejecutarDeploy).not.toHaveBeenCalled();
  });

  it("deploy: si volver al estado previo falla, lo reintenta y sigue rechazando", async () => {
    vi.mocked(estaRestaurando)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    vi.mocked(prisma.proyecto.update)
      .mockResolvedValueOnce(mockProyecto as never)
      .mockRejectedValueOnce(new Error("BD caída un momento"))
      .mockResolvedValueOnce(mockProyecto as never);

    await expect(
      createCaller(await createContext()).proyectos.deploy({ id: "p1" }),
    ).rejects.toMatchObject({ code: "CONFLICT", message: MENSAJE });
    expect(prisma.proyecto.update).toHaveBeenNthCalledWith(3, {
      where: { id: "p1" },
      data: { estado: "stopped" },
    });
  });

  it("deploy: si no consigue volver al estado previo, lo registra y sigue rechazando", async () => {
    vi.mocked(estaRestaurando)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const fallo = new Error("BD caída");
    vi.mocked(prisma.proyecto.update)
      .mockResolvedValueOnce(mockProyecto as never)
      .mockRejectedValue(fallo);

    await expect(
      createCaller(await createContext()).proyectos.deploy({ id: "p1" }),
    ).rejects.toMatchObject({ code: "CONFLICT", message: MENSAJE });
    expect(prisma.proyecto.update).toHaveBeenCalledTimes(1 + REINTENTOS_ESTADO);
    expect(captureException).toHaveBeenCalledWith(fallo, {
      tags: { proyectoId: "p1" },
    });
  });
});

describe("proyectos — límites de recursos", () => {
  const conLimites = {
    ...mockProyecto,
    estado: "stopped" as const,
    tipo: "image" as const,
    imagenUrl: "nginx:1.27",
    limiteMemoriaMb: 512,
    limiteCpus: 0.5,
    rutas: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(estaRestaurando).mockReturnValue(false);
    // Reset, not clear: earlier tests leave one-off answers queued.
    vi.mocked(prisma.proyecto.findUnique).mockReset();
    vi.mocked(prisma.proyecto.update).mockReset();
    vi.mocked(ejecutarDeploy).mockReset();
    vi.mocked(ejecutarDeploy).mockResolvedValue({
      resultado: "exito",
      output: "",
    });
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(
      conLimites as never,
    );
    vi.mocked(prisma.proyecto.update).mockResolvedValue({
      ...conLimites,
      cliente: mockClienteRow,
    } as never);
  });

  it("editar guarda los límites", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.editar({
      id: "p1",
      nombre: conLimites.nombre,
      limiteMemoriaMb: 2048,
      limiteCpus: 2,
    });

    expect(
      vi.mocked(prisma.proyecto.update).mock.calls[0][0].data,
    ).toMatchObject({ limiteMemoriaMb: 2048, limiteCpus: 2 });
  });

  it.each([
    { limiteMemoriaMb: 16 },
    { limiteCpus: 0 },
    { limiteMemoriaMb: 512.5 },
  ])("editar rechaza %o", async (limites) => {
    const ctx = await createContext();
    await expect(
      createCaller(ctx).proyectos.editar({
        id: "p1",
        nombre: conLimites.nombre,
        ...limites,
      }),
    ).rejects.toThrow();
  });

  it("obtener los devuelve para el formulario", async () => {
    const ctx = await createContext();
    const proyecto = await createCaller(ctx).proyectos.obtener({ id: "p1" });

    expect(proyecto).toMatchObject({ limiteMemoriaMb: 512, limiteCpus: 0.5 });
  });

  it("el deploy los pasa al compose generado", async () => {
    vi.mocked(prisma.variableEntorno.findMany).mockResolvedValue([]);
    vi.mocked(prisma.volumen.findMany).mockResolvedValue([]);
    vi.mocked(prisma.configuracionDeploy.findUnique).mockResolvedValue(null);
    const ctx = await createContext();
    await createCaller(ctx).proyectos.deploy({ id: "p1" });

    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({ limites: { memoriaMb: 512, cpus: 0.5 } }),
    );
  });
});

// Docker only sees "<cliente>-<proyecto>": the Cliente "a-b" with the Proyecto
// "c" and the Cliente "a" with the Proyecto "b-c" are the same name there, and
// stopping, reading logs or restoring one would act on the other.
describe("proyectos — nombres que Docker vería como el mismo", () => {
  const existente = { nombre: "c", cliente: { slug: "a-b" } };
  const clienteA = { id: "ca", slug: "a", nombre: "A", creadoEn: new Date() };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(estaRestaurando).mockReturnValue(false);
    vi.mocked(prisma.proyecto.findUnique).mockReset();
    vi.mocked(prisma.proyecto.update).mockReset();
    vi.mocked(prisma.proyecto.findMany).mockResolvedValue([existente] as never);
    vi.mocked(prisma.cliente.findUnique).mockResolvedValue(clienteA as never);
  });

  it("crear rechaza un Proyecto cuyo nombre completo coincide con el de otro Cliente", async () => {
    const ctx = await createContext();

    await expect(
      createCaller(ctx).proyectos.crear({ clienteId: "ca", nombre: "b-c" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("«c» del Cliente «a-b»"),
    });
    expect(prisma.proyecto.create).not.toHaveBeenCalled();
  });

  it("crear acepta un nombre que no coincide con ninguno", async () => {
    vi.mocked(prisma.proyecto.create).mockResolvedValue({
      ...mockProyecto,
      cliente: clienteA,
    } as never);
    const ctx = await createContext();

    await expect(
      createCaller(ctx).proyectos.crear({ clienteId: "ca", nombre: "b-d" }),
    ).resolves.toBeDefined();
  });

  it("renombrar rechaza la coincidencia, sin contar al propio Proyecto", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...mockProyecto,
      id: "p9",
      nombre: "otro",
      estado: "stopped",
      cliente: clienteA,
      rutas: [],
    } as never);
    const ctx = await createContext();

    await expect(
      createCaller(ctx).proyectos.editar({ id: "p9", nombre: "b-c" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      vi.mocked(prisma.proyecto.findMany).mock.calls.at(-1)?.[0]?.where,
    ).toEqual({ id: { not: "p9" } });
    expect(prisma.proyecto.update).not.toHaveBeenCalled();
  });
});

describe("proyectos.eliminar — lo que deja en la VPS", () => {
  const parado = {
    ...mockProyecto,
    estado: "stopped" as const,
    rutas: [],
    cliente: mockClienteRow,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(estaRestaurando).mockReturnValue(false);
    vi.mocked(prisma.proyecto.findUnique).mockReset();
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(parado as never);
    vi.mocked(prisma.proyecto.delete).mockResolvedValue(parado as never);
    vi.mocked(prisma.proyecto.count).mockResolvedValue(1);
    vi.mocked(eliminarContenedoresProyecto).mockResolvedValue(undefined);
  });

  it("borra sus contenedores y sus ficheros de variables, pero no sus datos", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.eliminar({ id: "p1" });

    expect(eliminarContenedoresProyecto).toHaveBeenCalledWith(
      mockClienteRow.slug,
      parado.nombre,
      { volumenes: false },
      DESTINO_LOCAL,
    );
    expect(borrarFicherosProyecto).toHaveBeenCalledWith(
      mockClienteRow.slug,
      parado.nombre,
      false,
      DESTINO_LOCAL,
    );
  });

  it("con borrarDatos borra también la carpeta del Proyecto y sus volúmenes", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.eliminar({ id: "p1", borrarDatos: true });

    expect(eliminarContenedoresProyecto).toHaveBeenCalledWith(
      mockClienteRow.slug,
      parado.nombre,
      { volumenes: true },
      DESTINO_LOCAL,
    );
    expect(borrarFicherosProyecto).toHaveBeenCalledWith(
      mockClienteRow.slug,
      parado.nombre,
      true,
      DESTINO_LOCAL,
    );
  });

  it("si Docker no deja borrar los contenedores, el Proyecto sigue en el Panel", async () => {
    vi.mocked(eliminarContenedoresProyecto).mockRejectedValue(
      new Error("docker"),
    );
    const ctx = await createContext();

    await expect(
      createCaller(ctx).proyectos.eliminar({ id: "p1" }),
    ).rejects.toThrow();
    expect(prisma.proyecto.delete).not.toHaveBeenCalled();
  });

  // Docker refuses to remove a network with a container attached: deleting
  // the last Proyecto of a Cliente used to end in a 500.
  it("al eliminar el último Proyecto del Cliente desconecta Traefik de su red antes de borrarla", async () => {
    vi.mocked(prisma.proyecto.count).mockResolvedValue(0);
    const ctx = await createContext();
    await createCaller(ctx).proyectos.eliminar({ id: "p1" });

    expect(desconectarTraefikDeRed).toHaveBeenCalledWith(
      mockClienteRow.slug,
      DESTINO_LOCAL,
    );
    expect(
      vi.mocked(desconectarTraefikDeRed).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(eliminarRedCliente).mock.invocationCallOrder[0]);
  });
});

describe("proyectos.crear — plantilla WordPress", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findMany).mockResolvedValue([]);
    vi.mocked(prisma.cliente.findUnique).mockResolvedValue(
      mockClienteRow as never,
    );
    vi.mocked(prisma.proyecto.create).mockResolvedValue({
      ...mockProyecto,
      cliente: mockClienteRow,
    } as never);
  });

  const datosCreados = () =>
    vi.mocked(prisma.proyecto.create).mock.calls[0][0].data as {
      tipo: string;
      puerto: number;
      composeContent?: string;
      variables?: { create: Array<{ clave: string; valorCifrado: string }> };
    };

  it("crea un Proyecto compose con WordPress y su base de datos, en el puerto 80", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.crear({
      clienteId: "c1",
      nombre: "blog",
      tipo: "nodejs",
      puerto: 3000,
      plantilla: "wordpress",
    });

    expect(datosCreados()).toMatchObject({ tipo: "compose", puerto: 80 });
    expect(datosCreados().composeContent).toContain("wordpress:6-apache");
    expect(datosCreados().composeContent).toContain("mariadb:11");
  });

  it("genera las contraseñas de la base de datos como variables cifradas del Proyecto", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.crear({
      clienteId: "c1",
      nombre: "blog",
      plantilla: "wordpress",
    });

    expect(datosCreados().variables?.create.map((v) => v.clave)).toEqual([
      "DB_PASSWORD",
      "DB_ROOT_PASSWORD",
    ]);
    // Random and hex: safe to drop into the compose as it is.
    const valores = vi.mocked(cifrar).mock.calls.map(([valor]) => valor);
    expect(valores).toHaveLength(2);
    expect(valores[0]).toMatch(/^[0-9a-f]{48}$/);
    expect(valores[0]).not.toBe(valores[1]);
  });

  it("sin plantilla no añade compose ni variables", async () => {
    const ctx = await createContext();
    await createCaller(ctx).proyectos.crear({ clienteId: "c1", nombre: "api" });

    expect(datosCreados().composeContent).toBeUndefined();
    expect(datosCreados().variables).toBeUndefined();
  });
});

describe("proyectos — Proyectos en un servidor remoto", () => {
  const remoto = {
    ...mockProyecto,
    repositorioUrl: null,
    composeContent: "services:\n  web:\n    image: nginx\n",
    servidorId: "srv-1",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue(remoto as never);
    vi.mocked(prisma.proyecto.update).mockResolvedValue(remoto as never);
    vi.mocked(estadoContenedores).mockResolvedValue("running");
  });

  it("inicia, detiene y reinicia el Proyecto en el Docker de su servidor", async () => {
    const caller = createCaller(await createContext());

    await caller.proyectos.iniciar({ id: "p1" });
    await caller.proyectos.detener({ id: "p1", servicio: "web" });
    await caller.proyectos.restart({ id: "p1" });

    expect(iniciarProyecto).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      undefined,
      DESTINO_REMOTO,
    );
    expect(detenerProyecto).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      "web",
      DESTINO_REMOTO,
    );
    expect(estadoContenedores).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      DESTINO_REMOTO,
    );
    expect(restartProyecto).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      undefined,
      DESTINO_REMOTO,
    );
  });

  it("lista los Servicios desde su servidor", async () => {
    vi.mocked(listarServicios).mockResolvedValue([]);
    await createCaller(await createContext()).proyectos.servicios({ id: "p1" });
    expect(listarServicios).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      DESTINO_REMOTO,
    );
  });

  it("despliega en su servidor", async () => {
    await createCaller(await createContext()).proyectos.deploy({ id: "p1" });
    expect(ejecutarDeploy).toHaveBeenCalledWith(
      expect.objectContaining({ destino: DESTINO_REMOTO }),
    );
  });

  it("si no puede conectar con el servidor, no empieza el deploy y lo dice", async () => {
    vi.mocked(destinoDe).mockRejectedValueOnce(
      new Error("Connection timed out"),
    );

    await expect(
      createCaller(await createContext()).proyectos.deploy({ id: "p1" }),
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringMatching(
        /No se pudo conectar con el servidor.*Connection timed out/,
      ),
    });
    expect(prisma.proyecto.update).not.toHaveBeenCalled();
    expect(ejecutarDeploy).not.toHaveBeenCalled();
  });

  it("al eliminarlo quita sus contenedores y ficheros en su servidor", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...remoto,
      rutas: [],
    } as never);
    vi.mocked(prisma.proyecto.count).mockResolvedValue(1);

    await createCaller(await createContext()).proyectos.eliminar({ id: "p1" });

    expect(eliminarContenedoresProyecto).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      { volumenes: false },
      DESTINO_REMOTO,
    );
    expect(borrarFicherosProyecto).toHaveBeenCalledWith(
      "cliente-uno",
      "web-app",
      false,
      DESTINO_REMOTO,
    );
  });

  it("la red del Cliente se quita del servidor cuando no le quedan Proyectos allí", async () => {
    vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
      ...remoto,
      rutas: [],
    } as never);
    vi.mocked(prisma.proyecto.count).mockResolvedValue(0);

    await createCaller(await createContext()).proyectos.eliminar({ id: "p1" });

    expect(prisma.proyecto.count).toHaveBeenCalledWith({
      where: { clienteId: "c1", servidorId: "srv-1" },
    });
    expect(desconectarTraefikDeRed).toHaveBeenCalledWith(
      "cliente-uno",
      DESTINO_REMOTO,
    );
    expect(eliminarRedCliente).toHaveBeenCalledWith(
      "cliente-uno",
      DESTINO_REMOTO,
    );
  });

  describe("crear", () => {
    beforeEach(() => {
      vi.mocked(prisma.cliente.findUnique).mockResolvedValue(
        mockClienteRow as never,
      );
      vi.mocked(prisma.servidor.findUnique).mockResolvedValue({
        id: "srv-1",
      } as never);
      vi.mocked(prisma.proyecto.create).mockImplementation((async (args: {
        data: Record<string, unknown>;
      }) => ({
        ...mockProyecto,
        ...args.data,
        cliente: mockClienteRow,
      })) as never);
    });

    it("guarda el servidor elegido y crea la red del Cliente allí", async () => {
      await createCaller(await createContext()).proyectos.crear({
        clienteId: "c1",
        nombre: "web",
        tipo: "image",
        imagenUrl: "nginx:alpine",
        servidorId: "srv-1",
      });

      expect(prisma.proyecto.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ servidorId: "srv-1" }),
        }),
      );
      expect(asegurarRedCliente).toHaveBeenCalledWith(
        "cliente-uno",
        DESTINO_REMOTO,
      );
    });

    it("rechaza un servidor que no existe", async () => {
      vi.mocked(prisma.servidor.findUnique).mockResolvedValue(null);
      await expect(
        createCaller(await createContext()).proyectos.crear({
          clienteId: "c1",
          nombre: "web",
          servidorId: "nope",
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(prisma.proyecto.create).not.toHaveBeenCalled();
    });

    it.each([
      ["con repositorio", { repositorioUrl: "https://github.com/o/r" }],
      ["de tipo Dockerfile", { tipo: "dockerfile" as const }],
      ["de tipo Node.js", { tipo: "nodejs" as const }],
    ])("admite un Proyecto %s", async (_caso, extra) => {
      vi.mocked(prisma.servidor.findUnique).mockResolvedValue({
        id: "srv-1",
      } as never);
      vi.mocked(prisma.proyecto.create).mockResolvedValue({
        ...remoto,
        clienteId: "c1",
        cliente: { slug: "cliente-uno" },
      } as never);

      await createCaller(await createContext()).proyectos.crear({
        clienteId: "c1",
        nombre: "web",
        servidorId: "srv-1",
        ...extra,
      });

      expect(prisma.proyecto.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ servidorId: "srv-1", ...extra }),
        }),
      );
    });
  });

  describe("dominios", () => {
    it("crear con dominio guarda la ruta y sincroniza el Traefik", async () => {
      vi.mocked(prisma.servidor.findUnique).mockResolvedValue({
        id: "srv-1",
      } as never);
      vi.mocked(prisma.proyecto.create).mockResolvedValue({
        ...remoto,
        clienteId: "c1",
        cliente: { slug: "cliente-uno" },
      } as never);

      await createCaller(await createContext()).proyectos.crear({
        clienteId: "c1",
        nombre: "web",
        servidorId: "srv-1",
        dominio: "app.example.com",
      });

      expect(sincronizarTraefikCliente).toHaveBeenCalledWith("c1");
    });

    it("al eliminarlo, su servidor también deja de publicar sus rutas", async () => {
      vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
        ...remoto,
        clienteId: "c1",
        rutas: [{ dominio: "app.example.com" }],
      } as never);
      vi.mocked(prisma.proyecto.count).mockResolvedValue(1);

      await createCaller(await createContext()).proyectos.eliminar({
        id: "p1",
        confirmacion: remoto.nombre,
      });

      expect(sincronizarTraefikCliente).toHaveBeenCalledWith("c1", {
        servidores: ["srv-1"],
      });
    });

    it("su certificado se lee en el Traefik de su servidor", async () => {
      vi.mocked(prisma.proyecto.findUnique).mockResolvedValue({
        ...remoto,
        rutas: [{ dominio: "app.example.com" }],
      } as never);
      vi.mocked(certificadosDelServidor).mockResolvedValueOnce({
        "app.example.com": { caducaEn: "2027-03-01T00:00:00.000Z" },
      });

      const p = await createCaller(await createContext()).proyectos.obtener({
        id: "p1",
      });

      expect(certificadosDelServidor).toHaveBeenCalledWith("srv-1");
      expect(p.ssl).toEqual({
        activo: true,
        caducaEn: "2027-03-01T00:00:00.000Z",
      });
    });

    it("en la lista, cada Proyecto muestra el certificado de su servidor", async () => {
      vi.mocked(prisma.cliente.findMany).mockResolvedValue([
        {
          id: "c1",
          slug: "acme",
          nombre: "Acme",
          proyectos: [
            {
              ...remoto,
              id: "p1",
              servidorId: null,
              rutas: [{ dominio: "local.example.com" }],
              deploys: [],
            },
            {
              ...remoto,
              id: "p2",
              rutas: [{ dominio: "vps.example.com" }],
              deploys: [],
            },
          ],
        },
      ] as never);
      vi.mocked(certificadosDelServidor).mockImplementation(async (id) =>
        id ? { "vps.example.com": { caducaEn: null } } : {},
      );

      const [cliente] = await createCaller(
        await createContext(),
      ).proyectos.listar();

      expect(cliente.proyectos.map((p) => p.ssl?.activo)).toEqual([
        false,
        true,
      ]);
      expect(certificadosDelServidor).toHaveBeenCalledTimes(2);
    });

    it("avisa de sus rutas a Servicios parados leyendo su servidor", async () => {
      vi.mocked(prisma.deploy.findMany).mockResolvedValue([]);
      vi.mocked(prisma.proyecto.findMany).mockImplementation((async (args: {
        where?: { rutas?: unknown };
      }) =>
        args.where?.rutas
          ? [
              {
                id: "p1",
                nombre: "web-app",
                servidorId: "srv-1",
                cliente: { nombre: "Uno", slug: "cliente-uno" },
                rutas: [{ dominio: "app.example.com", servicio: "web" }],
              },
            ]
          : []) as never);
      vi.mocked(listarServicios).mockResolvedValue([
        { servicio: "web", estado: "stopped", detalle: "Exited (1)" },
      ]);

      const { rutasSinServicio } = await createCaller(
        await createContext(),
      ).proyectos.actividad();

      expect(listarServicios).toHaveBeenCalledWith(
        "cliente-uno",
        "web-app",
        DESTINO_REMOTO,
      );
      expect(rutasSinServicio).toHaveLength(1);
    });
  });

  it("al editarlo, admite ponerle un repositorio", async () => {
    await createCaller(await createContext()).proyectos.editar({
      id: "p1",
      nombre: "web-app",
      repositorioUrl: "https://github.com/o/r",
    });

    expect(prisma.proyecto.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          repositorioUrl: "https://github.com/o/r",
        }),
      }),
    );
  });
});
