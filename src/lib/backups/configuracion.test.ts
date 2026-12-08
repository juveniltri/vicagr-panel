import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFindUnique, mockEjecutarFs } = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
  mockEjecutarFs: {
    writeFile: vi.fn(),
    rm: vi.fn(),
    mkdir: vi.fn(),
    mkdtemp: vi.fn(),
    stat: vi.fn(),
    lstat: vi.fn(),
    chmod: vi.fn(),
    readdir: vi.fn(),
  },
}));
vi.mock("@/env", () => ({
  env: {
    REPOS_DIR: "/var/vicagr/repos",
    BACKUPS_LOCAL_DIR: "/var/vicagr/backups",
    ENCRYPTION_KEY: "0".repeat(64),
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { configuracionBackup: { findUnique: mockFindUnique } },
}));
vi.mock("@/lib/crypto", () => ({ descifrar: (v: string) => `claro(${v})` }));
vi.mock("node:fs/promises", () => mockEjecutarFs);

import {
  abrirRepositorioAlGrupo,
  BackupsNoConfigurados,
  cargarConfigResuelta,
  conRestic,
  RUTAS_BACKUP,
} from "./configuracion";

const base = {
  habilitado: true,
  hora: 3,
  claveCifrada: "k",
  claveIv: "i",
  claveTag: "t",
  claveConfirmadaEn: new Date(),
  repositorioInicializadoEn: new Date(),
  retencionDiarias: 7,
  retencionSemanales: 4,
  retencionMensuales: 6,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockEjecutarFs.mkdtemp.mockResolvedValue("/tmp/vicagr-ssh-1");
  mockEjecutarFs.stat.mockRejectedValue(new Error("ENOENT"));
});

describe("abrirRepositorioAlGrupo", () => {
  const fs = mockEjecutarFs;
  const carpeta = (mode: number) => ({
    mode: 0o40000 | mode,
    isDirectory: () => true,
    isSymbolicLink: () => false,
  });
  const fichero = (mode: number) => ({
    mode: 0o100000 | mode,
    isDirectory: () => false,
    isSymbolicLink: () => false,
  });

  it("si config ya es del grupo, no toca nada", async () => {
    fs.stat.mockResolvedValue(fichero(0o440));
    await abrirRepositorioAlGrupo("/b/restic");
    expect(fs.stat).toHaveBeenCalledWith("/b/restic/config");
    expect(fs.chmod).not.toHaveBeenCalled();
  });

  it("sin repositorio todavía no hace nada", async () => {
    await abrirRepositorioAlGrupo("/b/restic");
    expect(fs.chmod).not.toHaveBeenCalled();
  });

  it("da lectura al grupo a todo, sin escritura ni enlaces, y config al final", async () => {
    fs.stat.mockResolvedValue(fichero(0o400));
    const arbol: Record<string, ReturnType<typeof carpeta>> = {
      "/b/restic": carpeta(0o700),
      "/b/restic/data": carpeta(0o700),
      "/b/restic/data/ab": fichero(0o400),
      "/b/restic/keys": carpeta(0o700),
      "/b/restic/enlace": {
        mode: 0o120777,
        isDirectory: () => false,
        isSymbolicLink: () => true,
      },
    };
    fs.lstat.mockImplementation(async (r: string) => arbol[r]);
    fs.readdir.mockImplementation(
      async (r: string) =>
        ({
          "/b/restic": ["config", "data", "keys", "enlace"],
          "/b/restic/data": ["ab"],
          "/b/restic/keys": [],
        })[r],
    );

    await abrirRepositorioAlGrupo("/b/restic");

    expect(fs.chmod.mock.calls).toEqual([
      ["/b/restic", 0o750],
      ["/b/restic/data", 0o750],
      ["/b/restic/data/ab", 0o440],
      ["/b/restic/keys", 0o750],
      ["/b/restic/config", 0o440],
    ]);
  });

  it("conRestic lo hace con destino local y no con los demás", async () => {
    fs.stat.mockResolvedValue(fichero(0o440));
    await conRestic(
      { clave: "c", destino: { tipo: "local", ruta: "/var/vicagr/backups" } },
      undefined,
      async () => undefined,
    );
    expect(fs.stat).toHaveBeenCalledWith("/var/vicagr/backups/restic/config");
    fs.stat.mockClear();
    await conRestic(
      {
        clave: "c",
        destino: {
          tipo: "s3",
          endpoint: "https://s3.x",
          bucket: "b",
          region: null,
          prefijo: null,
          accessKeyId: "a",
          secretKey: "s",
        },
      },
      undefined,
      async () => undefined,
    );
    expect(fs.stat).not.toHaveBeenCalled();
  });
});

