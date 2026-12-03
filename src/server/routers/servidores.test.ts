import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));

vi.mock("@/lib/crypto", () => ({
  descifrar: vi.fn().mockReturnValue("clave-privada-plana"),
}));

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
  },
}));

vi.mock("@/lib/docker/ssh", () => ({
  escanearHostKeys: vi.fn(),
  prepararSsh: vi.fn().mockResolvedValue("/tmp/vicagr-ssh/srv-s1.config"),
  cerrarConexion: vi.fn().mockResolvedValue(undefined),
  ejecutarConResultado: vi.fn(),
  remotoDe: vi.fn().mockReturnValue((p: unknown) => p),
}));

vi.mock("@/lib/servidores/probar", () => ({ probarConexion: vi.fn() }));

import { prisma } from "@/lib/prisma";
import {
  cerrarConexion,
  escanearHostKeys,
  prepararSsh,
} from "@/lib/docker/ssh";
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

describe("servidores.probar", () => {
  beforeEach(() => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue({
      ...servidorBase,
      credencial: {
        clavePublica: "ssh-ed25519 AAAA panel",
        clavePrivadaCifrada: "c",
        iv: "i",
        authTag: "t",
      },
    } as never);
    vi.mocked(prisma.servidor.update).mockResolvedValue(servidorBase as never);
  });

  it("prepara SSH con la clave descifrada y guarda el contacto y la versión de Docker", async () => {
    vi.mocked(probarConexion).mockResolvedValue({
      ok: true,
      dockerVersion: "29.1.3",
    });

    expect(await caller.probar({ id: "s1" })).toEqual({
      ok: true,
      dockerVersion: "29.1.3",
    });
    expect(prepararSsh).toHaveBeenCalledWith({
      id: "s1",
      host: "hetzner-1.ts.net",
      puerto: 22,
      usuario: "vicagr",
      hostKey: { tipo: "ssh-ed25519", clave: ED25519 },
      clavePublica: "ssh-ed25519 AAAA panel",
      clavePrivada: "clave-privada-plana",
    });
    expect(prisma.servidor.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: {
        ultimoContactoEn: expect.any(Date),
        ultimoError: null,
        dockerVersion: "29.1.3",
      },
    });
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
    vi.mocked(prepararSsh).mockRejectedValueOnce(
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

  it("lanza NOT_FOUND si no existe", async () => {
    vi.mocked(prisma.servidor.findUnique).mockResolvedValue(null);

    await expect(caller.eliminar({ id: "nada" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
