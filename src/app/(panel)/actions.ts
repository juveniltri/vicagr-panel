"use server";

import { signOut } from "@/lib/auth";
import { createServerCaller } from "@/server/caller";
import type { DestinoInput } from "@/server/routers/backups";
import type { MiddlewaresEntrada } from "@/lib/schemas/middlewares";
import type { ConfiguracionProxy } from "@/lib/schemas/proxy";

function parseTRPCError(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  try {
    const parsed: unknown = JSON.parse(err.message);
    if (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      typeof (parsed[0] as Record<string, unknown>).message === "string"
    ) {
      return (parsed[0] as Record<string, unknown>).message as string;
    }
  } catch {
    // not JSON
  }
  return err.message;
}

export async function logoutAction() {
  await signOut({ redirectTo: "/login" });
}

export async function iniciarAction(id: string, servicio?: string) {
  try {
    const api = await createServerCaller();
    await api.proyectos.iniciar({ id, servicio });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al iniciar") };
  }
}

export async function detenerAction(id: string, servicio?: string) {
  try {
    const api = await createServerCaller();
    await api.proyectos.detener({ id, servicio });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al detener") };
  }
}

export async function restartAction(id: string, servicio?: string) {
  try {
    const api = await createServerCaller();
    await api.proyectos.restart({ id, servicio });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al reiniciar") };
  }
}

export async function crearClienteAction(slug: string, nombre: string) {
  try {
    const api = await createServerCaller();
    await api.clientes.crear({ slug, nombre });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al crear cliente") };
  }
}

export async function editarClienteAction(id: string, nombre: string) {
  try {
    const api = await createServerCaller();
    await api.clientes.editar({ id, nombre });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al editar cliente") };
  }
}

