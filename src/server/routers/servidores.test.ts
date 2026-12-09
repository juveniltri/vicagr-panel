import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));

vi.mock("@/env", () => ({ env: { ENCRYPTION_KEY: "ab".repeat(32) } }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    servidor: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    credencial: { findUnique: vi.fn() },
    proyecto: { count: vi.fn().mockResolvedValue(0) },
  },
}));

vi.mock("@/lib/docker/ssh", () => ({
  escanearHostKeys: vi.fn(),
  conectarServidor: vi.fn(),
  cerrarConexion: vi.fn().mockResolvedValue(undefined),
  ejecutarConResultado: vi.fn(),
}));

vi.mock("@/lib/servidores/probar", () => ({ probarConexion: vi.fn() }));
vi.mock("@/lib/servidores/preparar", () => ({
  prepararServidor: vi.fn(),
  idPanel: (clave: string) => `id(${clave.slice(0, 4)})`,
}));
vi.mock("@/lib/docker/traefik", () => ({ imagenTraefikLocal: vi.fn() }));
vi.mock("@/lib/proxy/operacion", () => ({
  proxyParaServidor: vi.fn().mockResolvedValue({
    config: { logNivel: "ERROR" },
    opciones: { acmeStorage: "/letsencrypt/acme.json", tokenCloudflare: false },
    tokenCloudflare: null,
  }),
}));

import { prisma } from "@/lib/prisma";
import {
  cerrarConexion,
  conectarServidor,
  ejecutarConResultado,
  escanearHostKeys,
} from "@/lib/docker/ssh";
import { imagenTraefikLocal } from "@/lib/docker/traefik";
import { prepararServidor } from "@/lib/servidores/preparar";
import { probarConexion } from "@/lib/servidores/probar";
import { createCallerFactory } from "@/server/trpc";
import { servidoresRouter } from "./servidores";

const caller = createCallerFactory(servidoresRouter)({
  session: { user: { id: "u1" } },
} as never);

const ED25519 =
  "AAAAC3NzaC1lZDI1NTE5AAAAIFqqC+xbL/lWBN2erel5Geeoc7KFe4J5zHiS/UWbJXEh";
const HUELLA = "SHA256:81lBO7eE+aWahzZLbgs3azhnFWagZCrdNcydGniVv3I";

const servidorBase = {
  id: "s1",
  nombre: "hetzner-1",
  host: "hetzner-1.ts.net",
  puerto: 22,
  usuario: "vicagr",
  credencialId: "cred1",
  hostKeyTipo: "ssh-ed25519",
  hostKeyClave: ED25519,
  ultimoContactoEn: null,
  ultimoError: null,
  dockerVersion: null,
  creadoEn: new Date(),
  actualizadoEn: new Date(),
};

const alta = {
  nombre: "hetzner-1",
  host: "hetzner-1.ts.net",
  puerto: 22,
  usuario: "vicagr",
  credencialId: "cred1",
  hostKey: { tipo: "ssh-ed25519", clave: ED25519 },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.credencial.findUnique).mockResolvedValue({
    id: "cred1",
  } as never);
});

describe("servidores.listar", () => {
  it("devuelve los servidores con la huella de su host key y el nombre de la credencial", async () => {
    vi.mocked(prisma.servidor.findMany).mockResolvedValue([
      { ...servidorBase, credencial: { nombre: "Panel → VPS" } },
    ] as never);

    const [s] = await caller.listar();

    expect(s).toMatchObject({
      id: "s1",
      nombre: "hetzner-1",
      huella: HUELLA,
      credencialNombre: "Panel → VPS",
    });
    expect(s).not.toHaveProperty("hostKeyClave");
    expect(prisma.servidor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { nombre: "asc" } }),
    );
  });

  it("da las métricas de la última lectura y null si no hay o no se entienden", async () => {
    const metricas = {
      cpu: 12.5,
      ram: { usado: 1, total: 4, unidad: "GB" },
      disco: { usado: 11.2, total: 37.3, unidad: "GB" },
    };
    vi.mocked(prisma.servidor.findMany).mockResolvedValue([
      { ...servidorBase, metricas, credencial: { nombre: "a" } },
      {
        ...servidorBase,
        id: "s2",
        metricas: null,
        credencial: { nombre: "a" },
      },
      {
        ...servidorBase,
        id: "s3",
        metricas: { cpu: "mucho" },
        credencial: { nombre: "a" },
      },
    ] as never);

    const [a, b, c] = await caller.listar();

    expect(a.metricas).toEqual(metricas);
    expect(b.metricas).toBeNull();
    expect(c.metricas).toBeNull();
  });
});

