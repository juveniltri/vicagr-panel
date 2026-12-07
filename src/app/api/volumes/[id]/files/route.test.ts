import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { raiz } = vi.hoisted(() => ({ raiz: { dir: "", repos: "" } }));

vi.mock("@/env", () => ({
  env: {
    get REPOS_DIR() {
      return raiz.repos;
    },
  },
}));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: { volumen: { findUnique: vi.fn() } },
}));
// Real files in a temp folder: the point is what ends up on disk.
// The final move into the Volumen runs in a helper container; here it is a
// plain copy so the tests can look at the result on disk.
vi.mock("@/lib/volumenes", async (importOriginal) => {
  const { copyFile } = await import("node:fs/promises");
  return {
    ...(await importOriginal<typeof import("@/lib/volumenes")>()),
    MAX_SUBIDA_BYTES: 10,
    rutaHostVolumen: () => raiz.dir,
    moverAVolumen: vi.fn((_base: string, temporal: string, destino: string) =>
      copyFile(temporal, destino),
    ),
    borrarEnVolumen: vi.fn(),
    listarVolumenRemoto: vi.fn(),
    subirAVolumenRemoto: vi.fn(),
    borrarRemoto: vi.fn(),
  };
});
const DESTINO_REMOTO = vi.hoisted(() => ({
  servidorId: "srv-1",
  reposDir: "/remoto/repos",
}));
vi.mock("@/lib/docker/destinoRemoto", () => ({
  destinoDe: vi.fn(async () => DESTINO_REMOTO),
}));

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Writable } from "node:stream";
import { ErrorProceso } from "@/lib/backups/procesos";
import { destinoDe } from "@/lib/docker/destinoRemoto";
import {
  borrarEnVolumen,
  borrarRemoto,
  listarVolumenRemoto,
  moverAVolumen,
  subirAVolumenRemoto,
} from "@/lib/volumenes";
import { DELETE, GET, POST } from "./route";

const params = { params: Promise.resolve({ id: "v1" }) };

function subir(query: Record<string, string>, cuerpo: string | null) {
  const url = new URL("http://localhost/api/volumes/v1/files");
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return POST(new NextRequest(url, { method: "POST", body: cuerpo }), params);
}

