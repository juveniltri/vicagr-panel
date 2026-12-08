// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EtiquetaServidor } from "./EtiquetaServidor";

describe("EtiquetaServidor", () => {
  it("un Proyecto del Panel dice local", () => {
    render(<EtiquetaServidor servidor={null} />);
    expect(screen.getByText("local")).toHaveAttribute(
      "title",
      "Desplegado en la máquina del Panel",
    );
  });

  it("un Proyecto remoto muestra el nombre de su servidor", () => {
    render(
      <EtiquetaServidor
        servidor={{ nombre: "vps-prod", sinConexion: false }}
      />,
    );
    const etiqueta = screen.getByTitle("Desplegado en vps-prod");
    expect(etiqueta).toHaveTextContent(/^vps-prod$/);
    expect(etiqueta).not.toHaveClass("text-error-text");
  });

  it("avisa, también sin color, cuando el servidor no responde", () => {
    render(
      <EtiquetaServidor servidor={{ nombre: "vps-prod", sinConexion: true }} />,
    );
    const etiqueta = screen.getByTitle("El servidor vps-prod no responde");
    expect(etiqueta).toHaveClass("text-error-text");
    expect(etiqueta).toHaveTextContent("vps-prod (sin conexión)");
  });

  it("como texto, sin borde, avisa igual cuando no responde", () => {
    render(
      <EtiquetaServidor
        servidor={{ nombre: "vps-prod", sinConexion: true }}
        variante="texto"
      />,
    );
    const texto = screen.getByTitle("El servidor vps-prod no responde");
    expect(texto).not.toHaveClass("border");
    expect(texto).toHaveClass("text-error-text");
    expect(texto).toHaveTextContent("vps-prod (sin conexión)");
  });
});
