import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", () => ({ lstat: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
vi.mock("@/lib/backups/procesos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/backups/procesos")>()),
  ejecutar: vi.fn(),
}));

import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { lstat } from "node:fs/promises";
import { PassThrough, type Writable } from "node:stream";
import type { Destino } from "@/lib/destino";
import { ejecutar, ErrorProceso } from "@/lib/backups/procesos";
import {
  borrarEnVolumen,
  borrarRemoto,
  CODIGO_ENLACE,
  CODIGO_NO_EXISTE,
  crearCarpetaEnVolumen,
  crearCarpetaRemota,
  estadoVolumenRemoto,
  leerDeVolumenRemoto,
  listarVolumenRemoto,
  moverAVolumen,
  parsearListado,
  respuestaErrorRemoto,
  rutaEnVolumen,
  subirAVolumenRemoto,
  YaExiste,
  resolverRutaSegura,
  resolverRutaSinEnlaces,
  rutaHostVolumen,
  volumenSinEnlaces,
} from "./volumenes";

const base = "/var/vicagr/repos/acme/web/volumes/uploads";

describe("rutaHostVolumen", () => {
  it("construye la ruta del volumen dentro del directorio de repos", () => {
    expect(rutaHostVolumen("/var/vicagr/repos", "acme", "web", "uploads")).toBe(
      base,
    );
  });
});

describe("resolverRutaSegura", () => {
  it("resuelve rutas dentro del volumen", () => {
    expect(resolverRutaSegura(base, "fotos/a.jpg")).toBe(
      path.resolve(base, "fotos/a.jpg"),
    );
  });

  it("devuelve la raíz del volumen para una ruta vacía", () => {
    expect(resolverRutaSegura(base, "")).toBe(path.resolve(base));
  });

  it.each(["..", "../otro-volumen", "fotos/../../..", "/etc/passwd"])(
    "rechaza %s porque sale del volumen",
    (relativa) => {
      expect(resolverRutaSegura(base, relativa)).toBeNull();
    },
  );

  it("no confunde un volumen con otro cuyo nombre empieza igual", () => {
    expect(resolverRutaSegura(base, "../uploads-privado/x")).toBeNull();
  });

  it.each(["", ".", "fotos/.."])(
    "con permitirRaiz false rechaza «%s» porque apunta a la raíz",
    (relativa) => {
      expect(
        resolverRutaSegura(base, relativa, { permitirRaiz: false }),
      ).toBeNull();
      expect(resolverRutaSegura(base, "fotos", { permitirRaiz: false })).toBe(
        path.resolve(base, "fotos"),
      );
    },
  );
});

