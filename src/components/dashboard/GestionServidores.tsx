"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  aceptarHostKeyServidorAction,
  crearServidorAction,
  editarServidorAction,
  eliminarServidorAction,
  escanearServidorAction,
  prepararServidorAction,
  probarServidorAction,
  reconectarServidorAction,
} from "@/app/(panel)/actions";
import { formatHace } from "@/lib/formatHace";
import type { MetricasSistema } from "@/lib/system/metrics";

export type ServidorFila = {
  id: string;
  nombre: string;
  host: string;
  puerto: number;
  usuario: string;
  credencialId: string;
  credencialNombre: string;
  hostKeyTipo: string;
  huella: string;
  ultimoContactoEn: Date | null;
  ultimoError: string | null;
  dockerVersion: string | null;
  metricas: MetricasSistema | null;
  contenedores: number | null;
  preparadoEn: Date | null;
};

type Credencial = { id: string; nombre: string };
type HostKey = { tipo: string; clave: string; huella: string };
type Prueba =
  | { ok: true; dockerVersion: string }
  | { ok: false; error: string; mensaje: string };
type Preparacion =
  "preparando" | { ok: true } | { ok: false; mensaje: string; log?: string };

const ERRORES_HOST_KEY = ["host_key_cambiada", "host_key_desconocida"];

export function GestionServidores({
  servidores,
  credenciales,
}: {
  servidores: ServidorFila[];
  credenciales: Credencial[];
}) {
  const router = useRouter();
  const [formulario, setFormulario] = useState<"alta" | string | null>(null);
  const [pruebas, setPruebas] = useState<Record<string, Prueba | "probando">>(
    {},
  );
  const [preparaciones, setPreparaciones] = useState<
    Record<string, Preparacion>
  >({});
  const [confirmarBorrado, setConfirmarBorrado] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function probar(id: string, reconectar = false) {
    setPruebas((p) => ({ ...p, [id]: "probando" }));
    const resultado = await (reconectar
      ? reconectarServidorAction(id)
      : probarServidorAction(id));
    setPruebas((p) => ({ ...p, [id]: resultado }));
    router.refresh();
  }

  async function preparar(id: string) {
    setPreparaciones((p) => ({ ...p, [id]: "preparando" }));
    const resultado = await prepararServidorAction(id);
    setPreparaciones((p) => ({ ...p, [id]: resultado }));
    router.refresh();
  }

  async function eliminar(id: string) {
    setError(null);
    const r = await eliminarServidorAction(id);
    if (r?.error) return setError(r.error);
    setConfirmarBorrado(null);
    router.refresh();
  }

  const editando = servidores.find((s) => s.id === formulario);

  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="font-body text-xs text-state-error">
          {error}
        </p>
      )}

      <ul className="flex flex-col border border-border rounded-[var(--radius-md)] divide-y divide-border">
        <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
          <span className="font-body text-sm text-text-primary">local</span>
          <span className="font-body text-xs text-text-muted">
            La máquina del Panel · siempre disponible
          </span>
        </li>
        {servidores.map((s) => (
          <FilaServidor
            key={s.id}
            servidor={s}
            prueba={pruebas[s.id]}
            preparacion={preparaciones[s.id]}
            confirmandoBorrado={confirmarBorrado === s.id}
            onProbar={() => probar(s.id)}
            onReconectar={() => probar(s.id, true)}
            onPreparar={() => preparar(s.id)}
            onEditar={() => setFormulario(s.id)}
            onBorrar={() => setConfirmarBorrado(s.id)}
            onConfirmarBorrado={() => eliminar(s.id)}
            onCancelarBorrado={() => setConfirmarBorrado(null)}
            onHostKeyAceptada={() => probar(s.id)}
          />
        ))}
      </ul>

      {formulario ? (
        <FormServidor
          key={formulario}
          inicial={editando}
          credenciales={credenciales}
          onCancelar={() => setFormulario(null)}
          onGuardado={(id) => {
            setFormulario(null);
            void probar(id);
          }}
        />
      ) : (
        <div>
          <Btn primary onClick={() => setFormulario("alta")}>
            + Servidor
          </Btn>
        </div>
      )}
    </div>
  );
}

