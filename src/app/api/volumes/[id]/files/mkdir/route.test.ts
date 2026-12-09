import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/env", () => ({ env: { REPOS_DIR: "/repos" } }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: { volumen: { findUnique: vi.fn() } },
}));
vi.mock("node:fs/promises", () => ({
  lstat: vi.fn(async () => ({ isSymbolicLink: () => false })),
}));
vi.mock("@/lib/volumenes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/volumenes")>()),
  crearCarpetaEnVolumen: vi.fn(),
  crearCarpetaRemota: vi.fn(),
  rutaHostVolumen: vi
    .fn()
    .mockReturnValue("/repos/cliente/proyecto/volumes/galeria"),
}));

const DESTINO_REMOTO = vi.hoisted(() => ({
  servidorId: "srv-1",
  reposDir: "/remoto/repos",
}));
vi.mock("@/lib/docker/destinoRemoto", () => ({
  destinoDe: vi.fn(async () => DESTINO_REMOTO),
}));

import { auth } from "@/lib/auth";
import { destinoDe } from "@/lib/docker/destinoRemoto";
import { prisma } from "@/lib/prisma";
import {
  crearCarpetaEnVolumen,
  crearCarpetaRemota,
  YaExiste,
} from "@/lib/volumenes";
import { POST } from "./route";

const mockSession = {
  user: { id: "u1", email: "admin@vicagr.local" },
  expires: "2099-01-01",
};

const mockVolumen = {
  id: "v1",
  nombre: "galeria",
  proyecto: { nombre: "web-app", cliente: { slug: "cliente-uno" } },
};

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/volumes/v1/files/mkdir", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

describe("POST /api/volumes/[id]/files/mkdir", () => {
  beforeEach(() => vi.clearAllMocks());

  it("devuelve 401 sin sesión", async () => {
    vi.mocked(auth).mockResolvedValue(null);
    const res = await POST(makeRequest({ path: "", nombre: "nueva" }), {
      params: Promise.resolve({ id: "v1" }),
    });
    expect(res.status).toBe(401);
  });

  it("devuelve 404 si el volumen no existe", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.volumen.findUnique).mockResolvedValue(null);
    const res = await POST(makeRequest({ path: "", nombre: "nueva" }), {
      params: Promise.resolve({ id: "v1" }),
    });
    expect(res.status).toBe(404);
  });

  it("devuelve 400 si el body es inválido", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.volumen.findUnique).mockResolvedValue(
      mockVolumen as never,
    );
    const res = await POST(makeRequest({ nombre: "" }), {
      params: Promise.resolve({ id: "v1" }),
    });
    expect(res.status).toBe(400);
  });

  it("devuelve 400 si el path resultante es inválido (traversal)", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.volumen.findUnique).mockResolvedValue(
      mockVolumen as never,
    );
    const res = await POST(makeRequest({ path: "../../etc", nombre: "evil" }), {
      params: Promise.resolve({ id: "v1" }),
    });
    expect(res.status).toBe(400);
  });

  it("crea la carpeta y devuelve 201", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.volumen.findUnique).mockResolvedValue(
      mockVolumen as never,
    );
    vi.mocked(crearCarpetaEnVolumen).mockResolvedValue(undefined);

    const res = await POST(makeRequest({ path: "fotos", nombre: "2024" }), {
      params: Promise.resolve({ id: "v1" }),
    });

    expect(res.status).toBe(201);
    expect(crearCarpetaEnVolumen).toHaveBeenCalledWith(
      "/repos/cliente/proyecto/volumes/galeria",
      expect.stringContaining(path.join("fotos", "2024")),
    );
  });

  it("devuelve 409 si la carpeta ya existe", async () => {
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.volumen.findUnique).mockResolvedValue(
      mockVolumen as never,
    );
    vi.mocked(crearCarpetaEnVolumen).mockRejectedValue(new YaExiste());

    const res = await POST(makeRequest({ path: "", nombre: "existente" }), {
      params: Promise.resolve({ id: "v1" }),
    });
    expect(res.status).toBe(409);
  });
});

describe("POST /api/volumes/[id]/files/mkdir en un servidor remoto", () => {
  const remoto = {
    ...mockVolumen,
    proyecto: { ...mockVolumen.proyecto, servidorId: "srv-1" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession as never);
    vi.mocked(prisma.volumen.findUnique).mockResolvedValue(remoto as never);
  });

  it("crea la carpeta en el servidor", async () => {
    const res = await POST(makeRequest({ path: "fotos", nombre: "2026" }), {
      params: Promise.resolve({ id: "v1" }),
    });

    expect(res.status).toBe(201);
    expect(crearCarpetaRemota).toHaveBeenCalledWith(
      DESTINO_REMOTO,
      "/repos/cliente/proyecto/volumes/galeria",
      "/v/fotos/2026",
    );
    expect(crearCarpetaEnVolumen).not.toHaveBeenCalled();
  });

  it("rechaza salir del Volumen, responde 409 si ya existe y 502 sin conexión", async () => {
    const pedir = (body: unknown) =>
      POST(makeRequest(body), { params: Promise.resolve({ id: "v1" }) });

    expect((await pedir({ path: "", nombre: "../../x" })).status).toBe(400);

    vi.mocked(crearCarpetaRemota).mockRejectedValueOnce(new YaExiste());
    expect((await pedir({ path: "", nombre: "a" })).status).toBe(409);

    vi.mocked(destinoDe).mockRejectedValueOnce(new Error("ssh: timeout"));
    expect((await pedir({ path: "", nombre: "a" })).status).toBe(502);
  });
});
