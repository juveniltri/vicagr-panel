import type { PayloadNotificacion } from "./index";

const ICONO = { exito: "✅", error: "❌", cancelado: "⏱️" } as const;
// Embed side colour: green / red / grey.
const COLOR = {
  exito: 0x22c55e,
  error: 0xef4444,
  cancelado: 0x9ca3af,
} as const;
// Discord rejects the whole message if an embed description exceeds this.
const MAX_DESCRIPCION_DISCORD = 4096;
const LINEAS_LOG = 20;

type Destino = "discord" | "slack" | "ntfy" | "generico";

// Discord and Slack answer 400 to anything that is not their own format, so
// the generic payload is kept only for custom endpoints.
function destinoDe(url: string): Destino {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return "generico";
  }
  if (/(^|\.)discord(app)?\.com$/.test(host)) return "discord";
  if (host === "hooks.slack.com") return "slack";
  // ntfy.sh or a self-hosted server named ntfy.<domain>.
  if (host === "ntfy.sh" || host.startsWith("ntfy.")) return "ntfy";
  return "generico";
}

// "Deploy error", "Backup exito", "Proyecto caído"…, shared by every channel.
// Falls and disk alerts have no branch or commit to show.
export function esAvisoDeEstado(p: PayloadNotificacion): boolean {
  return (
    p.evento === "servicio" || p.evento === "disco" || p.evento === "servidor"
  );
}

export function asuntoNotificacion(p: PayloadNotificacion): string {
  if (p.evento === "servidor")
    return p.resultado === "exito"
      ? "Servidor recuperado"
      : "Servidor sin conexión";
  if (p.evento === "disco")
    return p.resultado === "exito" ? "Disco recuperado" : "Disco casi lleno";
  if (p.evento === "servicio")
    return p.resultado === "exito" ? "Proyecto recuperado" : "Proyecto caído";
  return `${p.evento === "backup" ? "Backup" : "Deploy"} ${p.resultado}`;
}

function titulo(p: PayloadNotificacion): string {
  return `${ICONO[p.resultado]} ${asuntoNotificacion(p)} — ${p.clienteSlug} / ${p.proyectoNombre}`;
}

function bloqueLog(output: string): string {
  // A ``` inside the log would close the code block early.
  const log = output
    .split("\n")
    .slice(-LINEAS_LOG)
    .join("\n")
    .replaceAll("```", "'''");
  const max = MAX_DESCRIPCION_DISCORD - "```\n\n```".length;
  return `\`\`\`\n${log.length > max ? log.slice(-max) : log}\n\`\`\``;
}

const ETIQUETA_NTFY = {
  exito: "white_check_mark",
  error: "x",
  cancelado: "stopwatch",
} as const;

// Header values must be Latin-1; ntfy decodes RFC 2047 for anything else.
function cabeceraUtf8(valor: string): string {
  return `=?UTF-8?B?${Buffer.from(valor, "utf8").toString("base64")}?=`;
}

// ntfy shows the body as the message and takes title, icon and priority from
// headers. A failed deploy carries the end of its log to tell why.
function peticionNtfy(p: PayloadNotificacion): {
  headers: Record<string, string>;
  body: string;
} {
  const detalle = p.output.split("\n").slice(-LINEAS_LOG).join("\n").trim();
  const body = esAvisoDeEstado(p)
    ? detalle
    : [
        `Rama: ${p.rama} · Commit: ${p.sha ?? "—"}`,
        ...(p.resultado !== "exito" && detalle ? [detalle] : []),
      ].join("\n\n");
  return {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      Title: cabeceraUtf8(
        `${asuntoNotificacion(p)} — ${p.clienteSlug} / ${p.proyectoNombre}`,
      ),
      Tags: ETIQUETA_NTFY[p.resultado],
      ...(p.resultado === "error" && { Priority: "high" }),
    },
    body,
  };
}

function cuerpo(destino: Destino, p: PayloadNotificacion): unknown {
  if (destino === "slack") {
    return {
      text: esAvisoDeEstado(p)
        ? `${titulo(p)}\n${p.output}`
        : `${titulo(p)}\nRama: ${p.rama} · Commit: ${p.sha ?? "—"}`,
    };
  }
  if (destino === "discord") {
    return {
      embeds: [
        {
          title: titulo(p),
          color: COLOR[p.resultado],
          ...(!esAvisoDeEstado(p) && {
            fields: [
              { name: "Rama", value: p.rama, inline: true },
              { name: "Commit", value: p.sha ?? "—", inline: true },
            ],
          }),
          ...(p.output.trim() ? { description: bloqueLog(p.output) } : {}),
        },
      ],
    };
  }
  return p;
}

// What the destination says is wrong ("Cannot send an empty message"…), so the
// error shown in Configuración explains itself.
async function explicacion(res: Response): Promise<string | null> {
  let texto: string;
  try {
    texto = (await res.text()).trim();
  } catch {
    return null;
  }
  if (!texto) return null;
  try {
    const json: unknown = JSON.parse(texto);
    if (
      json &&
      typeof json === "object" &&
      "message" in json &&
      typeof json.message === "string"
    )
      return json.message;
  } catch {
    // not JSON: fall back to the raw text
  }
  return texto.slice(0, 200);
}

export async function enviarWebhook(
  url: string,
  payload: PayloadNotificacion,
): Promise<void> {
  const destino = destinoDe(url);
  const peticion =
    destino === "ntfy"
      ? peticionNtfy(payload)
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(cuerpo(destino, payload)),
        };
  const res = await fetch(url, { method: "POST", ...peticion });
  // The URL is left out on purpose: Discord/Slack webhook URLs embed their token.
  if (!res.ok) {
    const motivo = await explicacion(res);
    throw new Error(
      `El webhook respondió ${res.status}${motivo ? `: ${motivo}` : ""}`,
    );
  }
}
