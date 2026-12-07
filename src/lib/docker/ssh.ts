import { spawn, type ChildProcess } from "node:child_process";
import Docker from "dockerode";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as esperar } from "node:timers/promises";
import { ejecutar, ErrorProceso, type Proceso } from "@/lib/backups/procesos";
import { descifrar } from "@/lib/crypto";
import type { Destino } from "@/lib/destino";
import { logger } from "@/lib/logger";
import { ficherosPorSsh } from "@/lib/servidores/ficheros";
import type { Ejecutor } from "@/lib/servidores/probar";
import {
  aliasServidor,
  configSsh,
  lineaKnownHosts,
  parsearKeyscan,
  procesoReenvioDocker,
  procesoRemoto,
  socketDocker,
  type DatosConexion,
  type HostKey,
} from "@/lib/servidores/ssh";

const log = logger.child({ module: "ssh" });

// Nothing here is secret (configs, public keys, accepted host keys): it is
// rebuilt from the database. The private keys only live in the agent.
export const DIR_SSH = path.posix.join(tmpdir(), "vicagr-ssh");
const SOCKET_AGENTE = `${DIR_SSH}/agent.sock`;
// What scripts/preparar-servidor.sh creates on every Servidor.
const RAIZ_SERVIDOR = "/var/vicagr";

type Estado = { agente?: ChildProcess; cargadas: Map<string, string> };
const g = globalThis as unknown as { __vicagrSsh?: Estado };
const estado: Estado = (g.__vicagrSsh ??= { cargadas: new Map() });

async function asegurarAgente(): Promise<void> {
  if (estado.agente && estado.agente.exitCode === null) return;
  await mkdir(DIR_SSH, { recursive: true, mode: 0o700 });
  // A socket left by a previous Panel process would make ssh-agent refuse to start.
  await ejecutar("rm", ["-f", SOCKET_AGENTE], {}).catch(() => {});
  const agente = spawn("ssh-agent", ["-D", "-a", SOCKET_AGENTE], {
    stdio: "ignore",
  });
  agente.on("exit", (codigo) => {
    log.warn({ codigo }, "ssh-agent terminó; se arrancará de nuevo");
    estado.cargadas.clear();
  });
  estado.agente = agente;
  estado.cargadas.clear();
  for (let i = 0; i < 50 && !existsSync(SOCKET_AGENTE); i++) await esperar(100);
  if (!existsSync(SOCKET_AGENTE)) throw new Error("ssh-agent no arrancó");
}

export type ServidorConClave = DatosConexion & {
  id: string;
  hostKey: HostKey;
  clavePublica: string;
  clavePrivada: string;
};

function normalizarClave(clave: string): string {
  const unix = clave.replace(/\r\n?/g, "\n");
  return unix.endsWith("\n") ? unix : `${unix}\n`;
}

// Writes what ssh needs for this Servidor and loads its key into the agent.
// Returns the config file to pass to ssh -F.
export async function prepararSsh(s: ServidorConClave): Promise<string> {
  await asegurarAgente();
  const alias = aliasServidor(s.id);
  const config = `${DIR_SSH}/${alias}.config`;
  await writeFile(config, configSsh(s, DIR_SSH), { mode: 0o600 });
  await writeFile(`${DIR_SSH}/${alias}.pub`, `${s.clavePublica.trim()}\n`, {
    mode: 0o600,
  });
  await writeFile(
    `${DIR_SSH}/${alias}.known_hosts`,
    lineaKnownHosts(s.id, s.hostKey),
    { mode: 0o600 },
  );
  if (estado.cargadas.get(s.id) !== s.clavePublica) {
    await ejecutar("ssh-add", ["-q", "-"], {
      env: { SSH_AUTH_SOCK: SOCKET_AGENTE },
      entrada: normalizarClave(s.clavePrivada),
    });
    estado.cargadas.set(s.id, s.clavePublica);
  }
  return config;
}

// A host or key change must not reuse a master connection opened before it.
export async function cerrarConexion(id: string): Promise<void> {
  const config = `${DIR_SSH}/${aliasServidor(id)}.config`;
  if (!existsSync(config)) return;
  await ejecutar(
    "ssh",
    ["-F", config, "-O", "exit", aliasServidor(id)],
    {},
  ).catch(() => {});
}

export const ejecutarConResultado: Ejecutor = async (p, entrada) => {
  try {
    const stdout = await ejecutar(p.comando, p.args, { env: p.env, entrada });
    return { codigo: 0, stdout, stderr: "" };
  } catch (err) {
    if (err instanceof ErrorProceso)
      return { codigo: err.codigo, stdout: err.salida, stderr: err.message };
    throw err;
  }
};

export function remotoDe(config: string, id: string) {
  return (p: Proceso) => procesoRemoto(config, id, p);
}

export type FilaServidor = DatosConexion & {
  id: string;
  hostKeyTipo: string;
  hostKeyClave: string;
  credencial: {
    clavePublica: string;
    clavePrivadaCifrada: string;
    iv: string;
    authTag: string;
  };
};

function configDeFila(s: FilaServidor): Promise<string> {
  return prepararSsh({
    id: s.id,
    host: s.host,
    puerto: s.puerto,
    usuario: s.usuario,
    hostKey: { tipo: s.hostKeyTipo, clave: s.hostKeyClave },
    clavePublica: s.credencial.clavePublica,
    clavePrivada: descifrar(
      s.credencial.clavePrivadaCifrada,
      s.credencial.iv,
      s.credencial.authTag,
    ),
  });
}

// Turns a Servidor row (with its Credencial) into a way to run commands there.
export async function conectarServidor(
  s: FilaServidor,
): Promise<(p: Proceso) => Proceso> {
  return remotoDe(await configDeFila(s), s.id);
}

// -O forward needs the master connection running; ControlMaster auto opens it
// with the first command. Asking again for a forward the master already has is
// a no-op, so every caller can make sure of it.
async function abrirReenvioDocker(config: string, id: string): Promise<string> {
  await ejecutar("ssh", ["-F", config, aliasServidor(id), "true"], {});
  const reenvio = procesoReenvioDocker(config, id, DIR_SSH);
  await ejecutar(reenvio.comando, reenvio.args, {});
  return socketDocker(id, DIR_SSH);
}

export async function destinoDeServidor(
  s: FilaServidor & { nombre: string },
): Promise<Destino> {
  const config = await configDeFila(s);
  const socketPath = await abrirReenvioDocker(config, s.id);
  return {
    servidorId: s.id,
    nombre: s.nombre,
    docker: new Docker({ socketPath }),
    proceso: remotoDe(config, s.id),
    reposDir: `${RAIZ_SERVIDOR}/repos`,
    ficheros: ficherosPorSsh(remotoDe(config, s.id), RAIZ_SERVIDOR),
    git: { sshCommand: `ssh -F '${config}'`, host: aliasServidor(s.id) },
  };
}

export async function escanearHostKeys(
  datos: Pick<DatosConexion, "host" | "puerto">,
) {
  const salida = await ejecutar(
    "ssh-keyscan",
    ["-T", "10", "-p", String(datos.puerto), "--", datos.host],
    {},
  ).catch((err: unknown) =>
    err instanceof ErrorProceso ? err.salida : Promise.reject(err),
  );
  return parsearKeyscan(salida);
}
