import { execFileSync } from "child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { comprobarRuta, comprobarRutaEn } from "./rutaSegura";

// Junctions need no privileges on Windows and lstat reports them as links;
// if even that fails, the link cases are skipped.
async function puedeEnlazar(): Promise<boolean> {
  const dir = await mkdtemp(path.join(tmpdir(), "vicagr-enlace-"));
  try {
    await mkdir(path.join(dir, "a"));
    await symlink(path.join(dir, "a"), path.join(dir, "b"), "junction");
    return true;
  } catch {
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const sinEnlaces = !(await puedeEnlazar());

describe("comprobarRuta", () => {
  let raiz: string;

  beforeAll(async () => {
    raiz = await mkdtemp(path.join(tmpdir(), "vicagr-raiz-"));
    await mkdir(path.join(raiz, "r", "c", "crm", "data", "media"), {
      recursive: true,
    });
    await writeFile(path.join(raiz, "r", "c", "crm", "fichero"), "x");
    await mkdir(path.join(raiz, "etc"));
    if (!sinEnlaces) {
      await symlink(
        path.join(raiz, "etc"),
        path.join(raiz, "r", "c", "crm", "enlace"),
        "junction",
      );
    }
  });

  afterAll(async () => {
    await rm(raiz, { recursive: true, force: true });
  });

  it("una carpeta normal → ok", async () => {
    expect(await comprobarRuta("/r/c/crm/data/media", raiz)).toBe("ok");
  });

  it("normaliza la ruta antes de recorrerla", async () => {
    expect(await comprobarRuta("/r/c/otro/../crm/data/", raiz)).toBe("ok");
  });

  it.skipIf(sinEnlaces)(
    "un componente intermedio que es un enlace → enlace",
    async () => {
      await mkdir(path.join(raiz, "etc", "sub"), { recursive: true });
      expect(await comprobarRuta("/r/c/crm/enlace/sub", raiz)).toBe("enlace");
    },
  );

  it.skipIf(sinEnlaces)(
    "el último componente es un enlace → enlace",
    async () => {
      expect(await comprobarRuta("/r/c/crm/enlace", raiz)).toBe("enlace");
    },
  );

  it("un fichero → no_carpeta", async () => {
    expect(await comprobarRuta("/r/c/crm/fichero", raiz)).toBe("no_carpeta");
  });

  it("un fichero en mitad de la ruta → no_existe", async () => {
    expect(await comprobarRuta("/r/c/crm/fichero/x", raiz)).toBe("no_existe");
  });

  it("una ruta inexistente → no_existe", async () => {
    expect(await comprobarRuta("/r/c/crm/nada", raiz)).toBe("no_existe");
  });

  it("una ruta relativa → no_existe", async () => {
    expect(await comprobarRuta("r/c/crm", raiz)).toBe("no_existe");
  });

  it("usa /hostroot por defecto", async () => {
    expect(await comprobarRuta("/r/c/crm/data/media")).toBe("no_existe");
  });
});

// The "Servidor" is this machine: the script that goes through ssh runs here
// with sh, in a root that sh itself creates (POSIX paths also under Git Bash).
const sh = (script: string) =>
  execFileSync("sh", ["-c", script], { encoding: "utf8" }).trim();
const conSh = (() => {
  try {
    return sh("echo ok") === "ok";
  } catch {
    return false;
  }
})();

describe.skipIf(!conSh)("comprobarRutaEn: en un servidor", () => {
  let raiz = "";
  let conEnlace = false;
  const enLocal = (p: { comando: string; args: string[] }) => p;
  const servidor = { servidorId: "srv1", proceso: enLocal };

  beforeAll(() => {
    raiz = sh(`d=$(mktemp -d)
mkdir -p "$d/r/c/crm/data/media" "$d/etc/sub"
echo x > "$d/r/c/crm/fichero"
ln -s "$d/etc" "$d/r/c/crm/enlace" 2>/dev/null || true
echo "$d"`);
    // Git Bash copies instead of linking unless told otherwise.
    conEnlace =
      sh(`[ -L '${raiz}/r/c/crm/enlace' ] && echo si || echo no`) === "si";
  });

  afterAll(() => {
    if (raiz) sh(`rm -rf '${raiz}'`);
  });

  it("una carpeta normal → ok", async () => {
    expect(await comprobarRutaEn(servidor, `${raiz}/r/c/crm/data/media`)).toBe(
      "ok",
    );
  });

  it("normaliza la ruta antes de recorrerla", async () => {
    expect(
      await comprobarRutaEn(servidor, `${raiz}/r/c/otro/../crm/data/`),
    ).toBe("ok");
  });

  it("un enlace intermedio o final → enlace", async (ctx) => {
    if (!conEnlace) ctx.skip();
    expect(await comprobarRutaEn(servidor, `${raiz}/r/c/crm/enlace/sub`)).toBe(
      "enlace",
    );
    expect(await comprobarRutaEn(servidor, `${raiz}/r/c/crm/enlace`)).toBe(
      "enlace",
    );
  });

  it("un fichero → no_carpeta; un fichero en mitad → no_existe", async () => {
    expect(await comprobarRutaEn(servidor, `${raiz}/r/c/crm/fichero`)).toBe(
      "no_carpeta",
    );
    expect(await comprobarRutaEn(servidor, `${raiz}/r/c/crm/fichero/x`)).toBe(
      "no_existe",
    );
  });

  it("una ruta inexistente o relativa → no_existe", async () => {
    expect(await comprobarRutaEn(servidor, `${raiz}/r/c/crm/nada`)).toBe(
      "no_existe",
    );
    expect(await comprobarRutaEn(servidor, "r/c/crm")).toBe("no_existe");
  });

  it("pasa la ruta como argumento, nunca dentro del script", async () => {
    const vistos: string[][] = [];
    const espia = {
      servidorId: "srv1",
      proceso: (p: { comando: string; args: string[] }) => {
        vistos.push(p.args);
        return p;
      },
    };
    const rara = `${raiz}/r/c/crm/$(touch pwned)`;
    expect(await comprobarRutaEn(espia, rara)).toBe("no_existe");
    expect(vistos[0][1]).not.toContain("pwned");
    expect(vistos[0].at(-1)).toBe(rara);
  });
});

describe("comprobarRutaEn: errores", () => {
  it("un fallo de la conexión no se confunde con un estado", async () => {
    const roto = {
      servidorId: "srv1",
      proceso: () => ({ comando: "sh", args: ["-c", "exit 255"] }),
    };
    await expect(
      comprobarRutaEn(roto, "/var/vicagr/repos/a"),
    ).rejects.toThrow();
  });

  it.skipIf(!conSh)("un comando cortado por una señal tampoco", async () => {
    const cortado = {
      servidorId: "srv1",
      proceso: () => ({ comando: "sh", args: ["-c", "kill -9 $$"] }),
    };
    await expect(
      comprobarRutaEn(cortado, "/var/vicagr/repos/a"),
    ).rejects.toThrow();
  });

  it("ni un ssh que no se puede lanzar", async () => {
    const sinSsh = {
      servidorId: "srv1",
      proceso: () => ({ comando: "vicagr-no-existe", args: [] }),
    };
    await expect(
      comprobarRutaEn(sinSsh, "/var/vicagr/repos/a"),
    ).rejects.toThrow();
  });

  it("en el local usa lstat sobre /hostroot", async () => {
    const local = {
      servidorId: null,
      proceso: () => {
        throw new Error("no debía lanzar comandos");
      },
    };
    expect(await comprobarRutaEn(local, "/no/existe/nada")).toBe("no_existe");
  });
});
