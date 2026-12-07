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

const {
  mockFindUnique,
  mockUpsert,
  mockCifrar,
  mockDeployFindUnique,
  mockDeployUpsert,
} = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
  mockUpsert: vi.fn(),
  mockCifrar: vi.fn(),
  mockDeployFindUnique: vi.fn(),
  mockDeployUpsert: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    configuracionNotificacion: {
      findUnique: mockFindUnique,
      upsert: mockUpsert,
    },
    configuracionDeploy: {
      findUnique: mockDeployFindUnique,
      upsert: mockDeployUpsert,
    },
  },
}));

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));

vi.mock("@/lib/crypto", () => ({
  cifrar: mockCifrar,
}));

// Necesitamos también mockear los módulos que proyectos y otros routers importan
// para que _app.ts compile sin fallos de env vars en test
vi.mock("@/lib/docker/proyectos", () => ({
  iniciarProyecto: vi.fn(),
  detenerProyecto: vi.fn(),
  restartProyecto: vi.fn(),
  DockerError: class DockerError extends Error {},
}));
vi.mock("@/lib/traefik/config", () => ({
  generarConfigTraefik: vi.fn(),
  escribirConfigTraefik: vi.fn(),
  eliminarConfigTraefik: vi.fn(),
}));
vi.mock("@/lib/docker/deploy", () => ({
  deployProyecto: vi.fn(),
}));
vi.mock("@/lib/docker/networks", () => ({
  asegurarRedCliente: vi.fn(),
  eliminarRedCliente: vi.fn(),
}));
vi.mock("@/lib/docker/traefik", () => ({
  conectarTraefikARed: vi.fn(),
  desconectarTraefikDeRed: vi.fn(),
}));
vi.mock("@/lib/ssl/acme", () => ({ leerCertificados: vi.fn() }));
vi.mock("@/lib/notificaciones", () => ({
  enviarNotificacion: vi.fn(),
  enviarEmailDePrueba: vi.fn(),
}));
vi.mock("@/lib/docker/deploys", () => ({
  ejecutarDeploy: vi.fn(),
}));

import { auth } from "@/lib/auth";
import { enviarEmailDePrueba } from "@/lib/notificaciones";
import { createCallerFactory, createContext } from "@/server/trpc";
import { appRouter } from "@/server/routers/_app";

const createCaller = createCallerFactory(appRouter);

const mockSession = {
  user: { id: "u1", email: "admin@vicagr.local", name: "Admin" },
  expires: "2099-01-01",
};

const configBD = {
  id: "default",
  webhookHabilitado: true,
  webhookUrl: "https://hooks.ejemplo.com",
  emailHabilitado: false,
  emailSmtpHost: null,
  emailSmtpPort: null,
  emailSmtpUser: null,
  emailSmtpPass: "enc-pass",
  emailSmtpPassIv: "iv",
  emailSmtpPassTag: "tag",
  emailRemitente: null,
  emailDestinatario: null,
  telegramHabilitado: false,
  telegramBotTokenCifrado: null,
  telegramBotTokenIv: null,
  telegramBotTokenTag: null,
  telegramChatId: null,
};