describe("resolverRutaSinEnlaces", () => {
  const enlaces = new Set<string>();
  const inexistentes = new Set<string>();
  const en = (relativa: string) => path.resolve(base, relativa);

  beforeEach(() => {
    enlaces.clear();
    inexistentes.clear();
    vi.mocked(lstat).mockImplementation(async (ruta) => {
      if (inexistentes.has(String(ruta)))
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return { isSymbolicLink: () => enlaces.has(String(ruta)) } as never;
    });
  });

  it("resuelve una ruta sin enlaces", async () => {
    expect(await resolverRutaSinEnlaces(base, "fotos/a.jpg")).toBe(
      en("fotos/a.jpg"),
    );
  });

  it("rechaza lo que sale del volumen sin tocar el disco", async () => {
    expect(await resolverRutaSinEnlaces(base, "../otro")).toBeNull();
    expect(lstat).not.toHaveBeenCalled();
  });

  it("rechaza un enlace simbólico a un fichero de fuera", async () => {
    enlaces.add(en("secretos.env"));
    expect(await resolverRutaSinEnlaces(base, "secretos.env")).toBeNull();
  });

  it("rechaza una ruta que atraviesa una carpeta enlazada", async () => {
    enlaces.add(en("fotos"));
    expect(await resolverRutaSinEnlaces(base, "fotos/2026/a.jpg")).toBeNull();
  });

  it("acepta una ruta que todavía no existe (subida, carpeta nueva)", async () => {
    inexistentes.add(en("nueva"));
    expect(await resolverRutaSinEnlaces(base, "nueva/a.jpg")).toBe(
      en("nueva/a.jpg"),
    );
  });

  it("rechaza si no se puede comprobar un componente", async () => {
    vi.mocked(lstat).mockRejectedValue(
      Object.assign(new Error("EACCES"), { code: "EACCES" }),
    );
    expect(await resolverRutaSinEnlaces(base, "fotos/a.jpg")).toBeNull();
  });

  it("con permitirEnlaceFinal deja borrar el propio enlace, no lo que hay detrás", async () => {
    enlaces.add(en("fotos/enlace"));
    const opciones = { permitirEnlaceFinal: true };
    expect(await resolverRutaSinEnlaces(base, "fotos/enlace", opciones)).toBe(
      en("fotos/enlace"),
    );
    expect(
      await resolverRutaSinEnlaces(base, "fotos/enlace/x", opciones),
    ).toBeNull();
  });

  // The Volumen folder sits in the Proyecto's checkout: Docker would follow a
  // link there when mounting it, and the helpers act as root.
  describe("con reposDir", () => {
    const repos = "/var/vicagr/repos";
    const opciones = { reposDir: repos };

    it.each(["acme/web", "acme/web/volumes", "acme/web/volumes/uploads"])(
      "rechaza un Volumen bajo el enlace %s",
      async (enlace) => {
        enlaces.add(path.resolve(repos, enlace));
        expect(
          await resolverRutaSinEnlaces(base, "a.jpg", opciones),
        ).toBeNull();
      },
    );

    it("resuelve si no hay enlaces de reposDir al Volumen", async () => {
      expect(await resolverRutaSinEnlaces(base, "a.jpg", opciones)).toBe(
        en("a.jpg"),
      );
    });

    it("rechaza un Volumen fuera de reposDir", async () => {
      expect(
        await resolverRutaSinEnlaces(base, "a.jpg", { reposDir: "/otro" }),
      ).toBeNull();
    });
  });
});

describe("volumenSinEnlaces", () => {
  beforeEach(() => {
    vi.mocked(lstat).mockImplementation(async (ruta) => {
      if (String(ruta).endsWith("uploads"))
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return { isSymbolicLink: () => false } as never;
    });
  });

  it("acepta un Volumen que aún no existe (primer deploy)", async () => {
    expect(await volumenSinEnlaces("/var/vicagr/repos", base)).toBe(true);
  });

  it("rechaza la propia carpeta de repos como Volumen", async () => {
    expect(
      await volumenSinEnlaces("/var/vicagr/repos", "/var/vicagr/repos"),
    ).toBe(false);
  });
});

