"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  guardarProgramacionBackupAction,
  guardarRetencionBackupAction,
  lanzarCopiaBackupAction,
  obtenerKitBackupAction,
} from "@/app/(panel)/actions";
import { DeployPoller } from "@/components/dashboard/DeployPoller";
import { Listbox } from "@/components/ui/Listbox";
import { useToast } from "@/components/ui/Toast";
import { formatHace } from "@/lib/formatHace";
import type {
  ConfiguracionBackupVista,
  CopiaBackup,
  EjecucionBackup,
} from "@/lib/schemas/dashboard";
import { BotonCancelarBackup } from "./BackupsProyecto";
import { CopiasBackup } from "./CopiasBackup";
import { AvisoDestinoLocal, DestinoBackupForm } from "./DestinoBackupForm";
import { HistorialBackups, formatearFecha } from "./HistorialBackups";
import { KitRecuperacionModal } from "./KitRecuperacionModal";

const HORAS = Array.from({ length: 24 }, (_, h) => ({
  value: String(h),
  label: `${String(h).padStart(2, "0")}:00`,
}));

function textoUltimaCopia(historial: EjecucionBackup[]): string {
  const ultima = historial.find((e) => e.operacion === "copia");
  if (!ultima) return "Ninguna";
  if (ultima.resultado === "en_curso") return "en curso";
  if (ultima.resultado === "error") return `falló: ${ultima.error ?? ""}`;
  return `${formatHace(ultima.iniciadoEn)} · correcta`;
}

const RESULTADO = {
  exito: "correcta",
  error: "con error",
  en_curso: "en curso",
} as const;

function textoCiclo(
  ciclo: NonNullable<ConfiguracionBackupVista["ultimoCiclo"]>,
): string {
  const partes = [
    formatearFecha(ciclo.iniciadoEn),
    `Panel ${RESULTADO[ciclo.panel]}`,
  ];
  if (ciclo.proyectos.length > 0) {
    const bien = ciclo.proyectos.filter((p) => p.resultado === "exito");
    const mal = ciclo.proyectos.filter((p) => p.resultado === "error");
    partes.push(
      `Proyectos: ${bien.length} de ${ciclo.proyectos.length} correctas`,
    );
    if (mal.length > 0)
      partes.push(`con error: ${mal.map((p) => p.nombre).join(", ")}`);
  }
  return partes.join(" · ");
}

