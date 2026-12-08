// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, it, expect, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

vi.mock("@/app/(panel)/actions", () => ({
  logoutAction: vi.fn(),
  deployProyectoAction: vi.fn().mockResolvedValue(undefined),
  eliminarClienteAction: vi.fn().mockResolvedValue(undefined),
  crearProyectoAction: vi.fn().mockResolvedValue(undefined),
  editarClienteAction: vi.fn().mockResolvedValue(undefined),
  eliminarProyectoAction: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./LogsModal", () => ({
  LogsModal: () => null,
}));

vi.mock("./ClienteForm", () => ({
  ClienteFormModal: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="cliente-form-modal">
      <button onClick={onClose}>Cerrar</button>
    </div>
  ),
}));

vi.mock("./ProyectoForm", () => ({
  ProyectoFormModal: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="proyecto-form-modal">
      <button onClick={onClose}>Cerrar</button>
    </div>
  ),
  EditarProyectoButton: () => null,
  EliminarProyectoButton: () => null,
}));

import { ClientSection } from "@/components/dashboard/ClientSection";
import { eliminarClienteAction } from "@/app/(panel)/actions";
import type { ClienteConProyectos } from "@/lib/schemas/dashboard";

const cliente: ClienteConProyectos = {
  id: "c1",
  slug: "cliente-test",
  nombre: "Cliente Test",
  proyectos: [
    {
      id: "p1",
      nombre: "web-app",
      clienteSlug: "cliente-test",
      estado: "running",
      dominio: null,
      repositorioUrl: null,
      rama: "main",
      autoDeployHabilitado: false,
      sslActivo: null,
      ssl: null,
      tipo: "compose",
      puerto: null,
      imagenUrl: null,
      dockerfilePath: null,
      buildCommand: null,
      startCommand: null,
      ultimoDeploy: null,
    },
    {
      id: "p2",
      nombre: "api",
      clienteSlug: "cliente-test",
      estado: "stopped",
      dominio: null,
      repositorioUrl: null,
      rama: "main",
      autoDeployHabilitado: false,
      sslActivo: null,
      ssl: null,
      tipo: "compose",
      puerto: null,
      imagenUrl: null,
      dockerfilePath: null,
      buildCommand: null,
      startCommand: null,
      ultimoDeploy: null,
    },
  ],
};

describe("ClientSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("muestra el nombre del cliente", () => {
    render(<ClientSection cliente={cliente} />);
    expect(
      screen.getByRole("heading", { name: "Cliente Test" }),
    ).toBeInTheDocument();
  });

  it("con servidores dados de alta, la tabla tiene la columna Servidor", () => {
    render(<ClientSection cliente={cliente} conServidores />);
    const cabeceras = screen
      .getAllByRole("columnheader")
      .map((c) => c.textContent);
    expect(cabeceras.slice(0, 3)).toEqual(["Proyecto", "Tipo", "Servidor"]);
  });

  it("sin servidores no hay columna Servidor", () => {
    render(<ClientSection cliente={cliente} />);
    expect(
      screen.queryByRole("columnheader", { name: "Servidor" }),
    ).not.toBeInTheDocument();
  });

  it("renderiza una tarjeta por proyecto", () => {
    render(<ClientSection cliente={cliente} />);
    expect(screen.getByText("web-app")).toBeInTheDocument();
    expect(screen.getByText("api")).toBeInTheDocument();
  });

  it("indica que no hay proyectos si el cliente no tiene ninguno", () => {
    render(<ClientSection cliente={{ ...cliente, proyectos: [] }} />);
    expect(screen.queryByText("web-app")).not.toBeInTheDocument();
    expect(screen.getByText("Sin proyectos todavía.")).toBeInTheDocument();
  });

  it("muestra la red del cliente y el número de proyectos", () => {
    render(<ClientSection cliente={cliente} />);
    expect(
      screen.getByText("cliente-cliente-test-network · 2 proyectos"),
    ).toBeInTheDocument();
  });

  it("muestra los botones de acción del cliente", () => {
    render(<ClientSection cliente={cliente} />);
    expect(
      screen.getByRole("button", { name: /\+ Proyecto/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Editar$/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Eliminar$/i }),
    ).toBeInTheDocument();
  });

  it("click en + Proyecto abre el modal de proyecto", () => {
    render(<ClientSection cliente={cliente} />);
    fireEvent.click(screen.getByRole("button", { name: /\+ Proyecto/i }));
    expect(screen.getByTestId("proyecto-form-modal")).toBeInTheDocument();
  });

  it("click en Editar abre el modal de cliente", () => {
    render(<ClientSection cliente={cliente} />);
    fireEvent.click(screen.getByRole("button", { name: /^Editar$/i }));
    expect(screen.getByTestId("cliente-form-modal")).toBeInTheDocument();
  });

  it("click en Eliminar muestra confirmación", () => {
    render(<ClientSection cliente={cliente} />);
    fireEvent.click(screen.getByRole("button", { name: /^Eliminar$/i }));
    expect(screen.getByText(/¿Eliminar cliente?/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /confirmar/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /cancelar/i }),
    ).toBeInTheDocument();
  });

  it("confirmar eliminar llama eliminarClienteAction con el id del cliente", async () => {
    render(<ClientSection cliente={cliente} />);
    fireEvent.click(screen.getByRole("button", { name: /^Eliminar$/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmar/i }));
    await waitFor(() => {
      expect(eliminarClienteAction).toHaveBeenCalledWith("c1");
    });
  });

  it("click en Cancelar cierra la confirmación de eliminar", () => {
    render(<ClientSection cliente={cliente} />);
    fireEvent.click(screen.getByRole("button", { name: /^Eliminar$/i }));
    fireEvent.click(screen.getByRole("button", { name: /cancelar/i }));
    expect(screen.queryByText(/¿Eliminar cliente?/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Eliminar$/i }),
    ).toBeInTheDocument();
  });

  it("muestra error cuando eliminarClienteAction falla", async () => {
    vi.mocked(eliminarClienteAction).mockResolvedValueOnce({
      error: "No se puede eliminar un cliente con proyectos",
    });
    render(<ClientSection cliente={cliente} />);
    fireEvent.click(screen.getByRole("button", { name: /^Eliminar$/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmar/i }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "No se puede eliminar un cliente con proyectos",
      );
    });
  });
});