describe("escrituras en el Volumen", () => {
  const ultimaLlamada = () => {
    const [comando, args] = vi.mocked(ejecutar).mock.calls.at(-1)!;
    const i = args.indexOf("-c");
    return {
      comando,
      args,
      script: args[i + 1],
      posicionales: args.slice(i + 3),
    };
  };

  beforeEach(() => {
    vi.mocked(ejecutar).mockReset();
    vi.mocked(ejecutar).mockResolvedValue("");
  });

  // The Panel cannot write files owned by the container's users.
  it("se hacen como root en un contenedor sin red que solo monta el Volumen", async () => {
    await borrarEnVolumen(base, path.resolve(base, "fotos/a.jpg"));

    const { comando, args } = ultimaLlamada();
    expect(comando).toBe("docker");
    expect(args.slice(0, 6)).toEqual([
      "run",
      "--rm",
      "--network",
      "none",
      "-v",
      `${base}:/v`,
    ]);
    expect(args).toContain("busybox:1.37.0");
  });

  it("borrar pasa la ruta como argumento, nunca dentro del script", async () => {
    await borrarEnVolumen(base, path.resolve(base, 'raro"; rm -rf x'));

    const { script, posicionales } = ultimaLlamada();
    expect(script).toBe('set -e; rm -rf -- "$1"');
    expect(posicionales).toEqual(['/v/raro"; rm -rf x']);
  });

  it("crear carpeta la deja con el propietario de la carpeta donde se crea", async () => {
    await crearCarpetaEnVolumen(base, path.resolve(base, "fotos/2026"));

    const { script, posicionales } = ultimaLlamada();
    expect(script).toContain('stat -c %u:%g "$(dirname "$1")"');
    expect(script).toContain('mkdir "$1"; chown "$o" "$1"');
    expect(posicionales).toEqual(["/v/fotos/2026"]);
  });

  it("crear una carpeta que ya existe da YaExiste", async () => {
    vi.mocked(ejecutar).mockRejectedValue(
      new ErrorProceso(
        "docker terminó con código 1:\nmkdir: can't create directory '/v/fotos': File exists",
        1,
        "",
      ),
    );

    await expect(
      crearCarpetaEnVolumen(base, path.resolve(base, "fotos")),
    ).rejects.toBeInstanceOf(YaExiste);
  });

  it("otros fallos al crear la carpeta se propagan", async () => {
    vi.mocked(ejecutar).mockRejectedValue(new Error("docker caído"));

    await expect(
      crearCarpetaEnVolumen(base, path.resolve(base, "fotos")),
    ).rejects.toThrow("docker caído");
  });

  it("mover una subida copia el temporal del Panel, le da el propietario de la carpeta y lo renombra", async () => {
    await moverAVolumen(
      base,
      "/var/vicagr/repos/.subidas/abc-123",
      path.resolve(base, "fotos/a.jpg"),
    );

    const { args, script, posicionales } = ultimaLlamada();
    expect(args).toEqual(
      expect.arrayContaining(["-v", "/var/vicagr/repos/.subidas:/subidas:ro"]),
    );
    expect(script).toContain(
      'cp "/subidas/$2" "$t"; chown "$o" "$t"; mv -f "$t" "$1"',
    );
    expect(posicionales).toEqual(["/v/fotos/a.jpg", "abc-123"]);
  });
});

// ── Volúmenes on a Servidor ─────────────────────────────────────────────────

// proceso wraps the command as ssh would; the tests read it back unwrapped.
const destino = {
  servidorId: "srv-1",
  reposDir: "/var/vicagr/repos",
  proceso: (p: { comando: string; args: string[] }) => ({
    comando: "ssh",
    args: ["srv-1", p.comando, ...p.args],
  }),
} as unknown as Destino;

// sh -c <script> sh <repos> <base> [run … sh -c <script> sh …args]
function llamadaRemota(args: string[]) {
  const [, , , scriptServidor, , repos, baseRemota, ...resto] = args;
  const c = resto.lastIndexOf("-c");
  return {
    scriptServidor,
    repos,
    baseRemota,
    docker: resto,
    script: c >= 0 ? resto[c + 1] : undefined,
    posicionales: c >= 0 ? resto.slice(c + 3) : [],
  };
}
const ultimaRemota = () => {
  const [comando, args] = vi.mocked(ejecutar).mock.calls.at(-1)!;
  expect(comando).toBe("ssh");
  return llamadaRemota(args);
};

describe("rutaEnVolumen", () => {
  it("resuelve una ruta relativa dentro de /v", () => {
    expect(rutaEnVolumen("fotos/a.jpg")).toBe("/v/fotos/a.jpg");
    expect(rutaEnVolumen("fotos\\a.jpg")).toBe("/v/fotos/a.jpg");
  });

  it("rechaza salir del Volumen y la raíz cuando no se permite", () => {
    expect(rutaEnVolumen("../../etc")).toBeNull();
    expect(rutaEnVolumen("/etc/passwd")).toBeNull();
    expect(rutaEnVolumen("a\0b")).toBeNull();
    expect(rutaEnVolumen("")).toBe("/v");
    expect(rutaEnVolumen("x/..", { permitirRaiz: false })).toBeNull();
  });
});

