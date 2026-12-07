// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPush = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: mockPush }),
}));

vi.mock("@/app/(panel)/actions", () => ({
  crearProyectoAction: vi.fn().mockResolvedValue(undefined),
  editarProyectoAction: vi.fn().mockResolvedValue(undefined),
  eliminarProyectoAction: vi.fn().mockResolvedValue(undefined),
}));

import {
  crearProyectoAction,
  editarProyectoAction,
  eliminarProyectoAction,
} from "@/app/(panel)/actions";
import {
  ProyectoFormModal,
  EditarProyectoButton,
  EliminarProyectoButton,
} from "./ProyectoForm";
import type { ProyectoResumen } from "@/lib/schemas/dashboard";

const onClose = vi.fn();
const CLIENT_ID = "c1";

const mockProyecto: ProyectoResumen = {
  id: "p1",
  nombre: "web-app",
  clienteSlug: "cliente-uno",
  estado: "stopped",
  dominio: "app.example.com",
  repositorioUrl: "https://github.com/org/web-app",
  rama: "develop",
  autoDeployHabilitado: false,
  tipo: "compose",
  puerto: null,
  imagenUrl: null,
  dockerfilePath: null,
  buildCommand: null,
  startCommand: null,
  ultimoDeploy: null,
};

describe("ProyectoFormModal — nuevo proyecto", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(crearProyectoAction).mockResolvedValue(undefined);
    vi.mocked(editarProyectoAction).mockResolvedValue(undefined);
  });

  it("renders nombre, tipo, dominio, puerto, repositorioUrl and rama fields without servicios", () => {
    render(<ProyectoFormModal clienteId={CLIENT_ID} onClose={onClose} />);
    expect(screen.getByLabelText(/nombre/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/tipo/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/dominio/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/puerto/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/repositorio/i)).toBeInTheDocument();
    // Para tipo compose sin repo, rama no se muestra hasta que se rellena el repositorio
    expect(screen.queryByLabelText(/rama/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/servicio/i)).not.toBeInTheDocument();
  });

  it("muestra el campo rama cuando se rellena el repositorio en tipo compose", async () => {
    render(<ProyectoFormModal clienteId={CLIENT_ID} onClose={onClose} />);
    expect(screen.queryByLabelText(/rama/i)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/repositorio/i), {
      target: { value: "https://github.com/org/repo" },
    });
    expect(screen.getByLabelText(/rama/i)).toBeInTheDocument();
  });

  it("passes dominio to the action when filled", async () => {
    render(<ProyectoFormModal clienteId={CLIENT_ID} onClose={onClose} />);
    fireEvent.change(screen.getByLabelText(/nombre/i), {
      target: { value: "proyecto" },
    });
    fireEvent.change(screen.getByLabelText(/dominio/i), {
      target: { value: "app.example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /crear/i }));

    await waitFor(() => {
      expect(crearProyectoAction).toHaveBeenCalledWith(
        CLIENT_ID,
        "proyecto",
        "app.example.com",
        undefined,
        "main",
        "compose",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    });
  });

  it("calls crearProyectoAction with filled data on submit", async () => {
    render(<ProyectoFormModal clienteId={CLIENT_ID} onClose={onClose} />);
    fireEvent.change(screen.getByLabelText(/nombre/i), {
      target: { value: "mi-proyecto" },
    });
    fireEvent.click(screen.getByRole("button", { name: /crear/i }));

    await waitFor(() => {
      expect(crearProyectoAction).toHaveBeenCalledWith(
        CLIENT_ID,
        "mi-proyecto",
        undefined,
        undefined,
        "main",
        "compose",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    });
  });

  it("passes repositorioUrl and rama to action when filled", async () => {
    render(<ProyectoFormModal clienteId={CLIENT_ID} onClose={onClose} />);
    fireEvent.change(screen.getByLabelText(/nombre/i), {
      target: { value: "proyecto" },
    });
    fireEvent.change(screen.getByLabelText(/repositorio/i), {
      target: { value: "https://github.com/org/repo" },
    });
    fireEvent.change(screen.getByLabelText(/rama/i), {
      target: { value: "develop" },
    });
    fireEvent.click(screen.getByRole("button", { name: /crear/i }));

    await waitFor(() => {
      expect(crearProyectoAction).toHaveBeenCalledWith(
        CLIENT_ID,
        "proyecto",
        undefined,
        "https://github.com/org/repo",
        "develop",
        "compose",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    });
  });

  it("shows error when action returns error", async () => {
    vi.mocked(crearProyectoAction).mockResolvedValue({
      error: "Nombre ya existe",
    });

    render(<ProyectoFormModal clienteId={CLIENT_ID} onClose={onClose} />);
    fireEvent.change(screen.getByLabelText(/nombre/i), {
      target: { value: "proyecto" },
    });
    fireEvent.click(screen.getByRole("button", { name: /crear/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Nombre ya existe");
    });
  });

  it("calls onClose when action succeeds", async () => {
    render(<ProyectoFormModal clienteId={CLIENT_ID} onClose={onClose} />);
    fireEvent.change(screen.getByLabelText(/nombre/i), {
      target: { value: "proyecto" },
    });
    fireEvent.click(screen.getByRole("button", { name: /crear/i }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("does not show servicios validation error (servicios removed)", async () => {
    render(<ProyectoFormModal clienteId={CLIENT_ID} onClose={onClose} />);
    fireEvent.change(screen.getByLabelText(/nombre/i), {
      target: { value: "proyecto" },
    });
    fireEvent.click(screen.getByRole("button", { name: /crear/i }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
    expect(
      screen.queryByText(/añade al menos un servicio/i),
    ).not.toBeInTheDocument();
  });
});

describe("ProyectoFormModal — editar proyecto", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(crearProyectoAction).mockResolvedValue(undefined);
    vi.mocked(editarProyectoAction).mockResolvedValue(undefined);
  });

  it("populates fields from existing proyecto without servicios", () => {
    render(
      <ProyectoFormModal
        clienteId={CLIENT_ID}
        proyecto={mockProyecto}
        onClose={onClose}
      />,
    );
    expect(screen.getByDisplayValue("web-app")).toBeInTheDocument();
    // Domains are edited in the Dominios tab, not here.
    expect(screen.queryByLabelText(/dominio/i)).not.toBeInTheDocument();
    expect(
      screen.getByDisplayValue("https://github.com/org/web-app"),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("develop")).toBeInTheDocument();
    expect(screen.queryByText(/servicio/i)).not.toBeInTheDocument();
  });

  it("calls editarProyectoAction with updated data on submit", async () => {
    render(
      <ProyectoFormModal
        clienteId={CLIENT_ID}
        proyecto={mockProyecto}
        onClose={onClose}
      />,
    );
    fireEvent.change(screen.getByDisplayValue("web-app"), {
      target: { value: "web-app-v2" },
    });
    fireEvent.click(screen.getByRole("button", { name: /guardar/i }));

    await waitFor(() => {
      expect(editarProyectoAction).toHaveBeenCalledWith(
        "p1",
        "web-app-v2",
        "https://github.com/org/web-app",
        "develop",
        "compose",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    });
  });
});

describe("EditarProyectoButton", () => {
  beforeEach(() => vi.clearAllMocks());

  it("renderiza el botón Editar", () => {
    render(<EditarProyectoButton proyecto={mockProyecto} />);
    expect(screen.getByRole("button", { name: /editar/i })).toBeInTheDocument();
  });

  it("click en Editar abre el modal de edición", () => {
    render(<EditarProyectoButton proyecto={mockProyecto} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /editar/i }));
    // El formulario modal aparece con el nombre del proyecto
    expect(screen.getByDisplayValue("web-app")).toBeInTheDocument();
  });
});

describe("EliminarProyectoButton", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPush.mockReset();
    vi.mocked(eliminarProyectoAction).mockResolvedValue(undefined);
  });

  it("renderiza el botón Eliminar proyecto", () => {
    render(<EliminarProyectoButton proyectoId="p1" proyectoNombre="web-app" />);
    expect(
      screen.getByRole("button", { name: /eliminar proyecto/i }),
    ).toBeInTheDocument();
  });

  it("click muestra confirmación con el nombre del proyecto", () => {
    render(<EliminarProyectoButton proyectoId="p1" proyectoNombre="web-app" />);
    fireEvent.click(screen.getByRole("button", { name: /eliminar proyecto/i }));
    expect(screen.getByText(/web-app/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /confirmar/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /cancelar/i }),
    ).toBeInTheDocument();
  });

  it("Cancelar vuelve al estado inicial", () => {
    render(<EliminarProyectoButton proyectoId="p1" proyectoNombre="web-app" />);
    fireEvent.click(screen.getByRole("button", { name: /eliminar proyecto/i }));
    fireEvent.click(screen.getByRole("button", { name: /cancelar/i }));
    expect(
      screen.getByRole("button", { name: /eliminar proyecto/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /confirmar/i }),
    ).not.toBeInTheDocument();
  });

  it("la casilla de borrar las copias está desmarcada y se pasa a la acción", async () => {
    render(<EliminarProyectoButton proyectoId="p1" proyectoNombre="web-app" />);
    fireEvent.click(screen.getByRole("button", { name: /eliminar proyecto/i }));
    const casilla = screen.getByLabelText("Borrar también sus copias ahora");
    expect(casilla).not.toBeChecked();
    fireEvent.click(casilla);
    fireEvent.click(screen.getByRole("button", { name: /confirmar/i }));
    await waitFor(() =>
      expect(eliminarProyectoAction).toHaveBeenCalledWith("p1", true, false),
    );
  });

  it("Confirmar llama eliminarProyectoAction con el id", async () => {
    render(<EliminarProyectoButton proyectoId="p1" proyectoNombre="web-app" />);
    fireEvent.click(screen.getByRole("button", { name: /eliminar proyecto/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmar/i }));
    await waitFor(() =>
      expect(eliminarProyectoAction).toHaveBeenCalledWith("p1", false, false),
    );
  });

  it("éxito redirige a /proyectos", async () => {
    render(<EliminarProyectoButton proyectoId="p1" proyectoNombre="web-app" />);
    fireEvent.click(screen.getByRole("button", { name: /eliminar proyecto/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmar/i }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/proyectos"));
  });

  it("error muestra el mensaje y no redirige", async () => {
    vi.mocked(eliminarProyectoAction).mockResolvedValueOnce({
      error: "No se puede eliminar",
    });
    render(<EliminarProyectoButton proyectoId="p1" proyectoNombre="web-app" />);
    fireEvent.click(screen.getByRole("button", { name: /eliminar proyecto/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmar/i }));
    await waitFor(() =>
      expect(screen.getByText(/No se puede eliminar/)).toBeInTheDocument(),
    );
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("ProyectoFormModal — límites de recursos", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(editarProyectoAction).mockResolvedValue(undefined);
  });

  const conLimites = {
    ...mockProyecto,
    tipo: "image" as const,
    imagenUrl: "nginx:1.27",
    limiteMemoriaMb: 1024,
    limiteCpus: 1,
  };

  it("al editar un Proyecto de compose generado deja cambiar memoria y CPU", async () => {
    render(<ProyectoFormModal proyecto={conLimites} onClose={onClose} />);

    fireEvent.change(screen.getByLabelText("Memoria máxima (MB)"), {
      target: { value: "2048" },
    });
    fireEvent.change(screen.getByLabelText("CPUs máximas"), {
      target: { value: "1.5" },
    });
    fireEvent.submit(
      screen.getByLabelText("Memoria máxima (MB)").closest("form")!,
    );

    await waitFor(() => expect(editarProyectoAction).toHaveBeenCalled());
    expect(vi.mocked(editarProyectoAction).mock.calls[0].at(-1)).toEqual({
      limiteMemoriaMb: 2048,
      limiteCpus: 1.5,
    });
  });

  it("en un Proyecto de tipo compose no se ofrecen: los pone su docker-compose.yml", () => {
    render(
      <ProyectoFormModal
        proyecto={{ ...conLimites, tipo: "compose" }}
        onClose={onClose}
      />,
    );

    expect(screen.queryByLabelText("Memoria máxima (MB)")).toBeNull();
  });

  it("sin conocer los límites (edición desde el listado) no los toca", async () => {
    render(<ProyectoFormModal proyecto={mockProyecto} onClose={onClose} />);
    fireEvent.submit(screen.getByLabelText(/nombre/i).closest("form")!);

    await waitFor(() => expect(editarProyectoAction).toHaveBeenCalled());
    expect(
      vi.mocked(editarProyectoAction).mock.calls[0].at(-1),
    ).toBeUndefined();
  });
});

describe("EliminarProyectoButton — datos de la VPS", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(eliminarProyectoAction).mockResolvedValue(undefined);
  });

  it("los datos solo se borran marcando su casilla, que empieza desmarcada", async () => {
    render(<EliminarProyectoButton proyectoId="p1" proyectoNombre="web-app" />);
    fireEvent.click(screen.getByRole("button", { name: /eliminar proyecto/i }));

    const casilla = screen.getByLabelText(/sus datos de la VPS/i);
    expect(casilla).not.toBeChecked();
    fireEvent.click(casilla);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(eliminarProyectoAction).toHaveBeenCalledWith("p1", false, true),
    );
  });
});

describe("ProyectoFormModal — plantillas", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(crearProyectoAction).mockResolvedValue(undefined);
  });

  const elegir = (nombre: RegExp) => {
    fireEvent.click(screen.getByLabelText("Plantilla"));
    fireEvent.click(screen.getByRole("option", { name: nombre }));
  };
  const crear = async () => {
    fireEvent.change(screen.getByLabelText(/nombre/i), {
      target: { value: "blog" },
    });
    fireEvent.submit(screen.getByLabelText(/nombre/i).closest("form")!);
    await waitFor(() => expect(crearProyectoAction).toHaveBeenCalled());
    return vi.mocked(crearProyectoAction).mock.calls[0];
  };

  it("WordPress crea un Proyecto compose en el puerto 80 y pide la plantilla al servidor", async () => {
    render(<ProyectoFormModal clienteId={CLIENT_ID} onClose={onClose} />);
    elegir(/WordPress/);

    expect(screen.getByRole("note")).toHaveTextContent("MariaDB");
    const args = await crear();
    expect(args[5]).toBe("compose");
    expect(args[6]).toBe(80);
    expect(args.at(-1)).toBe("wordpress");
  });

  it("Next.js rellena tipo, puerto y comandos, que se pueden cambiar", async () => {
    render(<ProyectoFormModal clienteId={CLIENT_ID} onClose={onClose} />);
    elegir(/Next\.js/);

    const args = await crear();
    expect(args.slice(5, 7)).toEqual(["nodejs", 3000]);
    expect(args.slice(9, 11)).toEqual(["npm run build", "npm start"]);
    expect(args).toHaveLength(11);
  });

  it("al editar un Proyecto no se ofrecen plantillas", () => {
    render(<ProyectoFormModal proyecto={mockProyecto} onClose={onClose} />);

    expect(screen.queryByLabelText("Plantilla")).toBeNull();
  });
});