describe("configuracion.obtener", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("devuelve la config sin emailSmtpPass en claro", async () => {
    mockFindUnique.mockResolvedValue(configBD);

    const ctx = await createContext();
    const result = await createCaller(ctx).configuracion.obtener();

    expect(result).not.toBeNull();
    expect((result as { emailSmtpPass: unknown }).emailSmtpPass).toBeNull();
    expect((result as { webhookUrl: unknown }).webhookUrl).toBe(
      "https://hooks.ejemplo.com",
    );
  });

  it("devuelve el estado del último envío de cada canal", async () => {
    const enviadoEn = new Date("2026-10-12T22:00:00Z");
    mockFindUnique.mockResolvedValue({
      ...configBD,
      emailUltimoEnvioEn: enviadoEn,
      emailUltimoError: "connect ETIMEDOUT",
      telegramUltimoEnvioEn: null,
      telegramUltimoError: null,
      webhookUltimoEnvioEn: enviadoEn,
      webhookUltimoError: null,
    });

    const ctx = await createContext();
    const result = await createCaller(ctx).configuracion.obtener();

    expect(result?.estadoCanales).toEqual({
      email: { ultimoEnvioEn: enviadoEn, ultimoError: "connect ETIMEDOUT" },
      telegram: { ultimoEnvioEn: null, ultimoError: null },
      webhook: { ultimoEnvioEn: enviadoEn, ultimoError: null },
    });
  });

  it("devuelve null si no hay config en BD", async () => {
    mockFindUnique.mockResolvedValue(null);

    const ctx = await createContext();
    const result = await createCaller(ctx).configuracion.obtener();

    expect(result).toBeNull();
  });

  it("requiere autenticación", async () => {
    vi.mocked(auth).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).configuracion.obtener(),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("configuracion.guardar — webhook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    mockUpsert.mockResolvedValue(configBD);
  });

  it("hace upsert con los campos webhook correctos", async () => {
    const ctx = await createContext();
    await createCaller(ctx).configuracion.guardar({
      webhook: { habilitado: true, url: "https://hooks.nuevo.com" },
    });

    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "default" },
        update: expect.objectContaining({
          webhookHabilitado: true,
          webhookUrl: "https://hooks.nuevo.com",
        }),
      }),
    );
  });

  it("no toca campos de email ni telegram al guardar solo webhook", async () => {
    const ctx = await createContext();
    await createCaller(ctx).configuracion.guardar({
      webhook: { habilitado: false, url: undefined },
    });

    const updateArg = mockUpsert.mock.calls[0][0] as {
      update: Record<string, unknown>;
    };
    expect(Object.keys(updateArg.update)).not.toContain("emailHabilitado");
    expect(Object.keys(updateArg.update)).not.toContain("telegramHabilitado");
  });
});

describe("configuracion.guardar — email", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    mockUpsert.mockResolvedValue(configBD);
    mockCifrar.mockReturnValue({
      valorCifrado: "enc",
      iv: "iv123",
      authTag: "tag123",
    });
  });

  it("cifra la contraseña SMTP antes de guardar", async () => {
    const ctx = await createContext();
    await createCaller(ctx).configuracion.guardar({
      email: {
        habilitado: true,
        smtpHost: "smtp.ejemplo.com",
        smtpPort: 587,
        smtpUser: "user@ejemplo.com",
        smtpPass: "mysecretpass",
        remitente: "panel@example.com",
        destinatario: "admin@cliente.com",
      },
    });

    expect(mockCifrar).toHaveBeenCalledWith("mysecretpass");
    const updateArg = mockUpsert.mock.calls[0][0] as {
      update: Record<string, unknown>;
    };
    expect(updateArg.update.emailSmtpPass).toBe("enc");
    expect(updateArg.update.emailSmtpPassIv).toBe("iv123");
    expect(updateArg.update.emailSmtpPassTag).toBe("tag123");
  });

  it("no cifra si smtpPass no viene en el input", async () => {
    const ctx = await createContext();
    await createCaller(ctx).configuracion.guardar({
      email: {
        habilitado: true,
        smtpHost: "smtp.ejemplo.com",
        // smtpPass ausente
      },
    });

    expect(mockCifrar).not.toHaveBeenCalled();
    const updateArg = mockUpsert.mock.calls[0][0] as {
      update: Record<string, unknown>;
    };
    expect(Object.keys(updateArg.update)).not.toContain("emailSmtpPass");
  });

  it("guarda null en campos email opcionales cuando no vienen", async () => {
    const ctx = await createContext();
    await createCaller(ctx).configuracion.guardar({
      email: { habilitado: false },
    });

    const updateArg = mockUpsert.mock.calls[0][0] as {
      update: Record<string, unknown>;
    };
    expect(updateArg.update.emailSmtpHost).toBeNull();
    expect(updateArg.update.emailSmtpPort).toBeNull();
    expect(updateArg.update.emailSmtpUser).toBeNull();
    expect(updateArg.update.emailRemitente).toBeNull();
    expect(updateArg.update.emailDestinatario).toBeNull();
  });
});