describe("parsearListado", () => {
  it("lee tipo, tamaño, fecha y nombres con cualquier carácter", () => {
    const salida =
      "regular file|4|1700000000\0a.txt\0" +
      "directory|4096|1700000000\0sub\0" +
      "symbolic link|9|1700000000\0fuera\0" +
      "regular empty file|0|\0con\nsalto\0" +
      "|\0roto\0";

    expect(parsearListado(salida)).toEqual([
      {
        nombre: "a.txt",
        tipo: "file",
        tamaño: 4,
        modificadoEn: new Date(1700000000 * 1000),
      },
      {
        nombre: "sub",
        tipo: "dir",
        tamaño: null,
        modificadoEn: new Date(1700000000 * 1000),
      },
      {
        nombre: "fuera",
        tipo: "enlace",
        tamaño: null,
        modificadoEn: new Date(1700000000 * 1000),
      },
      { nombre: "con\nsalto", tipo: "file", tamaño: 0, modificadoEn: null },
    ]);
  });
});

describe("operaciones en un Volumen de un servidor remoto", () => {
  const baseRemota = "/var/vicagr/repos/acme/web/volumes/uploads";

  beforeEach(() => {
    vi.mocked(ejecutar).mockReset();
    vi.mocked(ejecutar).mockResolvedValue("");
    vi.mocked(spawn).mockReset();
  });

  it("el estado comprueba enlaces desde la carpeta de repos y crea la carpeta en el servidor", async () => {
    vi.mocked(ejecutar).mockResolvedValue("vacio 1000\n");

    expect(await estadoVolumenRemoto(destino, baseRemota)).toEqual({
      vacio: true,
      uid: 1000,
    });
    const { scriptServidor, repos, baseRemota: b, docker } = ultimaRemota();
    expect([repos, b]).toEqual(["/var/vicagr/repos", baseRemota]);
    expect(scriptServidor).toContain(
      `sin_enlaces "$1" "$2" || exit ${CODIGO_ENLACE}`,
    );
    expect(scriptServidor).toContain('mkdir -p "$2"');
    // Assigned: a folder it cannot read must fail, not look empty.
    expect(scriptServidor).toContain('l=$(ls -A "$2")');
    expect(docker).toEqual([]);
  });

  it("el estado dice si ya hay datos", async () => {
    vi.mocked(ejecutar).mockResolvedValue("lleno 0\n");

    expect(await estadoVolumenRemoto(destino, baseRemota)).toEqual({
      vacio: false,
      uid: 0,
    });
  });

  it("el estado devuelve null si la carpeta pasa por un enlace y propaga otros fallos", async () => {
    vi.mocked(ejecutar).mockRejectedValueOnce(
      new ErrorProceso("enlace", CODIGO_ENLACE, ""),
    );
    expect(await estadoVolumenRemoto(destino, baseRemota)).toBeNull();

    vi.mocked(ejecutar).mockRejectedValueOnce(new Error("ssh caído"));
    await expect(estadoVolumenRemoto(destino, baseRemota)).rejects.toThrow(
      "ssh caído",
    );
  });

  it("listar monta solo el Volumen en un contenedor sin red y lee la salida", async () => {
    vi.mocked(ejecutar).mockResolvedValue("regular file|4|1700000000\0a.txt\0");

    const entradas = await listarVolumenRemoto(destino, baseRemota, "/v/fotos");

    expect(entradas.map((e) => e.nombre)).toEqual(["a.txt"]);
    const { docker, script, posicionales, scriptServidor } = ultimaRemota();
    expect(scriptServidor).toContain('exec docker "$@"');
    expect(docker.slice(0, 7)).toEqual([
      "run",
      "--rm",
      "--network",
      "none",
      "-v",
      `${baseRemota}:/v`,
      "busybox:1.37.0",
    ]);
    expect(script).toContain(`sin_enlaces /v "$1" || exit ${CODIGO_ENLACE}`);
    expect(posicionales).toEqual(["/v/fotos"]);
  });

  it("crear una carpeta le da el propietario de la carpeta padre", async () => {
    await crearCarpetaRemota(destino, baseRemota, "/v/nueva");

    const { script, posicionales } = ultimaRemota();
    expect(script).toContain('mkdir "$1"; chown "$o" "$1"');
    expect(posicionales).toEqual(["/v/nueva"]);
  });

  it("crear una carpeta que ya existe lanza YaExiste; otros fallos se propagan", async () => {
    vi.mocked(ejecutar).mockRejectedValueOnce(new ErrorProceso("", 5, ""));
    await expect(
      crearCarpetaRemota(destino, baseRemota, "/v/nueva"),
    ).rejects.toBeInstanceOf(YaExiste);

    vi.mocked(ejecutar).mockRejectedValueOnce(new Error("ssh caído"));
    await expect(
      crearCarpetaRemota(destino, baseRemota, "/v/nueva"),
    ).rejects.toThrow("ssh caído");
  });

  it("borrar admite que lo último sea un enlace: borra el enlace, no su destino", async () => {
    await borrarRemoto(destino, baseRemota, "/v/fuera");

    const { script, posicionales } = ultimaRemota();
    expect(script).toContain('sin_enlaces /v "$1" final');
    expect(script).toContain('rm -rf -- "$1"');
    expect(posicionales).toEqual(["/v/fuera"]);
  });

  it("respuestaErrorRemoto traduce enlace a 400, inexistente a 404 y el resto al defecto", () => {
    const defecto = new Response("x", { status: 502 });
    expect(
      respuestaErrorRemoto(new ErrorProceso("", CODIGO_ENLACE, ""), defecto)
        .status,
    ).toBe(400);
    expect(
      respuestaErrorRemoto(new ErrorProceso("", CODIGO_NO_EXISTE, ""), defecto)
        .status,
    ).toBe(404);
    expect(respuestaErrorRemoto(new Error("ssh"), defecto)).toBe(defecto);
  });
});

