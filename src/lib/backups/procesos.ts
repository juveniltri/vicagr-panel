import { spawn } from "node:child_process";

export type Proceso = {
  comando: string;
  args: string[];
  env?: Record<string, string>;
};

const LINEAS_ERROR = 15;

export class ErrorProceso extends Error {
  constructor(
    message: string,
    readonly codigo: number | null,
    readonly salida: string,
  ) {
    super(message);
    this.name = "ErrorProceso";
  }
}

export function entorno(extra?: Record<string, string>): NodeJS.ProcessEnv {
  return {
    NODE_ENV: process.env.NODE_ENV,
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "/tmp",
    ...extra,
  };
}

// PATH and HOME come from the panel; everything else the child needs is passed
// explicitly so secrets never leak between commands.
export function ejecutar(
  comando: string,
  args: string[],
  opciones: {
    env?: Record<string, string>;
    cwd?: string;
    signal?: AbortSignal;
    entrada?: string;
    // Abort when neither stdout nor stderr produce output for this long.
    inactividadMs?: number;
  },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(comando, args, {
      cwd: opciones.cwd,
      signal: opciones.signal,
      env: entorno(opciones.env),
    });
    // A process that exits without reading its stdin must not crash the panel.
    proc.stdin.on("error", () => {});
    proc.stdin.end(opciones.entrada);
    let stdout = "";
    let stderr = "";
    let inactivo = false;
    let vigilante: NodeJS.Timeout | undefined;
    const vigilar = () => {
      if (!opciones.inactividadMs) return;
      clearTimeout(vigilante);
      vigilante = setTimeout(() => {
        inactivo = true;
        proc.kill();
      }, opciones.inactividadMs);
    };
    vigilar();
    proc.stdout.on("data", (c: Buffer) => {
      stdout += c.toString();
      vigilar();
    });
    proc.stderr.on("data", (c: Buffer) => {
      stderr += c.toString();
      vigilar();
    });
    let cancelado = false;
    proc.on("error", (err) => {
      // Aborted: wait for "close" so the error keeps what the process said.
      if (err.name === "AbortError") cancelado = true;
      else {
        // spawn failures (ENOENT) may never emit "close".
        clearTimeout(vigilante);
        reject(err);
      }
    });
    proc.on("close", (codigo) => {
      clearTimeout(vigilante);
      if (inactivo)
        return reject(
          new ErrorProceso("El destino dejó de responder", codigo, stdout),
        );
      if (codigo === 0 && !cancelado) return resolve(stdout);
      const ultimas = stderr.trim().split("\n").slice(-LINEAS_ERROR).join("\n");
      const motivo = cancelado ? "cancelado" : `terminó con código ${codigo}`;
      const error = new ErrorProceso(
        `${comando} ${motivo}${ultimas ? `:\n${ultimas}` : ""}`,
        codigo,
        stdout,
      );
      // Keeps motivoDeFallo() recognising a cancellation.
      if (cancelado) error.name = "AbortError";
      reject(error);
    });
  });
}

type Resultado = { codigo: number | null; stderr: string; cancelado: boolean };

function lanzar(
  proceso: Proceso,
  recoger: boolean,
  signal: AbortSignal | undefined,
  alError: (err: Error) => void,
) {
  const proc = spawn(proceso.comando, proceso.args, {
    signal,
    env: entorno(proceso.env),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  if (recoger) proc.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
  proc.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
  let cancelado = false;
  proc.on("error", (err) => {
    if (err.name === "AbortError") cancelado = true;
    else alError(err);
  });
  const terminado = new Promise<Resultado>((resolve) => {
    proc.on("close", (codigo) => resolve({ codigo, stderr, cancelado }));
  });
  return { proc, terminado, salida: () => stdout };
}

// Pipes origen's stdout into destino's stdin; fails if either side fails.
export function encadenar(
  origen: Proceso,
  destino: Proceso,
  opciones: { signal?: AbortSignal },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const a = lanzar(origen, false, opciones.signal, reject);
    const b = lanzar(destino, true, opciones.signal, reject);
    a.proc.stdout.pipe(b.proc.stdin);
    // destino may exit before reading everything (EPIPE); its exit code tells.
    b.proc.stdin.on("error", () => {});
    a.proc.stdin.end();
    // Nobody reads origen any more: drain it so it can finish instead of blocking.
    // Unpipe first: a write to the closed stdin would pause origen again, for a
    // drain that never comes. If destino failed, what origen still produces
    // (a restic dump of a big snapshot) is useless: stop it.
    let destinoFallo = false;
    void b.terminado.then((rb) => {
      a.proc.stdout.unpipe(b.proc.stdin);
      a.proc.stdout.resume();
      if (rb.codigo !== 0 && !rb.cancelado && a.proc.exitCode === null) {
        destinoFallo = true;
        a.proc.kill();
      }
    });
    void Promise.all([a.terminado, b.terminado]).then(([ra, rb]) => {
      const falloDestino = rb.codigo !== 0 || rb.cancelado;
      const fallo: [Proceso, Resultado, string] | null =
        (ra.codigo !== 0 || ra.cancelado) && !destinoFallo
          ? [origen, ra, ""]
          : falloDestino
            ? [destino, rb, b.salida()]
            : null;
      if (!fallo) return resolve(b.salida());
      const [proceso, r, salida] = fallo;
      const cancelado = ra.cancelado || rb.cancelado;
      const ultimas = r.stderr
        .trim()
        .split("\n")
        .slice(-LINEAS_ERROR)
        .join("\n");
      const motivo = cancelado ? "cancelado" : `terminó con código ${r.codigo}`;
      const error = new ErrorProceso(
        `${proceso.comando} ${motivo}${ultimas ? `:\n${ultimas}` : ""}`,
        r.codigo,
        salida,
      );
      if (cancelado) error.name = "AbortError";
      reject(error);
    });
  });
}