describe("servidores.escanear", () => {
  it("devuelve las host keys con su huella para que el usuario las compare", async () => {
    vi.mocked(escanearHostKeys).mockResolvedValue([
      { tipo: "ssh-ed25519", clave: ED25519, huella: HUELLA },
    ]);

    expect(await caller.escanear({ host: "vps.ts.net", puerto: 22 })).toEqual([
      { tipo: "ssh-ed25519", clave: ED25519, huella: HUELLA },
    ]);
    expect(escanearHostKeys).toHaveBeenCalledWith({
      host: "vps.ts.net",
      puerto: 22,
    });
  });

  it("explica que no responde si no llega ninguna host key", async () => {
    vi.mocked(escanearHostKeys).mockResolvedValue([]);

    await expect(
      caller.escanear({ host: "vps.ts.net", puerto: 22 }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("No responde"),
    });
  });

  it("rechaza un host que añadiría opciones a ssh", async () => {
    await expect(
      caller.escanear({ host: "-oProxyCommand=x", puerto: 22 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(escanearHostKeys).not.toHaveBeenCalled();
  });
});

describe("servidores.crear", () => {
  it("guarda el servidor con la host key aceptada", async () => {
    vi.mocked(prisma.servidor.create).mockResolvedValue(servidorBase as never);

    await caller.crear(alta);

    expect(prisma.servidor.create).toHaveBeenCalledWith({
      data: {
        nombre: "hetzner-1",
        host: "hetzner-1.ts.net",
        puerto: 22,
        usuario: "vicagr",
        credencialId: "cred1",
        hostKeyTipo: "ssh-ed25519",
        hostKeyClave: ED25519,
      },
      select: { id: true },
    });
  });

  it("rechaza una host key de un tipo que no conoce", async () => {
    await expect(
      caller.crear({ ...alta, hostKey: { tipo: "ssh-dss", clave: "AAAA" } }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("rechaza una credencial que no existe", async () => {
    vi.mocked(prisma.credencial.findUnique).mockResolvedValue(null);

    await expect(caller.crear(alta)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Credencial no encontrada",
    });
  });

  it("lanza CONFLICT si el nombre ya existe", async () => {
    vi.mocked(prisma.servidor.create).mockRejectedValue({ code: "P2002" });

    await expect(caller.crear(alta)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("relanza otros errores", async () => {
    vi.mocked(prisma.servidor.create).mockRejectedValue(new Error("BD caída"));

    await expect(caller.crear(alta)).rejects.toThrow("BD caída");
  });
});

describe("servidores.editar", () => {
  const datos = {
    nombre: alta.nombre,
    host: alta.host,
    puerto: alta.puerto,
    usuario: alta.usuario,
    credencialId: alta.credencialId,
  };

  it("guarda los cambios y cierra la conexión abierta con los datos anteriores", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(
      servidorBase as never,
    );
    vi.mocked(prisma.servidor.update).mockResolvedValue(servidorBase as never);

    await caller.editar({ id: "s1", ...datos, usuario: "deploy" });

    expect(prisma.servidor.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: expect.objectContaining({ usuario: "deploy" }),
      select: { id: true },
    });
    expect(cerrarConexion).toHaveBeenCalledWith("s1");
  });

  it("exige aceptar de nuevo la host key si cambia el host o el puerto", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(
      servidorBase as never,
    );

    await expect(
      caller.editar({ id: "s1", ...datos, host: "otro.ts.net" }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("host key"),
    });
    expect(prisma.servidor.update).not.toHaveBeenCalled();
  });

  it("con el host nuevo guarda también su host key", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(
      servidorBase as never,
    );
    vi.mocked(prisma.servidor.update).mockResolvedValue(servidorBase as never);

    await caller.editar({
      id: "s1",
      ...datos,
      puerto: 2222,
      hostKey: { tipo: "ssh-ed25519", clave: ED25519 },
    });

    expect(prisma.servidor.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          puerto: 2222,
          hostKeyTipo: "ssh-ed25519",
          hostKeyClave: ED25519,
        }),
      }),
    );
  });

  it("rechaza una credencial que no existe", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(
      servidorBase as never,
    );
    vi.mocked(prisma.credencial.findUnique).mockResolvedValue(null);

    await expect(caller.editar({ id: "s1", ...datos })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("lanza NOT_FOUND si no existe", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(null);

    await expect(caller.editar({ id: "nada", ...datos })).rejects.toMatchObject(
      { code: "NOT_FOUND" },
    );
  });

  it("lanza CONFLICT si el nombre nuevo ya existe", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(
      servidorBase as never,
    );
    vi.mocked(prisma.servidor.update).mockRejectedValue({ code: "P2002" });

    await expect(
      caller.editar({ id: "s1", ...datos, nombre: "otro" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("servidores.aceptarHostKey", () => {
  it("sustituye la host key y cierra la conexión maestra", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(
      servidorBase as never,
    );
    vi.mocked(prisma.servidor.update).mockResolvedValue(servidorBase as never);

    await caller.aceptarHostKey({
      id: "s1",
      hostKey: { tipo: "ecdsa-sha2-nistp256", clave: "AAAAE2VjZHNh" },
    });

    expect(prisma.servidor.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: {
        hostKeyTipo: "ecdsa-sha2-nistp256",
        hostKeyClave: "AAAAE2VjZHNh",
      },
      select: { id: true },
    });
    expect(cerrarConexion).toHaveBeenCalledWith("s1");
  });
});

const conClave = {
  ...servidorBase,
  credencial: {
    clavePublica: "ssh-ed25519 AAAA panel",
    clavePrivadaCifrada: "c",
    iv: "i",
    authTag: "t",
  },
};
const remoto = (p: unknown) => p;

describe("servidores.probar", () => {
  beforeEach(() => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(conClave as never);
    vi.mocked(prisma.servidor.update).mockResolvedValue(servidorBase as never);
    vi.mocked(conectarServidor).mockResolvedValue(remoto as never);
  });

  it("conecta con el servidor y guarda el contacto y la versión de Docker", async () => {
    vi.mocked(probarConexion).mockResolvedValue({
      ok: true,
      dockerVersion: "29.1.3",
    });

    expect(await caller.probar({ id: "s1" })).toEqual({
      ok: true,
      dockerVersion: "29.1.3",
    });
    expect(conectarServidor).toHaveBeenCalledWith(conClave);
    expect(probarConexion).toHaveBeenCalledWith(
      conClave,
      remoto,
      ejecutarConResultado,
    );
    expect(prisma.servidor.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: {
        ultimoContactoEn: expect.any(Date),
        ultimoError: null,
        dockerVersion: "29.1.3",
      },
    });
    expect(cerrarConexion).not.toHaveBeenCalled();
  });

  it("si falla guarda el motivo y lo devuelve", async () => {
    vi.mocked(probarConexion).mockResolvedValue({
      ok: false,
      paso: "conexion",
      error: "autenticacion",
      mensaje: "Clave rechazada para el usuario vicagr",
    });

    const r = await caller.probar({ id: "s1" });

    expect(r).toMatchObject({ ok: false, error: "autenticacion" });
    expect(prisma.servidor.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: { ultimoError: "Clave rechazada para el usuario vicagr" },
    });
  });

  it("si no puede ni preparar SSH lo devuelve como fallo de conexión", async () => {
    vi.mocked(conectarServidor).mockRejectedValueOnce(
      new Error("ssh-agent no arrancó"),
    );

    const r = await caller.probar({ id: "s1" });

    expect(r).toEqual({
      ok: false,
      paso: "conexion",
      error: "otro",
      mensaje: "No se pudo preparar SSH en el Panel: ssh-agent no arrancó",
    });
    expect(probarConexion).not.toHaveBeenCalled();
  });

  it("lanza NOT_FOUND si no existe", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(null);

    await expect(caller.probar({ id: "nada" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("servidores.reconectar", () => {
  it("cierra la conexión maestra antes de volver a probar", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(conClave as never);
    vi.mocked(conectarServidor).mockResolvedValue(remoto as never);
    vi.mocked(probarConexion).mockResolvedValue({
      ok: true,
      dockerVersion: "29.1.3",
    });

    expect(await caller.reconectar({ id: "s1" })).toMatchObject({ ok: true });
    expect(vi.mocked(cerrarConexion).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(conectarServidor).mock.invocationCallOrder[0],
    );
  });
});

describe("servidores.preparar", () => {
  beforeEach(() => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(conClave as never);
    vi.mocked(conectarServidor).mockResolvedValue(remoto as never);
    vi.mocked(imagenTraefikLocal).mockResolvedValue("traefik:v3.7.15");
  });

  it("prepara con la imagen del Traefik del Panel y su Proxy, y guarda la fecha", async () => {
    vi.mocked(prepararServidor).mockResolvedValue({ ok: true });

    expect(await caller.preparar({ id: "s1" })).toEqual({ ok: true });
    expect(prepararServidor).toHaveBeenCalledWith(
      conClave,
      remoto,
      ejecutarConResultado,
      {
        panelId: "id(abab)",
        imagenTraefik: "traefik:v3.7.15",
        config: { logNivel: "ERROR" },
        opciones: {
          acmeStorage: "/letsencrypt/acme.json",
          tokenCloudflare: false,
        },
        tokenCloudflare: null,
      },
    );
    expect(prisma.servidor.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: { preparadoEn: expect.any(Date) },
    });
  });

  it("si falla devuelve el motivo y no guarda la fecha", async () => {
    vi.mocked(prepararServidor).mockResolvedValue({
      ok: false,
      mensaje: "Este servidor lo gestiona otro Panel",
    });

    expect(await caller.preparar({ id: "s1" })).toMatchObject({ ok: false });
    expect(prisma.servidor.update).not.toHaveBeenCalled();
  });

  it("sin el Traefik del Panel no sabe qué versión poner", async () => {
    vi.mocked(imagenTraefikLocal).mockResolvedValue(null);

    expect(await caller.preparar({ id: "s1" })).toEqual({
      ok: false,
      mensaje:
        "No se encuentra el Traefik del Panel: el del servidor usa su misma versión.",
    });
    expect(prepararServidor).not.toHaveBeenCalled();
  });

  it("si no puede preparar SSH lo dice", async () => {
    vi.mocked(conectarServidor).mockRejectedValueOnce(new Error("sin agente"));

    expect(await caller.preparar({ id: "s1" })).toEqual({
      ok: false,
      mensaje: "No se pudo preparar SSH en el Panel: sin agente",
    });
  });

  it("lanza NOT_FOUND si no existe", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(null);

    await expect(caller.preparar({ id: "nada" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("servidores.eliminar", () => {
  it("borra el servidor y cierra su conexión", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(
      servidorBase as never,
    );
    vi.mocked(prisma.servidor.delete).mockResolvedValue(servidorBase as never);

    await caller.eliminar({ id: "s1" });

    expect(prisma.servidor.delete).toHaveBeenCalledWith({
      where: { id: "s1" },
    });
    expect(cerrarConexion).toHaveBeenCalledWith("s1");
  });

  it("no lo borra mientras tenga Proyectos", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(
      servidorBase as never,
    );
    vi.mocked(prisma.proyecto.count).mockResolvedValueOnce(2);

    await expect(caller.eliminar({ id: "s1" })).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/2 Proyectos/),
    });
    expect(prisma.proyecto.count).toHaveBeenCalledWith({
      where: { servidorId: "s1" },
    });
    expect(prisma.servidor.delete).not.toHaveBeenCalled();
  });

  it("con un solo Proyecto lo dice en singular", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(
      servidorBase as never,
    );
    vi.mocked(prisma.proyecto.count).mockResolvedValueOnce(1);

    await expect(caller.eliminar({ id: "s1" })).rejects.toMatchObject({
      message: expect.stringMatching(/^Tiene 1 Proyecto:/),
    });
  });

  it("lanza NOT_FOUND si no existe", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(null);

    await expect(caller.eliminar({ id: "nada" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
