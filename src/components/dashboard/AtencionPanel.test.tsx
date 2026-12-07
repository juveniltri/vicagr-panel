// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));
vi.mock("@/app/(panel)/actions", () => ({
  rollbackAction: vi.fn().mockResolvedValue(undefined),
}));

import { rollbackAction } from "@/app/(panel)/actions";
import { AtencionPanel } from "./AtencionPanel";
import type { ProyectoAtencion } from "@/lib/schemas/dashboard";

const enError: ProyectoAtencion = {
  id: "p9",
  nombre: "api",
  cliente: "acme",
  servidor: { nombre: "vps-prod", sinConexion: true },
  estado: "error",
  deployId: "d9",
  sha: "7b02d4e9ff",
  rama: "main",
  origen: "manual",
  hace: "hace 14m",
  lineas: ["#2 npm ci", "exit code 1"],
  rollback: { deployId: "d5", sha: "a3f9c21ffab" },
};

const desplegando: ProyectoAtencion = {
  id: "p1",
  nombre: "crm",
  cliente: "microcapilar",
  servidor: null,
  estado: "deploying",
  deployId: "d1",
  sha: null,
  rama: "main",
  origen: "webhook",
  hace: "hace 0m",
  lineas: ["#12 RUN npm run build"],
  rollback: null,
};

beforeEach(() => vi.clearAllMocks());

describe("AtencionPanel", () => {
  it("con servidores dados de alta dice en cuál está cada Proyecto", () => {
    render(<AtencionPanel proyectos={[enError, desplegando]} conServidores />);
    expect(
      screen.getByTitle("El servidor vps-prod no responde"),
    ).toBeInTheDocument();
    expect(screen.getByText("local")).toBeInTheDocument();
  });

  it("sin servidores no muestra dónde está cada Proyecto", () => {
    render(<AtencionPanel proyectos={[enError]} />);
    expect(screen.queryByText("vps-prod")).not.toBeInTheDocument();
  });

  it("indica que todo está en orden si no hay proyectos en atención", () => {
    render(<AtencionPanel proyectos={[]} />);
    expect(screen.getByText(/todo en orden/i)).toBeInTheDocument();
  });

  it("muestra el proyecto en error con el final de su log", () => {
    render(<AtencionPanel proyectos={[enError]} />);

    expect(screen.getByText("acme / api")).toBeInTheDocument();
    expect(screen.getByText(/exit code 1/)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /ver log del deploy/i }),
    ).toHaveAttribute("href", "/proyectos/p9?tab=deploys");
  });

  it("el rollback vuelve al último commit correcto", async () => {
    render(<AtencionPanel proyectos={[enError]} />);

    await userEvent.click(
      screen.getByRole("button", { name: "Rollback a a3f9c21" }),
    );

    expect(rollbackAction).toHaveBeenCalledWith("d5");
    expect(mockRefresh).toHaveBeenCalled();
  });

  it("muestra el error si el rollback falla", async () => {
    vi.mocked(rollbackAction).mockResolvedValueOnce({
      error: "Ya desplegando",
    });
    render(<AtencionPanel proyectos={[enError]} />);

    await userEvent.click(screen.getByRole("button", { name: /rollback/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Ya desplegando",
    );
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("no ofrece rollback si no hay un deploy correcto previo", () => {
    render(<AtencionPanel proyectos={[{ ...enError, rollback: null }]} />);
    expect(
      screen.queryByRole("button", { name: /rollback/i }),
    ).not.toBeInTheDocument();
  });

  it("para un deploy en curso enlaza a seguirlo en vivo", () => {
    render(<AtencionPanel proyectos={[desplegando]} />);

    expect(screen.getByText(/main · webhook/)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /seguir en vivo/i }),
    ).toHaveAttribute("href", "/proyectos/p1");
  });

  it("cuenta los proyectos en atención", () => {
    render(<AtencionPanel proyectos={[enError, desplegando]} />);
    expect(screen.getByText("2 proyectos")).toBeInTheDocument();
  });

  it("avisa de los backups con un enlace a su configuración", () => {
    render(
      <AtencionPanel
        proyectos={[]}
        avisoBackups="La última copia de seguridad falló"
      />,
    );
    expect(
      screen.getByText("La última copia de seguridad falló"),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver backups" })).toHaveAttribute(
      "href",
      "/configuracion?seccion=backups",
    );
    expect(screen.queryByText(/Todo en orden/)).not.toBeInTheDocument();
  });

  it("avisa de las rutas a un Servicio parado con enlace a los dominios del Proyecto", () => {
    render(
      <AtencionPanel
        proyectos={[]}
        rutasSinServicio={[
          {
            proyectoId: "p1",
            proyecto: "crm",
            cliente: "Microcapilar",
            servicio: "api",
            dominios: ["api.crm.com", "admin.crm.com"],
          },
          {
            proyectoId: "p2",
            proyecto: "blog",
            cliente: "Tienda",
            servicio: "ghost",
            dominios: ["blog.com"],
          },
        ]}
      />,
    );

    expect(
      screen.getByText(
        /Microcapilar \/ crm: el Servicio «api» no está en marcha/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/api\.crm\.com, admin\.crm\.com responden 502/),
    ).toBeInTheDocument();
    expect(screen.getByText(/blog\.com responde 502/)).toBeInTheDocument();
    expect(
      screen.getAllByRole("link", { name: "Ver dominios" })[0],
    ).toHaveAttribute("href", "/proyectos/p1?tab=dominios");
    expect(screen.queryByText(/Todo en orden/)).not.toBeInTheDocument();
  });
});