function FilaServidor({
  servidor: s,
  prueba,
  preparacion,
  confirmandoBorrado,
  onProbar,
  onReconectar,
  onPreparar,
  onEditar,
  onBorrar,
  onConfirmarBorrado,
  onCancelarBorrado,
  onHostKeyAceptada,
}: {
  servidor: ServidorFila;
  prueba: Prueba | "probando" | undefined;
  preparacion: Preparacion | undefined;
  confirmandoBorrado: boolean;
  onProbar: () => void;
  onReconectar: () => void;
  onPreparar: () => void;
  onEditar: () => void;
  onBorrar: () => void;
  onConfirmarBorrado: () => void;
  onCancelarBorrado: () => void;
  onHostKeyAceptada: () => void;
}) {
  const fallo =
    prueba && prueba !== "probando" && !prueba.ok ? prueba : undefined;
  const ocupado = prueba === "probando" || preparacion === "preparando";
  const sinConexion =
    !!fallo || ((!prueba || prueba === "probando") && !!s.ultimoError);
  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="font-body text-sm text-text-primary">{s.nombre}</span>
        <span className="font-mono text-xs text-text-secondary">
          {s.usuario}@{s.host}:{s.puerto}
        </span>
        <Estado servidor={s} prueba={prueba} />
        <div className="ml-auto flex gap-2">
          {confirmandoBorrado ? (
            <>
              <span className="font-body text-xs text-state-error">
                ¿Eliminar?
              </span>
              <Btn onClick={onConfirmarBorrado}>Confirmar</Btn>
              <Btn onClick={onCancelarBorrado}>Cancelar</Btn>
            </>
          ) : (
            <>
              {sinConexion ? (
                <Btn onClick={onReconectar} disabled={ocupado}>
                  {prueba === "probando" ? "Reconectando…" : "Reconectar"}
                </Btn>
              ) : (
                <Btn onClick={onProbar} disabled={ocupado}>
                  {prueba === "probando" ? "Probando…" : "Probar conexión"}
                </Btn>
              )}
              <Btn onClick={onPreparar} disabled={ocupado}>
                {preparacion === "preparando"
                  ? "Preparando…"
                  : "Preparar servidor"}
              </Btn>
              <Btn onClick={onEditar}>Editar</Btn>
              <Btn onClick={onBorrar} aria-label={`Eliminar ${s.nombre}`}>
                Eliminar
              </Btn>
            </>
          )}
        </div>
      </div>
      <Recursos servidor={s} />
      <span className="font-mono text-[11px] text-text-muted break-all">
        {s.hostKeyTipo} {s.huella} · clave {s.credencialNombre}
      </span>
      <ResultadoPreparar preparacion={preparacion} />
      {fallo && (
        <p role="alert" className="font-body text-xs text-state-error">
          {fallo.mensaje}
        </p>
      )}
      {fallo && ERRORES_HOST_KEY.includes(fallo.error) && (
        <AceptarHostKey servidor={s} onAceptada={onHostKeyAceptada} />
      )}
    </li>
  );
}

function Recursos({ servidor: s }: { servidor: ServidorFila }) {
  const m = s.metricas;
  const partes = [
    ...(m
      ? [
          `CPU ${Math.round(m.cpu)} %`,
          `RAM ${m.ram.usado}/${m.ram.total} GB`,
          `Disco ${m.disco.usado}/${m.disco.total} GB`,
        ]
      : []),
    ...(s.contenedores !== null
      ? [
          `${s.contenedores} contenedor${s.contenedores === 1 ? "" : "es"} en marcha`,
        ]
      : []),
    s.preparadoEn
      ? `Traefik preparado ${formatHace(new Date(s.preparadoEn))}`
      : "Sin preparar",
  ];
  return (
    <span className="font-body text-xs text-text-secondary">
      {partes.join(" · ")}
    </span>
  );
}