// A child process whose stdin, stdout and stderr are streams the test drives.
function procesoFalso() {
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    kill: vi.fn(),
  });
  const terminar = (codigo: number) => {
    proc.exitCode = codigo;
    proc.stdout.end();
    setImmediate(() => proc.emit("close", codigo));
  };
  return { proc, terminar };
}

describe("subirAVolumenRemoto", () => {
  const baseRemota = "/var/vicagr/repos/acme/web/volumes/uploads";

  beforeEach(() => {
    vi.mocked(ejecutar).mockReset();
    vi.mocked(ejecutar).mockResolvedValue("");
    vi.mocked(spawn).mockReset();
  });

  function recibir(codigo = 0, stderr = "") {
    const { proc, terminar } = procesoFalso();
    let recibido = "";
    proc.stdin.on("data", (c: Buffer) => (recibido += c.toString()));
    proc.stdin.on("finish", () => {
      if (stderr) proc.stderr.write(stderr);
      terminar(codigo);
    });
    vi.mocked(spawn).mockReturnValueOnce(proc as never);
    return { proc, recibido: () => recibido };
  }

  it("recibe en un temporal y solo después lo coloca con el propietario de la carpeta", async () => {
    const { recibido } = recibir();

    await subirAVolumenRemoto(destino, baseRemota, "/v/a.jpg", async (w) => {
      w.end("contenido");
    });

    expect(recibido()).toBe("contenido");
    const [comando, args] = vi.mocked(spawn).mock.calls[0];
    const recepcion = llamadaRemota([comando, ...(args as string[])].slice(1));
    expect(recepcion.docker).toContain("-i");
    expect(recepcion.script).toContain('cat > "$t"');
    expect(recepcion.script).not.toContain("mv -f");
    const [id] = recepcion.posicionales.slice(1);
    const colocar = ultimaRemota();
    expect(colocar.script).toContain('chown "$o" "$t"; mv -f "$t" "$1"');
    expect(colocar.posicionales).toEqual(["/v/a.jpg", id]);
  });

  it("si la subida se corta mata la recepción, borra el temporal y no coloca nada", async () => {
    const { proc, terminar } = procesoFalso();
    proc.kill.mockImplementation(() => terminar(143));
    vi.mocked(spawn).mockReturnValueOnce(proc as never);
    // Not even the cleanup gets through: the upload's own error still wins.
    vi.mocked(ejecutar).mockRejectedValueOnce(new Error("ssh caído"));

    await expect(
      subirAVolumenRemoto(destino, baseRemota, "/v/a.jpg", async (w) => {
        w.write("medio");
        throw new Error("cortada");
      }),
    ).rejects.toThrow("cortada");

    expect(proc.kill).toHaveBeenCalled();
    const scripts = vi
      .mocked(ejecutar)
      .mock.calls.map(([, a]) => llamadaRemota(a).script);
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('rm -f "$t"');
  });

  it("un fallo de la recepción en el servidor llega con su código", async () => {
    recibir(CODIGO_NO_EXISTE, "no existe");

    await expect(
      subirAVolumenRemoto(destino, baseRemota, "/v/nada/a.jpg", async (w) => {
        // The process died first: writing to its stdin fails with EPIPE.
        w.emit("error", new Error("EPIPE"));
        w.end("x");
      }),
    ).rejects.toMatchObject({ codigo: CODIGO_NO_EXISTE });
  });

  it("si ssh no arranca falla con ese error", async () => {
    const { proc } = procesoFalso();
    vi.mocked(spawn).mockReturnValueOnce(proc as never);

    const subida = subirAVolumenRemoto(
      destino,
      baseRemota,
      "/v/a.jpg",
      async (w: Writable) => {
        setImmediate(() => proc.emit("error", new Error("spawn ssh ENOENT")));
        w.end();
      },
    );

    await expect(subida).rejects.toThrow("ENOENT");
  });
});

