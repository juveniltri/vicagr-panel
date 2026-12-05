import type { Proceso } from "@/lib/backups/procesos";
import { clasificarErrorSsh, type DatosConexion } from "./ssh";

export type Ejecutor = (
  p: Proceso,
  entrada?: string,
) => Promise<{ codigo: number | null; stdout: string; stderr: string }>;

export type PasoPrueba =
  "conexion" | "docker" | "compose" | "git" | "escritura";

export type ResultadoPrueba =
  | { ok: true; dockerVersion: string }
  | { ok: false; paso: PasoPrueba; error: string; mensaje: string };

export const CARPETAS_SERVIDOR = [
  "/var/vicagr/repos",
  "/var/vicagr/traefik/dynamic",
  "/var/vicagr/traefik/static",
];

const ultimaLinea = (texto: string) =>
  texto
    .trim()
    .replace(/^[\s\S]*\n/, "")
    .trim();

function fallo(paso: PasoPrueba, error: string, mensaje: string) {
  return { ok: false as const, paso, error, mensaje };
}

export function falloConexion(s: DatosConexion, stderr: string) {
  const error = clasificarErrorSsh(stderr);
  const mensajes: Record<typeof error, string> = {
    no_responde: `No responde: ${s.host}:${s.puerto} no acepta conexiones (apagado, cortafuegos o Tailscale caído).`,
    host_key_desconocida:
      "Host key desconocida: acepta la huella del servidor antes de conectar.",
    host_key_cambiada:
      "Host key cambiada: el servidor presenta otra clave. Puede ser un VPS reinstalado o una suplantación: compara la huella con la consola del proveedor antes de aceptarla.",
    autenticacion: `Clave rechazada para el usuario ${s.usuario}: falta la clave pública del Panel en su authorized_keys.`,
    otro: `No se pudo conectar: ${ultimaLinea(stderr)}`,
  };
  return fallo("conexion", error, mensajes[error]);
}

function falloDocker(s: DatosConexion, codigo: number | null, stderr: string) {
  if (codigo === 127 || /docker: not found|command not found/.test(stderr))
    return fallo(
      "docker",
      "sin_docker",
      "Docker no está instalado en el servidor.",
    );
  if (/permission denied.*docker/i.test(stderr))
    return fallo(
      "docker",
      "sin_permiso_docker",
      `Sin permiso sobre Docker: añade ${s.usuario} al grupo docker y vuelve a probar.`,
    );
  if (/Cannot connect to the Docker daemon/.test(stderr))
    return fallo(
      "docker",
      "docker_parado",
      "Docker está instalado pero no está en marcha.",
    );
  return fallo("docker", "otro", `Docker falló: ${ultimaLinea(stderr)}`);
}

// Stops at the first step that fails, so the message names one cause.
export async function probarConexion(
  servidor: DatosConexion,
  remoto: (p: Proceso) => Proceso,
  ejecutar: Ejecutor,
): Promise<ResultadoPrueba> {
  const en = (comando: string, ...args: string[]) =>
    ejecutar(remoto({ comando, args }));

  let conexion;
  try {
    conexion = await en("true");
  } catch (err) {
    return falloConexion(servidor, String((err as Error).message));
  }
  if (conexion.codigo !== 0) return falloConexion(servidor, conexion.stderr);

  const docker = await en(
    "docker",
    "version",
    "--format",
    "{{.Server.Version}}",
  );
  if (docker.codigo !== 0)
    return falloDocker(servidor, docker.codigo, docker.stderr);

  if ((await en("docker", "compose", "version", "--short")).codigo !== 0)
    return fallo("compose", "sin_compose", "Falta el plugin docker compose.");

  if ((await en("git", "--version")).codigo !== 0)
    return fallo("git", "sin_git", "Falta git en el servidor.");

  for (const carpeta of CARPETAS_SERVIDOR)
    if ((await en("test", "-w", carpeta)).codigo !== 0)
      return fallo(
        "escritura",
        "sin_escritura",
        `Sin permiso de escritura en ${carpeta}: créala con propietario ${servidor.usuario}.`,
      );

  return { ok: true, dockerVersion: docker.stdout.trim() };
}
