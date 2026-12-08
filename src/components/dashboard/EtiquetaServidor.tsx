// null: the Proyecto runs on the Panel's own machine.
export type ServidorVista = { nombre: string; sinConexion: boolean } | null;

export function EtiquetaServidor({
  servidor,
  variante = "etiqueta",
}: {
  servidor: ServidorVista;
  // texto: in a table column of its own, where a bordered tag would be noise.
  variante?: "etiqueta" | "texto";
}) {
  const sinConexion = servidor?.sinConexion ?? false;
  const titulo = !servidor
    ? "Desplegado en la máquina del Panel"
    : sinConexion
      ? `El servidor ${servidor.nombre} no responde`
      : `Desplegado en ${servidor.nombre}`;
  return (
    <span
      title={titulo}
      className={`inline-flex items-center gap-1 whitespace-nowrap ${
        variante === "etiqueta"
          ? "px-1.5 py-px rounded-[var(--radius-sm)] border font-body text-[11px]"
          : ""
      } ${
        sinConexion
          ? "border-error-border text-error-text"
          : "border-border-strong text-text-secondary"
      }`}
    >
      {sinConexion && <span aria-hidden="true">!</span>}
      {servidor?.nombre ?? "local"}
      {sinConexion && <span className="sr-only"> (sin conexión)</span>}
    </span>
  );
}