describe("leerDeVolumenRemoto", () => {
  const baseRemota = "/var/vicagr/repos/acme/web/volumes/uploads";

  beforeEach(() => vi.mocked(spawn).mockReset());

  async function leer(ruta = "/v/a.txt") {
    let texto = "";
    for await (const t of leerDeVolumenRemoto(destino, baseRemota, ruta))
      texto += Buffer.from(t).toString();
    return texto;
  }

  it("devuelve el contenido del fichero", async () => {
    const { proc, terminar } = procesoFalso();
    vi.mocked(spawn).mockReturnValueOnce(proc as never);
    setImmediate(() => {
      proc.stdout.write("hola");
      terminar(0);
    });

    expect(await leer()).toBe("hola");
    const [, args] = vi.mocked(spawn).mock.calls[0];
    const { script, posicionales } = llamadaRemota(args as string[]);
    expect(script).toContain('cat "$1"');
    expect(posicionales).toEqual(["/v/a.txt"]);
  });

  it("falla al final si el comando falló: una descarga cortada no pasa por completa", async () => {
    const { proc, terminar } = procesoFalso();
    vi.mocked(spawn).mockReturnValueOnce(proc as never);
    setImmediate(() => {
      proc.stdout.write("me");
      proc.stderr.write("conexión perdida");
      terminar(255);
    });

    await expect(leer()).rejects.toMatchObject({ codigo: 255 });
  });

  it("falla si ssh no arranca", async () => {
    const { proc } = procesoFalso();
    vi.mocked(spawn).mockReturnValueOnce(proc as never);
    setImmediate(() => {
      proc.emit("error", new Error("spawn ssh ENOENT"));
      proc.stdout.end();
    });

    await expect(leer()).rejects.toThrow("ENOENT");
  });

  it("si quien lee para antes de tiempo, mata el proceso", async () => {
    const { proc } = procesoFalso();
    vi.mocked(spawn).mockReturnValueOnce(proc as never);
    setImmediate(() => proc.stdout.write("trozo"));

    const lectura = leerDeVolumenRemoto(destino, baseRemota, "/v/a.txt");
    await lectura.next();
    await lectura.return(undefined);

    expect(proc.kill).toHaveBeenCalled();
  });
});