function ResultadoPreparar({
  preparacion,
}: {
  preparacion: Preparacion | undefined;
}) {
  if (!preparacion || preparacion === "preparando") return null;
  if (preparacion.ok)
    return (
      <p role="status" className="font-body text-xs text-state-running">
        Servidor preparado: red vicagr-net creada y Traefik en marcha.
      </p>
    );
  return (
    <div className="flex flex-col gap-1">
      <p role="alert" className="font-body text-xs text-state-error">
        {preparacion.mensaje}
      </p>
      {preparacion.log && (
        <pre className="max-h-48 overflow-auto rounded-[var(--radius-sm)] bg-elevated p-2 font-mono text-[11px] text-text-secondary whitespace-pre-wrap">
          {preparacion.log}
        </pre>
      )}
    </div>
  );
}

function Estado({
  servidor: s,
  prueba,
}: {
  servidor: ServidorFila;
  prueba: Prueba | "probando" | undefined;
}) {
  if (prueba && prueba !== "probando" && prueba.ok)
    return (
      <span className="font-body text-xs text-state-running">
        Conectado · Docker {prueba.dockerVersion}
      </span>
    );
  if (prueba === "probando" || (prueba && !prueba.ok)) return null;
  if (s.ultimoError)
    return (
      <span className="font-body text-xs text-state-error">
        Sin conexión
        {s.ultimoContactoEn &&
          ` · último contacto ${formatHace(new Date(s.ultimoContactoEn))}`}
      </span>
    );
  if (s.ultimoContactoEn)
    return (
      <span className="font-body text-xs text-state-running">
        Conectado {formatHace(new Date(s.ultimoContactoEn))}
        {s.dockerVersion && ` · Docker ${s.dockerVersion}`}
      </span>
    );
  return <span className="font-body text-xs text-text-muted">Sin probar</span>;
}

function AceptarHostKey({
  servidor,
  onAceptada,
}: {
  servidor: ServidorFila;
  onAceptada: () => void;
}) {
  const [claves, setClaves] = useState<HostKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function ver() {
    setError(null);
    const r = await escanearServidorAction(servidor.host, servidor.puerto);
    if ("error" in r) return setError(r.error ?? null);
    setClaves(r.claves);
  }

  async function aceptar(k: HostKey) {
    const r = await aceptarHostKeyServidorAction(servidor.id, k);
    if (r?.error) return setError(r.error);
    setClaves(null);
    onAceptada();
  }

  return (
    <div className="flex flex-col gap-2">
      {error && (
        <p role="alert" className="font-body text-xs text-state-error">
          {error}
        </p>
      )}
      {claves ? (
        <ListaHuellas claves={claves} onElegir={aceptar} />
      ) : (
        <div>
          <Btn onClick={ver}>Ver la host key que presenta ahora</Btn>
        </div>
      )}
    </div>
  );
}

function ListaHuellas({
  claves,
  onElegir,
}: {
  claves: HostKey[];
  onElegir: (k: HostKey) => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-elevated p-3">
      <p className="font-body text-xs text-text-secondary">
        Compárala con la que da el servidor desde la consola del proveedor (
        <code className="font-mono">
          ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
        </code>
        ). Acéptala solo si coincide.
      </p>
      {claves.map((k) => (
        <div key={k.tipo} className="flex flex-wrap items-center gap-3">
          <span className="font-mono text-xs text-text-primary break-all">
            {k.tipo} {k.huella}
          </span>
          <Btn primary onClick={() => onElegir(k)}>
            Coincide: aceptar
          </Btn>
        </div>
      ))}
    </div>
  );
}