export async function eliminarClienteAction(id: string) {
  try {
    const api = await createServerCaller();
    await api.clientes.eliminar({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al eliminar cliente") };
  }
}

export async function crearProyectoAction(
  clienteId: string,
  nombre: string,
  dominio: string | undefined,
  repositorioUrl?: string,
  rama?: string,
  tipo?: string,
  puerto?: number,
  imagenUrl?: string,
  dockerfilePath?: string,
  buildCommand?: string,
  startCommand?: string,
  plantilla?: "wordpress",
  servidorId?: string,
) {
  try {
    const api = await createServerCaller();
    await api.proyectos.crear({
      plantilla,
      servidorId,
      clienteId,
      nombre,
      dominio,
      repositorioUrl,
      rama,
      tipo: tipo as "compose" | "dockerfile" | "image" | "nodejs" | undefined,
      puerto,
      imagenUrl,
      dockerfilePath,
      buildCommand,
      startCommand,
    });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al crear proyecto") };
  }
}

export async function editarProyectoAction(
  id: string,
  nombre: string,
  repositorioUrl?: string,
  rama?: string,
  tipo?: string,
  puerto?: number,
  imagenUrl?: string,
  dockerfilePath?: string,
  buildCommand?: string,
  startCommand?: string,
  limites?: { limiteMemoriaMb: number; limiteCpus: number },
) {
  try {
    const api = await createServerCaller();
    await api.proyectos.editar({
      ...limites,
      id,
      nombre,
      repositorioUrl,
      rama,
      tipo: tipo as "compose" | "dockerfile" | "image" | "nodejs" | undefined,
      puerto,
      imagenUrl,
      dockerfilePath,
      buildCommand,
      startCommand,
    });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al editar proyecto") };
  }
}

export async function deployProyectoAction(id: string) {
  try {
    const api = await createServerCaller();
    await api.proyectos.deploy({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al hacer deploy") };
  }
}

export async function cancelarDeployAction(id: string) {
  try {
    const api = await createServerCaller();
    await api.proyectos.cancelarDeploy({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al cancelar el deploy") };
  }
}

export async function toggleAutoDeployAction(id: string) {
  try {
    const api = await createServerCaller();
    await api.proyectos.toggleAutoDeploy({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al cambiar auto-deploy") };
  }
}

export async function generarSecretoWebhookAction(id: string) {
  try {
    const api = await createServerCaller();
    return await api.proyectos.generarSecretoWebhook({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al generar el secreto") };
  }
}

export async function quitarSecretoWebhookAction(id: string) {
  try {
    const api = await createServerCaller();
    await api.proyectos.quitarSecretoWebhook({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al quitar el secreto") };
  }
}

export async function eliminarProyectoAction(
  id: string,
  borrarCopias: boolean = false,
  borrarDatos: boolean = false,
) {
  try {
    const api = await createServerCaller();
    await api.proyectos.eliminar({ id, borrarCopias, borrarDatos });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al eliminar proyecto") };
  }
}

export async function crearVariableAction(
  proyectoId: string,
  clave: string,
  valor: string,
  enBuildTime: boolean = false,
) {
  try {
    const api = await createServerCaller();
    await api.variables.crear({ proyectoId, clave, valor, enBuildTime });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al crear variable") };
  }
}

export async function toggleBuildTimeAction(id: string, enBuildTime: boolean) {
  try {
    const api = await createServerCaller();
    await api.variables.toggleBuildTime({ id, enBuildTime });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al actualizar variable") };
  }
}

export async function importarVariablesAction(
  proyectoId: string,
  contenido: string,
) {
  try {
    const api = await createServerCaller();
    return await api.variables.importar({ proyectoId, contenido });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al importar variables") };
  }
}

export async function actualizarVariableAction(id: string, valor: string) {
  try {
    const api = await createServerCaller();
    await api.variables.actualizar({ id, valor });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al actualizar variable") };
  }
}

export async function eliminarVariableAction(id: string) {
  try {
    const api = await createServerCaller();
    await api.variables.eliminar({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al eliminar variable") };
  }
}

export async function revelarVariableAction(
  id: string,
): Promise<{ valor: string } | { error: string }> {
  try {
    const api = await createServerCaller();
    return await api.variables.revelar({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al revelar variable") };
  }
}

export async function rollbackAction(deployId: string) {
  try {
    const api = await createServerCaller();
    await api.proyectos.rollback({ deployId });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al hacer rollback") };
  }
}

export async function crearCredencialAction(
  nombre: string,
  clavePublica: string,
  clavePrivada: string,
) {
  try {
    const api = await createServerCaller();
    await api.credenciales.crear({ nombre, clavePublica, clavePrivada });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al crear credencial") };
  }
}

export async function eliminarCredencialAction(id: string) {
  try {
    const api = await createServerCaller();
    await api.credenciales.eliminar({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al eliminar credencial") };
  }
}

type DatosServidor = {
  nombre: string;
  host: string;
  puerto: number;
  usuario: string;
  credencialId: string;
};
type HostKeyServidor = { tipo: string; clave: string };

export async function escanearServidorAction(host: string, puerto: number) {
  try {
    const api = await createServerCaller();
    return { claves: await api.servidores.escanear({ host, puerto }) };
  } catch (err) {
    return { error: parseTRPCError(err, "No se pudo leer la host key") };
  }
}

export async function crearServidorAction(
  datos: DatosServidor,
  hostKey: HostKeyServidor,
) {
  try {
    const api = await createServerCaller();
    return await api.servidores.crear({
      ...datos,
      hostKey: hostKey as Parameters<typeof api.servidores.crear>[0]["hostKey"],
    });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al crear el servidor") };
  }
}

export async function editarServidorAction(
  id: string,
  datos: DatosServidor,
  hostKey?: HostKeyServidor,
) {
  try {
    const api = await createServerCaller();
    await api.servidores.editar({
      id,
      ...datos,
      hostKey: hostKey as Parameters<
        typeof api.servidores.editar
      >[0]["hostKey"],
    });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al editar el servidor") };
  }
}

export async function aceptarHostKeyServidorAction(
  id: string,
  hostKey: HostKeyServidor,
) {
  try {
    const api = await createServerCaller();
    await api.servidores.aceptarHostKey({
      id,
      hostKey: hostKey as Parameters<
        typeof api.servidores.aceptarHostKey
      >[0]["hostKey"],
    });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al aceptar la host key") };
  }
}

export async function probarServidorAction(id: string) {
  try {
    const api = await createServerCaller();
    return await api.servidores.probar({ id });
  } catch (err) {
    return {
      ok: false as const,
      paso: "conexion" as const,
      error: "otro",
      mensaje: parseTRPCError(err, "Error al probar la conexión"),
    };
  }
}

export async function reconectarServidorAction(id: string) {
  try {
    const api = await createServerCaller();
    return await api.servidores.reconectar({ id });
  } catch (err) {
    return {
      ok: false as const,
      paso: "conexion" as const,
      error: "otro",
      mensaje: parseTRPCError(err, "Error al reconectar"),
    };
  }
}

export async function prepararServidorAction(id: string) {
  try {
    const api = await createServerCaller();
    return await api.servidores.preparar({ id });
  } catch (err) {
    return {
      ok: false as const,
      mensaje: parseTRPCError(err, "Error al preparar el servidor"),
    };
  }
}

export async function eliminarServidorAction(id: string) {
  try {
    const api = await createServerCaller();
    await api.servidores.eliminar({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al eliminar el servidor") };
  }
}

export async function asignarCredencialAction(
  proyectoId: string,
  credencialId: string | null,
) {
  try {
    const api = await createServerCaller();
    await api.proyectos.asignarCredencial({ id: proyectoId, credencialId });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al asignar credencial") };
  }
}

export async function guardarConfiguracionDeploysAction(
  timeoutMinutos: number,
  sondeoMinutos: number,
) {
  try {
    const api = await createServerCaller();
    await api.configuracion.guardarDeploys({ timeoutMinutos, sondeoMinutos });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al guardar la configuración") };
  }
}

export async function guardarWebhookAction(
  habilitado: boolean,
  url: string | undefined,
) {
  try {
    const api = await createServerCaller();
    await api.configuracion.guardar({ webhook: { habilitado, url } });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al guardar webhook") };
  }
}

export async function guardarEmailAction(
  habilitado: boolean,
  config?: {
    smtpHost?: string;
    smtpPort?: number;
    smtpUser?: string;
    smtpPass?: string;
    remitente?: string;
    destinatario?: string;
  },
) {
  try {
    const api = await createServerCaller();
    await api.configuracion.guardar({
      email: { habilitado, ...config },
    });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al guardar email") };
  }
}

export async function probarEmailAction(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  try {
    const api = await createServerCaller();
    return await api.configuracion.probarEmail();
  } catch (err) {
    return {
      ok: false,
      error: parseTRPCError(err, "Error al enviar el correo de prueba"),
    };
  }
}

export async function crearVolumenAction(
  proyectoId: string,
  nombre: string,
  rutaContenedor: string,
) {
  try {
    const api = await createServerCaller();
    return await api.volumenes.crear({ proyectoId, nombre, rutaContenedor });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al crear volumen") };
  }
}

export async function eliminarVolumenAction(id: string) {
  try {
    const api = await createServerCaller();
    await api.volumenes.eliminar({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al eliminar volumen") };
  }
}

export async function crearUsuarioAction(
  email: string,
  nombre: string,
  password: string,
) {
  try {
    const api = await createServerCaller();
    return await api.usuarios.crear({ email, nombre, password });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al crear usuario") };
  }
}

export async function actualizarUsuarioAction(
  id: string,
  nombre: string,
  email: string,
) {
  try {
    const api = await createServerCaller();
    return await api.usuarios.actualizar({ id, nombre, email });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al actualizar usuario") };
  }
}

export async function cambiarPasswordAction(id: string, password: string) {
  try {
    const api = await createServerCaller();
    await api.usuarios.cambiarPassword({ id, password });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al cambiar contraseña") };
  }
}

export async function vincularOidcAction(id: string, sub: string | null) {
  try {
    const api = await createServerCaller();
    await api.usuarios.vincularOidc({ id, sub });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al vincular con Pocket ID") };
  }
}

export async function eliminarUsuarioAction(id: string) {
  try {
    const api = await createServerCaller();
    await api.usuarios.eliminar({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al eliminar usuario") };
  }
}

export async function guardarComposeAction(id: string, composeContent: string) {
  try {
    const api = await createServerCaller();
    await api.proyectos.guardarCompose({ id, composeContent });
    return {};
  } catch (err) {
    return { error: parseTRPCError(err, "Error al guardar compose") };
  }
}

export async function cargarVariablesAction(
  proyectoId: string,
): Promise<{ contenido: string } | { error: string }> {
  try {
    const api = await createServerCaller();
    const vars = await api.variables.listarConValores({ proyectoId });
    const contenido = vars
      .map(({ clave, valor }) => `${clave}=${valor}`)
      .join("\n");
    return { contenido };
  } catch (err) {
    return { error: parseTRPCError(err, "Error al cargar variables") };
  }
}

export async function sincronizarVariablesAction(
  proyectoId: string,
  contenido: string,
): Promise<
  | { guardadas: number; eliminadas: number; invalidas: string[] }
  | { error: string }
> {
  try {
    const api = await createServerCaller();
    return await api.variables.sincronizar({ proyectoId, contenido });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al sincronizar variables") };
  }
}

export async function cargarComposeDesdeRepoAction(
  id: string,
): Promise<{ composeContent: string } | { error: string }> {
  try {
    const api = await createServerCaller();
    return await api.proyectos.cargarComposeDesdeRepo({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al cargar compose del repo") };
  }
}

export async function guardarTelegramAction(
  habilitado: boolean,
  botToken: string | undefined,
  chatId: string | undefined,
) {
  try {
    const api = await createServerCaller();
    await api.configuracion.guardar({
      telegram: { habilitado, botToken, chatId },
    });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al guardar Telegram") };
  }
}

export async function guardarDestinoBackupAction(input: DestinoInput) {
  try {
    const api = await createServerCaller();
    return await api.backups.guardarDestino(input);
  } catch (err) {
    return { error: parseTRPCError(err, "No se pudo guardar el destino") };
  }
}

export async function obtenerKitBackupAction() {
  try {
    const api = await createServerCaller();
    return await api.backups.obtenerKit();
  } catch (err) {
    return { error: parseTRPCError(err, "No se pudo obtener el kit") };
  }
}

export async function confirmarClaveBackupAction() {
  try {
    const api = await createServerCaller();
    await api.backups.confirmarClave();
  } catch (err) {
    return { error: parseTRPCError(err, "No se pudo confirmar") };
  }
}

export async function guardarProgramacionBackupAction(
  habilitado: boolean,
  hora: number,
) {
  try {
    const api = await createServerCaller();
    await api.backups.guardarProgramacion({ habilitado, hora });
  } catch (err) {
    return {
      error: parseTRPCError(err, "No se pudo guardar la programación"),
    };
  }
}

export async function guardarRetencionBackupAction(retencion: {
  diarias: number;
  semanales: number;
  mensuales: number;
}) {
  try {
    const api = await createServerCaller();
    await api.backups.guardarRetencion(retencion);
  } catch (err) {
    return {
      error: parseTRPCError(err, "No se pudo guardar la retención"),
    };
  }
}

export async function lanzarCopiaBackupAction() {
  try {
    const api = await createServerCaller();
    return await api.backups.lanzarCopia();
  } catch (err) {
    return { error: parseTRPCError(err, "No se pudo lanzar la copia") };
  }
}

export async function restaurarBackupAction(
  snapshotId: string,
  confirmacion: string,
) {
  try {
    const api = await createServerCaller();
    return await api.backups.restaurar({
      snapshotId,
      // Zod in the router rejects anything other than "RESTAURAR".
      confirmacion: confirmacion as "RESTAURAR",
    });
  } catch (err) {
    return {
      error: parseTRPCError(err, "No se pudo iniciar la restauración"),
    };
  }
}

export type DatosRuta = {
  dominio: string;
  path: string;
  servicio: string | null;
  puerto?: number;
  redireccionWww: "ninguna" | "a_raiz" | "a_www";
  cloudflare?: boolean;
  soloCloudflare?: boolean;
  middlewares?: MiddlewaresEntrada;
};

export async function crearRutaAction(proyectoId: string, datos: DatosRuta) {
  try {
    const api = await createServerCaller();
    await api.rutas.crear({ proyectoId, ...datos });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al añadir el dominio") };
  }
}

export async function editarRutaAction(id: string, datos: DatosRuta) {
  try {
    const api = await createServerCaller();
    await api.rutas.editar({ id, ...datos });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al guardar el dominio") };
  }
}

export async function eliminarRutaAction(id: string) {
  try {
    const api = await createServerCaller();
    await api.rutas.eliminar({ id });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al eliminar el dominio") };
  }
}

export async function copiarMiddlewaresAction(
  desdeId: string,
  haciaId: string,
) {
  try {
    const api = await createServerCaller();
    await api.rutas.copiarMiddlewares({ desdeId, haciaId });
  } catch (err) {
    return { error: parseTRPCError(err, "Error al copiar los middlewares") };
  }
}

export async function obtenerProxyAction() {
  try {
    const api = await createServerCaller();
    return await api.proxy.obtener();
  } catch (err) {
    return {
      error: parseTRPCError(err, "Error al leer la configuración del Proxy"),
    };
  }
}

// tokenCloudflare: undefined keeps the stored one, null removes it.
export async function aplicarProxyAction(
  config: ConfiguracionProxy,
  tokenCloudflare?: string | null,
) {
  try {
    const api = await createServerCaller();
    return await api.proxy.aplicar({ ...config, tokenCloudflare });
  } catch (err) {
    return {
      error: parseTRPCError(err, "Error al aplicar la configuración del Proxy"),
    };
  }
}

export async function logProxyAction() {
  const api = await createServerCaller();
  return api.proxy.log();
}

export async function rangosCloudflareAction() {
  try {
    const api = await createServerCaller();
    return { rangos: await api.proxy.rangosCloudflare() };
  } catch (err) {
    return {
      error: parseTRPCError(err, "No se pudo descargar la lista de Cloudflare"),
    };
  }
}

export async function cancelarBackupAction() {
  try {
    const api = await createServerCaller();
    await api.backups.cancelar();
  } catch (err) {
    return { error: parseTRPCError(err, "No se pudo cancelar la operación") };
  }
}

export async function habilitarProyectoBackupAction(
  proyectoId: string,
  habilitado: boolean,
) {
  try {
    const api = await createServerCaller();
    await api.backups.habilitarProyecto({ proyectoId, habilitado });
  } catch (err) {
    return { error: parseTRPCError(err, "No se pudo guardar el cambio") };
  }
}

export async function marcarElementoBackupAction(
  proyectoId: string,
  clave: string,
  incluido: boolean,
) {
  try {
    const api = await createServerCaller();
    await api.backups.marcarElemento({ proyectoId, clave, incluido });
  } catch (err) {
    return { error: parseTRPCError(err, "No se pudo guardar el cambio") };
  }
}

export async function copiarProyectoBackupAction(proyectoId: string) {
  try {
    const api = await createServerCaller();
    await api.backups.copiarProyecto({ proyectoId });
  } catch (err) {
    return { error: parseTRPCError(err, "No se pudo lanzar la copia") };
  }
}

export async function restaurarProyectoBackupAction(
  proyectoId: string,
  copiaId: string,
  claves: string[],
  confirmacion: string,
) {
  try {
    const api = await createServerCaller();
    await api.backups.restaurarProyecto({
      proyectoId,
      copiaId,
      claves,
      confirmacion,
    });
  } catch (err) {
    return {
      error: parseTRPCError(err, "No se pudo iniciar la restauración"),
    };
  }
}