describe("cargarConfigResuelta", () => {
  it("local: la ruta fija del entorno, sin credenciales", async () => {
    mockFindUnique.mockResolvedValue({ ...base, tipoDestino: "local" });
    expect(await cargarConfigResuelta()).toEqual({
      clave: "claro(k)",
      retencion: { diarias: 7, semanales: 4, mensuales: 6 },
      destino: { tipo: "local", ruta: "/var/vicagr/backups" },
    });
  });

  it("S3: descifra la secret key y la clave", async () => {
    mockFindUnique.mockResolvedValue({
      ...base,
      tipoDestino: "s3",
      s3Endpoint: "https://s3.x",
      s3Bucket: "b",
      s3Region: null,
      s3Prefijo: "p",
      s3AccessKeyId: "AK",
      s3SecretKeyCifrada: "sk",
      s3SecretKeyIv: "i",
      s3SecretKeyTag: "t",
    });
    expect(await cargarConfigResuelta()).toEqual({
      clave: "claro(k)",
      retencion: { diarias: 7, semanales: 4, mensuales: 6 },
      destino: {
        tipo: "s3",
        endpoint: "https://s3.x",
        bucket: "b",
        region: null,
        prefijo: "p",
        accessKeyId: "AK",
        secretKey: "claro(sk)",
      },
    });
  });

  it("SFTP: descifra la clave privada de la credencial", async () => {
    mockFindUnique.mockResolvedValue({
      ...base,
      tipoDestino: "sftp",
      sftpHost: "h",
      sftpPuerto: 22,
      sftpUsuario: "u",
      sftpRuta: "/r",
      sftpCredencial: { clavePrivadaCifrada: "pk", iv: "i", authTag: "t" },
    });
    const c = await cargarConfigResuelta();
    expect(c.destino).toEqual({
      tipo: "sftp",
      host: "h",
      puerto: 22,
      usuario: "u",
      ruta: "/r",
      clavePrivada: "claro(pk)",
    });
  });

  it.each([
    ["sin fila", null],
    ["sin destino", { ...base, tipoDestino: null }],
    ["sin clave", { ...base, tipoDestino: "s3", claveCifrada: null }],
    ["S3 incompleto", { ...base, tipoDestino: "s3", s3Endpoint: null }],
    [
      "SFTP sin credencial",
      {
        ...base,
        tipoDestino: "sftp",
        sftpHost: "h",
        sftpUsuario: "u",
        sftpRuta: "/r",
        sftpCredencial: null,
      },
    ],
  ])("lanza BackupsNoConfigurados: %s", async (_, fila) => {
    mockFindUnique.mockResolvedValue(fila);
    await expect(cargarConfigResuelta()).rejects.toBeInstanceOf(
      BackupsNoConfigurados,
    );
  });
});

describe("conRestic", () => {
  it("SFTP: escribe la clave normalizada con permisos 600 y la borra aunque falle", async () => {
    const config = {
      clave: "c",
      destino: {
        tipo: "sftp" as const,
        host: "h",
        puerto: 22,
        usuario: "u",
        ruta: "/r",
        clavePrivada: "KEY\r\n",
      },
    };
    await expect(
      conRestic(config, undefined, async () => {
        throw new Error("fallo");
      }),
    ).rejects.toThrow("fallo");
    expect(mockEjecutarFs.writeFile).toHaveBeenCalledWith(
      "/tmp/vicagr-ssh-1/clave",
      "KEY\n",
      { mode: 0o600 },
    );
    expect(mockEjecutarFs.rm).toHaveBeenCalledWith("/tmp/vicagr-ssh-1", {
      recursive: true,
      force: true,
    });
  });

  it("S3: no escribe ninguna clave y pasa el entorno a la función", async () => {
    const config = {
      clave: "c",
      destino: {
        tipo: "s3" as const,
        endpoint: "https://s3.x",
        bucket: "b",
        region: null,
        prefijo: null,
        accessKeyId: "a",
        secretKey: "s",
      },
    };
    const r = await conRestic(
      config,
      undefined,
      async (restic) => restic.env.RESTIC_CACHE_DIR,
    );
    expect(r).toBe(RUTAS_BACKUP.cacheDir);
    expect(mockEjecutarFs.writeFile).not.toHaveBeenCalled();
    expect(mockEjecutarFs.mkdir).toHaveBeenCalledWith(RUTAS_BACKUP.base, {
      recursive: true,
    });
  });
});
