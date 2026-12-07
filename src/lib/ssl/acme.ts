import { X509Certificate } from "node:crypto";
import { z } from "zod";
import { env } from "@/env";
import type { Destino } from "@/lib/destino";
import { destinoDe } from "@/lib/docker/destinoRemoto";
import { leerFicheroTraefik } from "@/lib/docker/traefik";

const acmeSchema = z.record(
  z.string(),
  z.object({
    Certificates: z
      .array(
        z.object({
          domain: z.object({
            main: z.string(),
            sans: z.array(z.string()).nullish(),
          }),
          certificate: z.string().optional(),
        }),
      )
      // null once Traefik has registered its ACME account but holds no certificate yet.
      .nullish(),
  }),
);

function fechaCaducidad(certificadoBase64: string | undefined): string | null {
  if (!certificadoBase64) return null;
  try {
    // Traefik stores the PEM chain base64-encoded; the leaf comes first.
    const cert = new X509Certificate(Buffer.from(certificadoBase64, "base64"));
    return new Date(cert.validTo).toISOString();
  } catch {
    return null;
  }
}

// acme.json comes through `docker exec`, so every page that shows certificates
// shares one in-flight read and reuses it for a minute. Failures are not cached
// so a Traefik restart recovers on the next request.
// One cache per Traefik: the Panel's (null) and each Servidor's.
const CACHE_MS = 60_000;
const caches = new Map<string | null, { contenido: string; expira: number }>();
const enCurso = new Map<string | null, Promise<string>>();

function leerAcme(destino?: Destino): Promise<string> {
  const clave = destino?.servidorId ?? null;
  const cache = caches.get(clave);
  if (cache && cache.expira > Date.now())
    return Promise.resolve(cache.contenido);
  let lectura = enCurso.get(clave);
  if (!lectura) {
    lectura = (
      destino
        ? leerFicheroTraefik(env.ACME_JSON_PATH, destino)
        : leerFicheroTraefik(env.ACME_JSON_PATH)
    )
      .then((contenido) => {
        caches.set(clave, { contenido, expira: Date.now() + CACHE_MS });
        return contenido;
      })
      .finally(() => {
        enCurso.delete(clave);
      });
    enCurso.set(clave, lectura);
  }
  return lectura;
}

export async function estadoCertificados(): Promise<"ok" | "error"> {
  try {
    const contenido = await leerAcme();
    // Traefik creates the file empty and only writes it with the first certificate.
    if (!contenido.trim()) return "ok";
    return acmeSchema.safeParse(JSON.parse(contenido)).success ? "ok" : "error";
  } catch {
    return "error";
  }
}

export async function leerCertificados(
  destino?: Destino,
): Promise<Record<string, { caducaEn: string | null }>> {
  try {
    const content = await leerAcme(destino);
    const parsed = acmeSchema.safeParse(JSON.parse(content));
    if (!parsed.success) return {};

    const resultado: Record<string, { caducaEn: string | null }> = {};
    for (const resolver of Object.values(parsed.data)) {
      for (const cert of resolver.Certificates ?? []) {
        const caducaEn = fechaCaducidad(cert.certificate);
        for (const dominio of [cert.domain.main, ...(cert.domain.sans ?? [])]) {
          resultado[dominio] = { caducaEn };
        }
      }
    }
    return resultado;
  } catch {
    return {};
  }
}

// A Servidor that does not answer shows its domains without a certificate
// instead of breaking the page.
export async function certificadosDelServidor(
  servidorId: string | null,
): Promise<Record<string, { caducaEn: string | null }>> {
  if (!servidorId) return leerCertificados();
  try {
    return await leerCertificados(await destinoDe({ servidorId }));
  } catch {
    return {};
  }
}
