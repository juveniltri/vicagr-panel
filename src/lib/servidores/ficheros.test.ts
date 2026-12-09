import { execFileSync } from "child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ficherosPorSsh } from "./ficheros";

// The "Servidor" is this machine: the same commands that go through ssh run
// here with sh, in a temporary root that sh itself creates (so its paths are
// POSIX also under Git Bash on Windows).
const sh = (script: string) =>
  execFileSync("sh", ["-c", script], { encoding: "utf8" }).trim();
const conSh = (() => {
  try {
    return sh("echo ok") === "ok";
  } catch {
    return false;
  }
})();
const enLocal = (p: { comando: string; args: string[] }) => p;

describe("ficherosPorSsh: rutas", () => {
  const nuncaLlamado = () => {
    throw new Error("no debía llegar al servidor");
  };
  const ficheros = ficherosPorSsh(nuncaLlamado, "/var/vicagr");

  it.each([
    ["una ruta relativa", "repos/acme/web/.env"],
    ["una ruta fuera de la raíz", "/etc/passwd"],
    ["una ruta que sale con ..", "/var/vicagr/repos/../../../etc/passwd"],
    ["un prefijo que no es la carpeta", "/var/vicagr-otra/x"],
    ["la propia raíz", "/var/vicagr"],
    ["la raíz con barra final", "/var/vicagr/"],
    ["un salto de línea", "/var/vicagr/repos/a\nb"],
    ["un carácter nulo", "/var/vicagr/repos/a\0b"],
  ])("rechaza %s sin tocar el servidor", async (_caso, ruta) => {
    await expect(ficheros.borrar(ruta)).rejects.toThrow(/Ruta no permitida/);
    await expect(ficheros.escribir(ruta, "x")).rejects.toThrow(
      /Ruta no permitida/,
    );
    await expect(ficheros.leer(ruta)).rejects.toThrow(/Ruta no permitida/);
    await expect(ficheros.existe(ruta)).rejects.toThrow(/Ruta no permitida/);
    await expect(ficheros.listar(ruta)).rejects.toThrow(/Ruta no permitida/);
  });
});

describe.skipIf(!conSh)("ficherosPorSsh", () => {
  let raiz: string;
  let ficheros: ReturnType<typeof ficherosPorSsh>;

  beforeAll(() => {
    raiz = sh("mktemp -d /tmp/vicagr-ficheros-XXXXXX");
    ficheros = ficherosPorSsh(enLocal, raiz);
  });
  afterAll(() => {
    sh(`rm -rf '${raiz}'`);
  });

  it("escribe un fichero creando sus carpetas, y lo lee", async () => {
    const ruta = `${raiz}/repos/acme/web/compose.yml`;
    await ficheros.escribir(ruta, "services: {}\n");
    expect(await ficheros.leer(ruta)).toBe("services: {}\n");
  });

  // Written aside and renamed: a cut connection never leaves a compose or an
  // .env half written.
  it("sustituye un fichero sin dejar temporales en su carpeta", async () => {
    const ruta = `${raiz}/repos/acme/web/.env`;
    await ficheros.escribir(ruta, "A=1\nB=2\n");
    await ficheros.escribir(ruta, "A=3\n");
    expect(await ficheros.leer(ruta)).toBe("A=3\n");
    expect(sh(`ls -A '${raiz}/repos/acme/web'`).split("\n")).toEqual([
      ".env",
      "compose.yml",
    ]);
  });

  it("con permisos pedidos escribe igualmente el contenido", async () => {
    const ruta = `${raiz}/repos/acme/.panel/api.env`;
    await ficheros.escribir(ruta, "SECRETO=2\n", { modo: 0o600 });
    expect(await ficheros.leer(ruta)).toBe("SECRETO=2\n");
  });

  // NTFS under Git Bash does not keep Unix permissions.
  it.skipIf(process.platform === "win32")(
    "escribe con los permisos pedidos, como un .env con secretos",
    async () => {
      const ruta = `${raiz}/repos/acme/.panel/web.env`;
      await ficheros.escribir(ruta, "SECRETO=1\n", { modo: 0o600 });
      expect(sh(`stat -c %a '${ruta}'`)).toBe("600");
    },
  );

  it("lee null si el fichero no existe", async () => {
    expect(await ficheros.leer(`${raiz}/no-existe.yml`)).toBeNull();
  });

  it("borra una carpeta con todo lo que contiene", async () => {
    const carpeta = `${raiz}/repos/acme/borrar`;
    await ficheros.escribir(`${carpeta}/a/b.txt`, "x");
    expect(await ficheros.existe(carpeta)).toBe(true);
    await ficheros.borrar(carpeta);
    expect(await ficheros.existe(carpeta)).toBe(false);
  });

  it("lista los nombres de una carpeta, y nada si no existe", async () => {
    const carpeta = `${raiz}/traefik/dynamic`;
    await ficheros.escribir(`${carpeta}/acme_web.yml`, "a");
    await ficheros.escribir(`${carpeta}/_proxy.yml`, "b");

    expect((await ficheros.listar(carpeta)).sort()).toEqual([
      "_proxy.yml",
      "acme_web.yml",
    ]);
    expect(await ficheros.listar(`${raiz}/no-existe`)).toEqual([]);
  });

  it("borrar lo que ya no existe no es un error", async () => {
    await expect(
      ficheros.borrar(`${raiz}/repos/nada`),
    ).resolves.toBeUndefined();
  });
});