function FormServidor({
  inicial,
  credenciales,
  onCancelar,
  onGuardado,
}: {
  inicial?: ServidorFila;
  credenciales: Credencial[];
  onCancelar: () => void;
  onGuardado: (id: string) => void;
}) {
  const [datos, setDatos] = useState({
    nombre: inicial?.nombre ?? "",
    host: inicial?.host ?? "",
    puerto: inicial?.puerto ?? 22,
    usuario: inicial?.usuario ?? "vicagr",
    credencialId: inicial?.credencialId ?? credenciales[0]?.id ?? "",
  });
  const [claves, setClaves] = useState<HostKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const otraMaquina =
    !inicial || inicial.host !== datos.host || inicial.puerto !== datos.puerto;

  async function guardar(hostKey?: HostKey) {
    setOcupado(true);
    setError(null);
    const r = inicial
      ? await editarServidorAction(inicial.id, datos, hostKey)
      : await crearServidorAction(datos, hostKey!);
    setOcupado(false);
    if (r && "error" in r) return setError(r.error ?? null);
    onGuardado(inicial?.id ?? (r as { id: string }).id);
  }

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (!otraMaquina) return guardar();
    setOcupado(true);
    setError(null);
    const r = await escanearServidorAction(datos.host, datos.puerto);
    setOcupado(false);
    if ("error" in r) return setError(r.error ?? null);
    setClaves(r.claves);
  }

  const campo = (k: keyof typeof datos) => ({
    value: datos[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      setClaves(null);
      setDatos((d) => ({
        ...d,
        [k]: k === "puerto" ? Number(e.target.value) : e.target.value,
      }));
    },
  });

  return (
    <form
      onSubmit={enviar}
      aria-label={inicial ? `Editar ${inicial.nombre}` : "Nuevo servidor"}
      className="flex flex-col gap-3 border border-border rounded-[var(--radius-md)] p-4"
    >
      {error && (
        <p role="alert" className="font-body text-xs text-state-error">
          {error}
        </p>
      )}
      {credenciales.length === 0 && (
        <p className="font-body text-xs text-text-secondary">
          Antes, crea en Credenciales SSH la clave con la que el Panel entrará
          al servidor.
        </p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Entrada
          id="srv-nombre"
          etiqueta="Nombre"
          placeholder="hetzner-1"
          {...campo("nombre")}
        />
        <Entrada
          id="srv-host"
          etiqueta="Host (nombre de Tailscale o IP)"
          placeholder="hetzner-1.tu-tailnet.ts.net"
          {...campo("host")}
        />
        <Entrada
          id="srv-puerto"
          etiqueta="Puerto"
          type="number"
          {...campo("puerto")}
        />
        <Entrada id="srv-usuario" etiqueta="Usuario" {...campo("usuario")} />
        <div className="flex flex-col gap-1">
          <label
            htmlFor="srv-credencial"
            className="font-body text-xs text-text-muted"
          >
            Clave SSH
          </label>
          <select
            id="srv-credencial"
            required
            className="font-body text-sm text-text-primary bg-background border border-border rounded-[var(--radius-sm)] px-2 py-1"
            {...campo("credencialId")}
          >
            {credenciales.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nombre}
              </option>
            ))}
          </select>
        </div>
      </div>

      {claves && <ListaHuellas claves={claves} onElegir={(k) => guardar(k)} />}

      <div className="flex gap-2">
        {!claves && (
          <Btn primary disabled={ocupado || credenciales.length === 0}>
            {ocupado ? "…" : otraMaquina ? "Leer la host key" : "Guardar"}
          </Btn>
        )}
        <Btn onClick={onCancelar}>Cancelar</Btn>
      </div>
    </form>
  );
}

function Entrada({
  id,
  etiqueta,
  ...props
}: {
  id: string;
  etiqueta: string;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-body text-xs text-text-muted">
        {etiqueta}
      </label>
      <input
        id={id}
        required
        className="font-body text-sm text-text-primary bg-background border border-border rounded-[var(--radius-sm)] px-2 py-1"
        {...props}
      />
    </div>
  );
}

function Btn({
  primary,
  ...props
}: { primary?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={props.onClick ? "button" : "submit"}
      {...props}
      className={`min-h-8 px-3 rounded-[var(--radius-sm)] border font-body text-xs transition-colors duration-[var(--duration-fast)] disabled:opacity-40 ${
        primary
          ? "bg-primary-500 border-primary-500 text-white hover:bg-primary-700"
          : "border-border text-text-muted hover:border-primary-300"
      }`}
    />
  );
}