describe("POST /api/volumes/[id]/files", () => {
  beforeEach(async () => {
    if (raiz.repos) await rm(raiz.repos, { recursive: true, force: true });
    raiz.repos = await mkdtemp(path.join(tmpdir(), "vicagr-repos-"));
    raiz.dir = await mkdtemp(path.join(raiz.repos, "volumen-"));
    vi.mocked(auth).mockResolvedValue({ user: { id: "u1" } } as never);
    vi.mocked(prisma.volumen.findUnique).mockResolvedValue({
      id: "v1",
      nombre: "galeria",
      proyecto: { nombre: "web", cliente: { slug: "acme" } },
    } as never);
  });

  afterAll(async () => {
    await rm(raiz.repos, { recursive: true, force: true });
  });

  // Docker follows a link in the source of a bind mount: the helper would
  // write as root wherever the Volumen folder points.
  it("rechaza un Volumen cuya carpeta es un enlace simbólico", async () => {
    const fuera = await mkdtemp(path.join(tmpdir(), "vicagr-fuera-"));
    const enlace = path.join(raiz.repos, "enlazado");
    await symlink(fuera, enlace, "junction");
    raiz.dir = enlace;
    try {
      expect((await subir({ nombre: "a.txt" }, "hola")).status).toBe(400);
      expect(moverAVolumen).not.toHaveBeenCalled();
      expect(await readdir(fuera)).toEqual([]);
    } finally {
      await rm(fuera, { recursive: true, force: true });
    }
  });

  it("devuelve 401 sin sesión", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    expect((await subir({ nombre: "a.txt" }, "hola")).status).toBe(401);
  });

  // The file manager uploads into the folder it is showing, which exists.
  it("guarda el cuerpo de la petición como fichero en la carpeta pedida", async () => {
    await mkdir(path.join(raiz.dir, "fotos"));
    const res = await subir({ path: "fotos", nombre: "a.txt" }, "hola");

    expect(res.status).toBe(201);
    expect(await readFile(path.join(raiz.dir, "fotos", "a.txt"), "utf-8")).toBe(
      "hola",
    );
  });

  it("rechaza con 413 un fichero mayor que el máximo y no deja restos", async () => {
    const res = await subir({ nombre: "grande.bin" }, "x".repeat(11));

    expect(res.status).toBe(413);
    expect(await readdir(raiz.dir)).toEqual([]);
  });

  it("una subida rechazada no destruye el fichero que ya existía", async () => {
    await writeFile(path.join(raiz.dir, "a.txt"), "original");

    await subir({ nombre: "a.txt" }, "x".repeat(11));

    expect(await readFile(path.join(raiz.dir, "a.txt"), "utf-8")).toBe(
      "original",
    );
    expect(await readdir(raiz.dir)).toEqual(["a.txt"]);
  });

  it.each(["", "..", "."])("rechaza el nombre «%s»", async (nombre) => {
    expect((await subir({ nombre }, "hola")).status).toBe(400);
  });

  it("usa solo el nombre: no escribe fuera de la carpeta pedida", async () => {
    const res = await subir({ nombre: "../../fuera.txt" }, "hola");

    expect(res.status).toBe(201);
    expect(await readdir(raiz.dir)).toEqual(["fuera.txt"]);
  });

  // The Panel cannot write in a folder owned by the container's user: the
  // upload is written to the Panel's own folder and moved in by the helper.
  it("escribe la subida en la carpeta del Panel y la mueve al Volumen", async () => {
    await subir({ nombre: "a.txt" }, "hola");

    const [base, temporal, destino] = vi.mocked(moverAVolumen).mock.calls[0];
    expect(base).toBe(raiz.dir);
    expect(path.dirname(temporal)).toBe(`${raiz.repos}/.subidas`);
    expect(destino).toBe(path.join(raiz.dir, "a.txt"));
  });

  it("no deja el temporal en la carpeta del Panel, haya ido bien o mal", async () => {
    await subir({ nombre: "a.txt" }, "hola");
    vi.mocked(moverAVolumen).mockRejectedValueOnce(new Error("docker"));
    const res = await subir({ nombre: "b.txt" }, "hola");

    expect(res.status).toBe(500);
    expect(await readdir(`${raiz.repos}/.subidas`)).toEqual([]);
  });

  it("borrar lo hace el contenedor auxiliar", async () => {
    const url = new URL("http://localhost/api/volumes/v1/files");
    url.searchParams.set("path", "a.txt");
    const res = await DELETE(
      new NextRequest(url, { method: "DELETE" }),
      params,
    );

    expect(res.status).toBe(204);
    expect(borrarEnVolumen).toHaveBeenCalledWith(
      raiz.dir,
      path.join(raiz.dir, "a.txt"),
    );
  });

  it("si el borrado falla responde 500", async () => {
    vi.mocked(borrarEnVolumen).mockRejectedValueOnce(new Error("docker"));
    const url = new URL("http://localhost/api/volumes/v1/files");
    url.searchParams.set("path", "a.txt");

    const res = await DELETE(
      new NextRequest(url, { method: "DELETE" }),
      params,
    );

    expect(res.status).toBe(500);
  });
});