describe("configuracion.guardar — telegram", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    mockUpsert.mockResolvedValue(configBD);
    mockCifrar.mockReturnValue({
      valorCifrado: "enc-token",
      iv: "iv-tok",
      authTag: "tag-tok",
    });
  });

  it("cifra el botToken antes de guardarlo", async () => {
    const ctx = await createContext();
    await createCaller(ctx).configuracion.guardar({
      telegram: {
        habilitado: true,
        botToken: "bot-token-xyz",
        chatId: "chat-123",
      },
    });

    expect(mockCifrar).toHaveBeenCalledWith("bot-token-xyz");
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          telegramHabilitado: true,
          telegramBotTokenCifrado: "enc-token",
          telegramBotTokenIv: "iv-tok",
          telegramBotTokenTag: "tag-tok",
          telegramChatId: "chat-123",
        }),
      }),
    );
  });

  it("no toca el token cifrado cuando botToken no viene", async () => {
    const ctx = await createContext();
    await createCaller(ctx).configuracion.guardar({
      telegram: { habilitado: false },
    });

    const updateArg = mockUpsert.mock.calls[0][0] as {
      update: Record<string, unknown>;
    };
    expect(mockCifrar).not.toHaveBeenCalled();
    expect(Object.keys(updateArg.update)).not.toContain(
      "telegramBotTokenCifrado",
    );
    expect(updateArg.update.telegramChatId).toBeNull();
  });
});

describe("configuracion.probarEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  it("devuelve el resultado del envío de prueba", async () => {
    vi.mocked(enviarEmailDePrueba).mockResolvedValue({
      ok: false,
      error: "connect ETIMEDOUT",
    });

    const ctx = await createContext();
    const result = await createCaller(ctx).configuracion.probarEmail();

    expect(result).toEqual({ ok: false, error: "connect ETIMEDOUT" });
  });

  it("requiere autenticación", async () => {
    vi.mocked(auth).mockResolvedValue(null);

    const ctx = await createContext();
    await expect(
      createCaller(ctx).configuracion.probarEmail(),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(enviarEmailDePrueba).not.toHaveBeenCalled();
  });
});

describe("configuracion — deploys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
  });

  async function caller() {
    return createCaller(await createContext()).configuracion;
  }

  it("obtenerDeploys devuelve 30 minutos de timeout y sondeo cada 2 si no hay nada guardado", async () => {
    mockDeployFindUnique.mockResolvedValue(null);
    expect(await (await caller()).obtenerDeploys()).toEqual({
      timeoutMinutos: 30,
      sondeoMinutos: 2,
    });
  });

  it("obtenerDeploys devuelve el timeout guardado", async () => {
    mockDeployFindUnique.mockResolvedValue({
      id: "default",
      timeoutMinutos: 90,
      sondeoMinutos: 0,
    });
    expect(await (await caller()).obtenerDeploys()).toEqual({
      timeoutMinutos: 90,
      sondeoMinutos: 0,
    });
  });

  it("guardarDeploys guarda el timeout y el sondeo", async () => {
    await (
      await caller()
    ).guardarDeploys({
      timeoutMinutos: 45,
      sondeoMinutos: 5,
    });
    expect(mockDeployUpsert).toHaveBeenCalledWith({
      where: { id: "default" },
      create: { id: "default", timeoutMinutos: 45, sondeoMinutos: 5 },
      update: { timeoutMinutos: 45, sondeoMinutos: 5 },
    });
  });

  it("guardarDeploys acepta 0 para desactivar el timeout y el sondeo", async () => {
    await (
      await caller()
    ).guardarDeploys({
      timeoutMinutos: 0,
      sondeoMinutos: 0,
    });
    expect(mockDeployUpsert).toHaveBeenCalled();
  });

  it.each([1, 4, 181, 12.5, -5])(
    "guardarDeploys rechaza %s minutos de timeout",
    async (timeoutMinutos) => {
      await expect(
        (await caller()).guardarDeploys({ timeoutMinutos, sondeoMinutos: 2 }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mockDeployUpsert).not.toHaveBeenCalled();
    },
  );

  it.each([61, 1.5, -1])(
    "guardarDeploys rechaza un sondeo cada %s minutos",
    async (sondeoMinutos) => {
      await expect(
        (await caller()).guardarDeploys({ timeoutMinutos: 30, sondeoMinutos }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mockDeployUpsert).not.toHaveBeenCalled();
    },
  );
});