export function ConfiguracionBackups({
  config,
  credenciales,
  historial,
  copias,
}: {
  config: ConfiguracionBackupVista;
  credenciales: Array<{ id: string; nombre: string }>;
  historial: EjecucionBackup[];
  copias: CopiaBackup[] | { error: string; sinConfigurar?: boolean };
}) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const [habilitado, setHabilitado] = useState(config.habilitado);
  const [hora, setHora] = useState(config.hora);
  // Follow the server after a refresh (another tab, a restore): resync during
  // render, the documented alternative to an effect that sets state.
  const [vistos, setVistos] = useState({
    habilitado: config.habilitado,
    hora: config.hora,
  });
  if (vistos.habilitado !== config.habilitado || vistos.hora !== config.hora) {
    setVistos({ habilitado: config.habilitado, hora: config.hora });
    setHabilitado(config.habilitado);
    setHora(config.hora);
  }
  const [kit, setKit] = useState<string | null>(null);
  const [errorKit, setErrorKit] = useState<string | null>(null);

  const kitPendiente = config.tieneClave && !config.claveConfirmada;
  useEffect(() => {
    if (!kitPendiente) return;
    void obtenerKitBackupAction().then((result) => {
      if ("error" in result) setErrorKit(result.error);
      else setKit(result.kit);
    });
  }, [kitPendiente]);

  const guardarProgramacion = (nuevoHabilitado: boolean, nuevaHora: number) => {
    startTransition(async () => {
      const result = await guardarProgramacionBackupAction(
        nuevoHabilitado,
        nuevaHora,
      );
      if (result && "error" in result) {
        toast.error(result.error);
        return;
      }
      setHabilitado(nuevoHabilitado);
      setHora(nuevaHora);
      toast.success("Programación guardada");
      router.refresh();
    });
  };

  const hacerCopia = () => {
    startTransition(async () => {
      const result = await lanzarCopiaBackupAction();
      if ("error" in result) {
        toast.error(result.error);
        return;
      }
      toast.success("Copia iniciada");
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Copies and restores run in the background: follow them until done. */}
      <DeployPoller isDeploying={config.enCurso} />
      {config.tipoDestino === "local" && <AvisoDestinoLocal />}
      <Tarjeta titulo="Estado">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Dato etiqueta="Última copia" valor={textoUltimaCopia(historial)} />
          <Dato
            etiqueta="Próxima copia"
            valor={
              config.proximaCopia
                ? formatearFecha(config.proximaCopia)
                : "Backups desactivados"
            }
          />
          {config.ultimoCiclo && (
            <div className="sm:col-span-2">
              <Dato
                etiqueta="Último ciclo diario"
                valor={textoCiclo(config.ultimoCiclo)}
              />
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 self-start">
          <button
            type="button"
            onClick={hacerCopia}
            disabled={config.enCurso || isPending}
            className="inline-flex items-center min-h-10 px-4 rounded-[var(--radius-md)] bg-[var(--color-accent)] font-body text-[12.5px] font-semibold text-white hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
          >
            Hacer copia ahora
          </button>
          {config.enCurso && <BotonCancelarBackup />}
        </div>
        {errorKit && (
          <p className="font-body text-xs text-state-error">{errorKit}</p>
        )}
      </Tarjeta>

      <Tarjeta titulo="Destino">
        <DestinoBackupForm config={config} credenciales={credenciales} />
      </Tarjeta>

      <Tarjeta titulo="Programación">
        <div className="flex flex-wrap items-center gap-6">
          <label className="flex items-center gap-2 font-body text-[13px]">
            <button
              type="button"
              role="switch"
              aria-checked={habilitado}
              aria-label="Copia diaria"
              disabled={isPending}
              onClick={() => guardarProgramacion(!habilitado, hora)}
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors disabled:opacity-40 ${
                habilitado ? "bg-[var(--color-accent)]" : "bg-border"
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  habilitado ? "translate-x-4" : "translate-x-0.5"
                }`}
              />
            </button>
            Copia diaria
          </label>
          <div className="flex items-center gap-2">
            <span className="font-body text-xs text-text-muted">
              Hora (Madrid)
            </span>
            <Listbox
              ariaLabel="Hora de la copia"
              value={String(hora)}
              options={HORAS}
              disabled={isPending}
              onChange={(h) => guardarProgramacion(habilitado, Number(h))}
            />
          </div>
        </div>
        <FormRetencion retencion={config.retencion} />
      </Tarjeta>

      <Tarjeta titulo="Historial">
        <HistorialBackups historial={historial} />
      </Tarjeta>

      <Tarjeta titulo="Copias disponibles">
        <CopiasBackup copias={copias} />
      </Tarjeta>

      {kit && (
        <KitRecuperacionModal
          kit={kit}
          onConfirmado={() => {
            setKit(null);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

type Retencion = ConfiguracionBackupVista["retencion"];

const CAMPOS_RETENCION: [keyof Retencion, string, number, number][] = [
  ["diarias", "Diarias", 1, 90],
  ["semanales", "Semanales", 0, 52],
  ["mensuales", "Mensuales", 0, 60],
];

function FormRetencion({ retencion }: { retencion: Retencion }) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const [valores, setValores] = useState(retencion);
  const [vista, setVista] = useState(retencion);
  if (vista !== retencion) {
    setVista(retencion);
    setValores(retencion);
  }

  const guardar = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const result = await guardarRetencionBackupAction(valores);
      if (result && "error" in result) {
        toast.error(result.error);
        return;
      }
      toast.success("Retención guardada");
      router.refresh();
    });
  };

  return (
    <form onSubmit={guardar} className="flex flex-col gap-2">
      <p className="font-body text-xs text-text-muted">
        Copias programadas que se conservan: la última de cada día, semana y
        mes. Las manuales y las previas a restaurar duran 30 días.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        {CAMPOS_RETENCION.map(([clave, etiqueta, min, max]) => (
          <label
            key={clave}
            className="flex flex-col gap-1 font-body text-xs text-text-muted"
          >
            {etiqueta}
            <input
              type="number"
              min={min}
              max={max}
              required
              value={valores[clave]}
              onChange={(e) =>
                setValores({ ...valores, [clave]: Number(e.target.value) })
              }
              className="w-20 min-h-10 px-3 font-body text-[13px] text-text-primary bg-background border border-border-strong rounded-[var(--radius-md)]"
            />
          </label>
        ))}
        <button
          type="submit"
          disabled={isPending}
          className="inline-flex items-center min-h-10 px-4 rounded-[var(--radius-md)] border border-border-strong font-body text-[12.5px] text-text-secondary hover:text-text-primary hover:bg-elevated disabled:opacity-50"
        >
          Guardar retención
        </button>
      </div>
    </form>
  );
}

function Tarjeta({
  titulo,
  children,
}: {
  titulo: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4 rounded-[var(--radius-lg)] bg-surface border border-border p-5">
      <h3 className="font-display text-[13px] font-semibold">{titulo}</h3>
      {children}
    </section>
  );
}

function Dato({ etiqueta, valor }: { etiqueta: string; valor: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="font-body text-xs text-text-muted">{etiqueta}</span>
      <span className="font-body text-[13px] break-words">{valor}</span>
    </div>
  );
}