describe("Volumen de un Proyecto en un servidor remoto", () => {
  const url = (query: Record<string, string>) => {
    const u = new URL("http://localhost/api/volumes/v1/files");
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    return u;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    raiz.dir = "/remoto/repos/acme/web/volumes/galeria";
    vi.mocked(auth).mockResolvedValue({ user: { id: "u1" } } as never);
    vi.mocked(prisma.volumen.findUnique).mockResolvedValue({
      id: "v1",
      nombre: "galeria",
      proyecto: {
        nombre: "web",
        servidorId: "srv-1",
        cliente: { slug: "acme" },
      },
    } as never);
  });

  it("lista la carpeta pedida en el servidor", async () => {
    vi.mocked(listarVolumenRemoto).mockResolvedValue([
      { nombre: "a.jpg", tipo: "file", tamaño: 3, modificadoEn: null },
    ]);

    const res = await GET(new NextRequest(url({ path: "fotos" })), params);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { nombre: "a.jpg", tipo: "file", tamaño: 3, modificadoEn: null },
    ]);
    expect(destinoDe).toHaveBeenCalledWith(
      expect.objectContaining({ servidorId: "srv-1" }),
    );
    expect(listarVolumenRemoto).toHaveBeenCalledWith(
      DESTINO_REMOTO,
      raiz.dir,
      "/v/fotos",
    );
  });

  it("rechaza salir del Volumen sin llegar al servidor", async () => {
    const res = await GET(new NextRequest(url({ path: "../../x" })), params);

    expect(res.status).toBe(400);
    expect(destinoDe).not.toHaveBeenCalled();
  });

  it("responde 404 si la carpeta no existe y 502 sin conexión", async () => {
    vi.mocked(listarVolumenRemoto).mockRejectedValueOnce(
      new ErrorProceso("", 3, ""),
    );
    expect(
      (await GET(new NextRequest(url({ path: "nada" })), params)).status,
    ).toBe(404);

    vi.mocked(destinoDe).mockRejectedValueOnce(new Error("ssh: timeout"));
    expect((await GET(new NextRequest(url({})), params)).status).toBe(502);
  });

  it("sube el cuerpo de la petición al servidor", async () => {
    let recibido = "";
    vi.mocked(subirAVolumenRemoto).mockImplementation(
      async (_d, _b, _r, escribir) =>
        escribir(
          new Writable({
            write(trozo: Buffer, _c, hecho) {
              recibido += trozo.toString();
              hecho();
            },
          }),
        ),
    );

    const res = await POST(
      new NextRequest(url({ path: "fotos", nombre: "../a.txt" }), {
        method: "POST",
        body: "hola",
      }),
      params,
    );

    expect(res.status).toBe(201);
    expect(recibido).toBe("hola");
    expect(subirAVolumenRemoto).toHaveBeenCalledWith(
      DESTINO_REMOTO,
      raiz.dir,
      "/v/fotos/a.txt",
      expect.any(Function),
    );
    expect(moverAVolumen).not.toHaveBeenCalled();
  });

  it("corta con 413 una subida mayor que el máximo", async () => {
    vi.mocked(subirAVolumenRemoto).mockImplementation(
      async (_d, _b, _r, escribir) =>
        escribir(new Writable({ write: (_t, _c, hecho) => hecho() })),
    );

    const res = await POST(
      new NextRequest(url({ nombre: "a.txt" }), {
        method: "POST",
        body: "más de diez bytes",
      }),
      params,
    );

    expect(res.status).toBe(413);
  });

  it("rechaza una carpeta fuera del Volumen y un nombre vacío", async () => {
    const pedir = (q: Record<string, string>) =>
      POST(new NextRequest(url(q), { method: "POST", body: "x" }), params);

    expect((await pedir({ path: "../x", nombre: "a.txt" })).status).toBe(400);
    expect((await pedir({ nombre: ".." })).status).toBe(400);
    expect(subirAVolumenRemoto).not.toHaveBeenCalled();
  });

  it("si la subida falla en el servidor responde 500", async () => {
    vi.mocked(subirAVolumenRemoto).mockRejectedValueOnce(new Error("ssh"));

    const res = await POST(
      new NextRequest(url({ nombre: "a.txt" }), { method: "POST", body: "x" }),
      params,
    );

    expect(res.status).toBe(500);
  });

  it("borra en el servidor, nunca la raíz del Volumen", async () => {
    const borrar = (ruta: string) =>
      DELETE(
        new NextRequest(url({ path: ruta }), { method: "DELETE" }),
        params,
      );

    expect((await borrar("a.txt")).status).toBe(204);
    expect(borrarRemoto).toHaveBeenCalledWith(
      DESTINO_REMOTO,
      raiz.dir,
      "/v/a.txt",
    );
    expect((await borrar("x/..")).status).toBe(400);

    vi.mocked(borrarRemoto).mockRejectedValueOnce(new Error("ssh"));
    expect((await borrar("a.txt")).status).toBe(500);
  });
});