describe("ProyectoFormModal — servidor", () => {
  const SERVIDORES = [{ id: "srv-1", nombre: "vps-prod" }];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(crearProyectoAction).mockResolvedValue(undefined);
  });

  const elegirServidor = (nombre: RegExp) => {
    fireEvent.click(screen.getByLabelText("Servidor"));
    fireEvent.click(screen.getByRole("option", { name: nombre }));
  };
  const crear = async () => {
    fireEvent.change(screen.getByLabelText(/nombre/i), {
      target: { value: "web" },
    });
    fireEvent.submit(screen.getByLabelText(/nombre/i).closest("form")!);
    await waitFor(() => expect(crearProyectoAction).toHaveBeenCalled());
    return vi.mocked(crearProyectoAction).mock.calls[0];
  };

  it("sin servidores no ofrece elegirlo y crea el Proyecto en el Panel", async () => {
    render(<ProyectoFormModal clienteId={CLIENT_ID} onClose={onClose} />);

    expect(screen.queryByLabelText("Servidor")).toBeNull();
    expect(await crear()).toHaveLength(11);
  });

  it("en un servidor remoto crea el Proyecto allí, solo de compose pegado o imagen", async () => {
    render(
      <ProyectoFormModal
        clienteId={CLIENT_ID}
        servidores={SERVIDORES}
        onClose={onClose}
      />,
    );
    fireEvent.change(screen.getByLabelText(/repositorio/i), {
      target: { value: "https://github.com/org/repo" },
    });
    elegirServidor(/vps-prod/);

    expect(screen.queryByLabelText(/repositorio/i)).toBeNull();
    fireEvent.change(screen.getByLabelText(/dominio/i), {
      target: { value: "app.example.com" },
    });
    fireEvent.click(screen.getByLabelText("Tipo"));
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Docker Compose",
      "Docker Image",
    ]);
    fireEvent.click(screen.getByRole("option", { name: "Docker Compose" }));

    const args = await crear();
    expect(args[2]).toBe("app.example.com");
    expect(args[3]).toBeUndefined();
    expect(args.at(-1)).toBe("srv-1");
  });

  it("al editar no deja cambiar de servidor", () => {
    render(
      <ProyectoFormModal
        proyecto={mockProyecto}
        servidores={SERVIDORES}
        onClose={onClose}
      />,
    );

    expect(screen.queryByLabelText("Servidor")).toBeNull();
  });
});
