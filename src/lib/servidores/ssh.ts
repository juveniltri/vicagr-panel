import { createHash } from "node:crypto";
import { z } from "zod";
import { citarSh } from "@/lib/backups/comandos";
import type { Proceso } from "@/lib/backups/procesos";

// What reaches ssh_config: a space or a newline there would add directives
// (ProxyCommand runs a command on the Panel).
const HOST =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|[0-9A-Fa-f:.]+)$/;
const USUARIO = /^[a-z_][a-z0-9_-]{0,31}$/;

export const datosConexionSchema = z.object({
  host: z.string().max(253).regex(HOST, "Host no válido"),
  puerto: z.number().int().min(1).max(65535),
  usuario: z.string().regex(USUARIO, "Usuario no válido"),
});

export type DatosConexion = z.infer<typeof datosConexionSchema>;

export type HostKey = { tipo: string; clave: string };

export const TIPOS_HOST_KEY = [
  "ssh-ed25519",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
  "ssh-rsa",
] as const;

export const aliasServidor = (id: string) => `srv-${id}`;

export function configSsh(
  servidor: DatosConexion & { id: string },
  dir: string,
): string {
  const { host, puerto, usuario } = datosConexionSchema.parse(servidor);
  const alias = aliasServidor(servidor.id);
  return [
    `Host ${alias}`,
    `  HostName ${host}`,
    `  Port ${puerto}`,
    `  User ${usuario}`,
    `  HostKeyAlias ${alias}`,
    `  UserKnownHostsFile ${dir}/${alias}.known_hosts`,
    "  StrictHostKeyChecking yes",
    "  UpdateHostKeys no",
    // The public key file picks which of the agent's keys is offered.
    `  IdentityFile ${dir}/${alias}.pub`,
    "  IdentitiesOnly yes",
    `  IdentityAgent ${dir}/agent.sock`,
    "  BatchMode yes",
    "  PasswordAuthentication no",
    "  KbdInteractiveAuthentication no",
    "  ControlMaster auto",
    `  ControlPath ${dir}/${alias}.ctl`,
    "  ControlPersist 600",
    "  StreamLocalBindUnlink yes",
    "  ConnectTimeout 10",
    "  ServerAliveInterval 15",
    "  ServerAliveCountMax 3",
    "",
  ].join("\n");
}

export const lineaKnownHosts = (id: string, { tipo, clave }: HostKey) =>
  `${aliasServidor(id)} ${tipo} ${clave}\n`;

export function huellaSha256(clave: string): string {
  const digest = createHash("sha256")
    .update(Buffer.from(clave, "base64"))
    .digest("base64")
    .replace(/=+$/, "");
  return `SHA256:${digest}`;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function parsearKeyscan(
  salida: string,
): Array<HostKey & { huella: string }> {
  const claves = salida
    .split("\n")
    .map((linea) => linea.trim().split(/\s+/))
    .filter(
      ([, tipo, clave]) =>
        (TIPOS_HOST_KEY as readonly string[]).includes(tipo) &&
        BASE64.test(clave ?? ""),
    )
    .map(([, tipo, clave]) => ({ tipo, clave, huella: huellaSha256(clave) }));
  const orden = (tipo: string) =>
    (TIPOS_HOST_KEY as readonly string[]).indexOf(tipo);
  return claves.sort((a, b) => orden(a.tipo) - orden(b.tipo));
}

// The remote shell joins the words again, so each one is quoted.
export function procesoRemoto(config: string, id: string, p: Proceso): Proceso {
  const entorno = Object.entries(p.env ?? {}).map(([k, v]) => `${k}=${v}`);
  const palabras = [
    ...(entorno.length ? ["env", ...entorno] : []),
    p.comando,
    ...p.args,
  ];
  return {
    comando: "ssh",
    args: [
      "-F",
      config,
      aliasServidor(id),
      "--",
      palabras.map(citarSh).join(" "),
    ],
  };
}

export const socketDocker = (id: string, dir: string) =>
  `${dir}/${aliasServidor(id)}.docker.sock`;

// Added to the running master connection: dockerode then talks to the
// Servidor's daemon through a local socket, as it does with the local one.
export function procesoReenvioDocker(
  config: string,
  id: string,
  dir: string,
): Proceso {
  return {
    comando: "ssh",
    args: [
      "-F",
      config,
      "-O",
      "forward",
      "-L",
      `${socketDocker(id, dir)}:/var/run/docker.sock`,
      aliasServidor(id),
    ],
  };
}

export type ErrorSsh =
  | "no_responde"
  | "host_key_cambiada"
  | "host_key_desconocida"
  | "autenticacion"
  | "otro";

export function clasificarErrorSsh(stderr: string): ErrorSsh {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/.test(stderr))
    return "host_key_cambiada";
  if (/Host key verification failed/.test(stderr))
    return "host_key_desconocida";
  if (/Permission denied \(/.test(stderr)) return "autenticacion";
  if (
    /Connection timed out|Connection refused|Could not resolve hostname|No route to host|Network is unreachable/.test(
      stderr,
    )
  )
    return "no_responde";
  return "otro";
}
