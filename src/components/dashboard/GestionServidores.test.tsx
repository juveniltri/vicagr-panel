// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GestionServidores, type ServidorFila } from "./GestionServidores";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

vi.mock("@/app/(panel)/actions", () => ({
  escanearServidorAction: vi.fn(),
  crearServidorAction: vi.fn(),
  editarServidorAction: vi.fn(),
  aceptarHostKeyServidorAction: vi.fn(),
  probarServidorAction: vi.fn(),
  reconectarServidorAction: vi.fn(),
  prepararServidorAction: vi.fn(),
  eliminarServidorAction: vi.fn(),
}));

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

const HUELLA = "SHA256:81lBO7eE+aWahzZLbgs3azhnFWagZCrdNcydGniVv3I";
const clave = { tipo: "ssh-ed25519", clave: "AAAAC3Nz", huella: HUELLA };

const servidor: ServidorFila = {
  id: "s1",
  nombre: "hetzner-1",
  host: "hetzner-1.ts.net",
  puerto: 22,
  usuario: "vicagr",
  credencialId: "c1",
  credencialNombre: "Panel → VPS",
  hostKeyTipo: "ssh-ed25519",
  huella: HUELLA,
  ultimoContactoEn: null,
  ultimoError: null,
  dockerVersion: null,
  metricas: null,
  contenedores: null,
  preparadoEn: null,
};
const credenciales = [{ id: "c1", nombre: "Panel → VPS" }];

function pintar(servidores: ServidorFila[] = [servidor]) {
  return render(
    <GestionServidores servidores={servidores} credenciales={credenciales} />,
  );
}

beforeEach(() => vi.clearAllMocks());

describe("GestionServidores — lista", () => {
  it("muestra siempre el local y cada servidor con su huella", () => {
    pintar();
    expect(screen.getByText("local")).toBeInTheDocument();
    expect(screen.getByText("hetzner-1")).toBeInTheDocument();
    expect(screen.getByText("vicagr@hetzner-1.ts.net:22")).toBeInTheDocument();
    expect(
      screen.getByText(new RegExp(HUELLA.replace("+", "\\+"))),
    ).toBeInTheDocument();
    expect(screen.getByText("Sin probar")).toBeInTheDocument();
  });

  it("muestra el último contacto y la versión de Docker", () => {
    pintar([
      { ...servidor, ultimoContactoEn: new Date(), dockerVersion: "29.1.3" },
    ]);
    expect(
      screen.getByText(/Conectado hace 0m · Docker 29.1.3/),
    ).toBeInTheDocument();
  });

  it("marca sin conexión el servidor cuya última prueba falló", () => {
    pintar([
      { ...servidor, ultimoError: "No responde", ultimoContactoEn: new Date() },
    ]);
    expect(
      screen.getByText(/Sin conexión · último contacto hace 0m/),
    ).toBeInTheDocument();
  });
});

describe("GestionServidores — probar conexión", () => {
  it("muestra la versión de Docker si conecta", async () => {
    vi.mocked(probarServidorAction).mockResolvedValue({
      ok: true,
      dockerVersion: "29.1.3",
    });
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Probar conexión" }));

    expect(
      await screen.findByText("Conectado · Docker 29.1.3"),
    ).toBeInTheDocument();
    expect(probarServidorAction).toHaveBeenCalledWith("s1");
    expect(refresh).toHaveBeenCalled();
  });

  it("dice qué falla si no conecta", async () => {
    vi.mocked(probarServidorAction).mockResolvedValue({
      ok: false,
      paso: "conexion",
      error: "autenticacion",
      mensaje: "Clave rechazada para el usuario vicagr",
    });
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Probar conexión" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Clave rechazada para el usuario vicagr",
    );
    expect(
      screen.queryByRole("button", { name: /host key que presenta/ }),
    ).not.toBeInTheDocument();
  });

  it("con la host key cambiada deja verla, aceptarla y vuelve a probar", async () => {
    vi.mocked(probarServidorAction)
      .mockResolvedValueOnce({
        ok: false,
        paso: "conexion",
        error: "host_key_cambiada",
        mensaje: "Host key cambiada",
      })
      .mockResolvedValueOnce({ ok: true, dockerVersion: "29.1.3" });
    vi.mocked(escanearServidorAction).mockResolvedValue({ claves: [clave] });
    vi.mocked(aceptarHostKeyServidorAction).mockResolvedValue(undefined);
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Probar conexión" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /host key que presenta/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Coincide/ }));

    await waitFor(() =>
      expect(aceptarHostKeyServidorAction).toHaveBeenCalledWith("s1", clave),
    );
    expect(
      await screen.findByText("Conectado · Docker 29.1.3"),
    ).toBeInTheDocument();
    expect(escanearServidorAction).toHaveBeenCalledWith("hetzner-1.ts.net", 22);
  });

  it("muestra el error si no puede leer la host key nueva", async () => {
    vi.mocked(probarServidorAction).mockResolvedValue({
      ok: false,
      paso: "conexion",
      error: "host_key_desconocida",
      mensaje: "Host key desconocida",
    });
    vi.mocked(escanearServidorAction).mockResolvedValue({
      error: "No responde",
    });
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Probar conexión" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /host key que presenta/ }),
    );

    expect(await screen.findByText("No responde")).toBeInTheDocument();
  });

  it("muestra el error si no puede aceptar la host key", async () => {
    vi.mocked(probarServidorAction).mockResolvedValue({
      ok: false,
      paso: "conexion",
      error: "host_key_cambiada",
      mensaje: "Host key cambiada",
    });
    vi.mocked(escanearServidorAction).mockResolvedValue({ claves: [clave] });
    vi.mocked(aceptarHostKeyServidorAction).mockResolvedValue({
      error: "Servidor no encontrado",
    });
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Probar conexión" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /host key que presenta/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Coincide/ }));

    expect(
      await screen.findByText("Servidor no encontrado"),
    ).toBeInTheDocument();
  });
});

describe("GestionServidores — estado y preparar", () => {
  it("muestra CPU, RAM, disco, contenedores y cuándo se preparó", () => {
    pintar([
      {
        ...servidor,
        ultimoContactoEn: new Date(),
        metricas: {
          cpu: 12.6,
          ram: { usado: 1, total: 4, unidad: "GB" },
          disco: { usado: 11.2, total: 37.3, unidad: "GB" },
        },
        contenedores: 1,
        preparadoEn: new Date(),
      },
    ]);
    expect(
      screen.getByText(
        "CPU 13 % · RAM 1/4 GB · Disco 11.2/37.3 GB · 1 contenedor en marcha · Traefik preparado hace 0m",
      ),
    ).toBeInTheDocument();
  });

  it("sin lecturas solo dice que está sin preparar", () => {
    pintar([{ ...servidor, contenedores: 3 }]);
    expect(
      screen.getByText("3 contenedores en marcha · Sin preparar"),
    ).toBeInTheDocument();
  });

  it("sin conexión ofrece reconectar, que cierra la conexión y prueba de nuevo", async () => {
    vi.mocked(reconectarServidorAction).mockResolvedValue({
      ok: true,
      dockerVersion: "29.1.3",
    });
    pintar([{ ...servidor, ultimoError: "No responde" }]);

    expect(
      screen.queryByRole("button", { name: "Probar conexión" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reconectar" }));
    expect(
      screen.getByRole("button", { name: "Reconectando…" }),
    ).toBeDisabled();

    expect(
      await screen.findByText("Conectado · Docker 29.1.3"),
    ).toBeInTheDocument();
    expect(reconectarServidorAction).toHaveBeenCalledWith("s1");
    expect(probarServidorAction).not.toHaveBeenCalled();
  });

  it("prepara el servidor y lo confirma", async () => {
    let terminar: (r: { ok: true }) => void = () => {};
    vi.mocked(prepararServidorAction).mockReturnValue(
      new Promise((r) => (terminar = r)),
    );
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Preparar servidor" }));
    expect(screen.getByRole("button", { name: "Preparando…" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Probar conexión" }),
    ).toBeDisabled();
    terminar({ ok: true });

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Servidor preparado",
    );
    expect(prepararServidorAction).toHaveBeenCalledWith("s1");
    expect(refresh).toHaveBeenCalled();
  });

  it("si no puede prepararlo muestra el motivo y el log de Traefik", async () => {
    vi.mocked(prepararServidorAction).mockResolvedValue({
      ok: false,
      mensaje: "Traefik no arranca en el servidor",
      log: "level=fatal msg=bad",
    });
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Preparar servidor" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Traefik no arranca en el servidor",
    );
    expect(screen.getByText("level=fatal msg=bad")).toBeInTheDocument();
  });

  it("sin log solo muestra el motivo", async () => {
    vi.mocked(prepararServidorAction).mockResolvedValue({
      ok: false,
      mensaje: "Este servidor lo gestiona otro Panel",
    });
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Preparar servidor" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "lo gestiona otro Panel",
    );
  });
});

describe("GestionServidores — alta", () => {
  function rellenar() {
    fireEvent.click(screen.getByRole("button", { name: "+ Servidor" }));
    fireEvent.change(screen.getByLabelText("Nombre"), {
      target: { value: "hetzner-2" },
    });
    fireEvent.change(screen.getByLabelText(/Host/), {
      target: { value: "hetzner-2.ts.net" },
    });
    fireEvent.change(screen.getByLabelText("Puerto"), {
      target: { value: "2222" },
    });
  }

  it("lee la host key, la acepta, guarda y prueba la conexión", async () => {
    vi.mocked(escanearServidorAction).mockResolvedValue({ claves: [clave] });
    vi.mocked(crearServidorAction).mockResolvedValue({ id: "s2" });
    vi.mocked(probarServidorAction).mockResolvedValue({
      ok: true,
      dockerVersion: "29.1.3",
    });
    pintar([]);
    rellenar();

    fireEvent.click(screen.getByRole("button", { name: "Leer la host key" }));
    expect(
      await screen.findByText(new RegExp(HUELLA.replace("+", "\\+"))),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Coincide/ }));

    await waitFor(() =>
      expect(crearServidorAction).toHaveBeenCalledWith(
        {
          nombre: "hetzner-2",
          host: "hetzner-2.ts.net",
          puerto: 2222,
          usuario: "vicagr",
          credencialId: "c1",
        },
        clave,
      ),
    );
    await waitFor(() =>
      expect(probarServidorAction).toHaveBeenCalledWith("s2"),
    );
    expect(escanearServidorAction).toHaveBeenCalledWith(
      "hetzner-2.ts.net",
      2222,
    );
  });

  it("muestra el error si el servidor no responde al leer la host key", async () => {
    vi.mocked(escanearServidorAction).mockResolvedValue({
      error: "No responde: hetzner-2.ts.net:2222",
    });
    pintar([]);
    rellenar();

    fireEvent.click(screen.getByRole("button", { name: "Leer la host key" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("No responde");
    expect(crearServidorAction).not.toHaveBeenCalled();
  });

  it("muestra el error si no puede guardarlo", async () => {
    vi.mocked(escanearServidorAction).mockResolvedValue({ claves: [clave] });
    vi.mocked(crearServidorAction).mockResolvedValue({
      error: "Ya existe un servidor con ese nombre",
    });
    pintar([]);
    rellenar();

    fireEvent.click(screen.getByRole("button", { name: "Leer la host key" }));
    fireEvent.click(await screen.findByRole("button", { name: /Coincide/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Ya existe");
    expect(probarServidorAction).not.toHaveBeenCalled();
  });

  it("sin credenciales pide crear una antes", () => {
    render(<GestionServidores servidores={[]} credenciales={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "+ Servidor" }));

    expect(screen.getByText(/crea en Credenciales SSH/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Leer la host key" }),
    ).toBeDisabled();
  });

  it("cancela el formulario", () => {
    pintar([]);
    fireEvent.click(screen.getByRole("button", { name: "+ Servidor" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(screen.queryByRole("form")).not.toBeInTheDocument();
  });
});

describe("GestionServidores — editar", () => {
  it("sin cambiar host ni puerto guarda directamente", async () => {
    vi.mocked(editarServidorAction).mockResolvedValue(undefined);
    vi.mocked(probarServidorAction).mockResolvedValue({
      ok: true,
      dockerVersion: "29.1.3",
    });
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    fireEvent.change(screen.getByLabelText("Usuario"), {
      target: { value: "deploy" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(editarServidorAction).toHaveBeenCalledWith(
        "s1",
        expect.objectContaining({ usuario: "deploy" }),
        undefined,
      ),
    );
    expect(escanearServidorAction).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(probarServidorAction).toHaveBeenCalledWith("s1"),
    );
  });

  it("al cambiar el host pide aceptar su host key", async () => {
    vi.mocked(escanearServidorAction).mockResolvedValue({ claves: [clave] });
    vi.mocked(editarServidorAction).mockResolvedValue(undefined);
    vi.mocked(probarServidorAction).mockResolvedValue({
      ok: true,
      dockerVersion: "29.1.3",
    });
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    fireEvent.change(screen.getByLabelText(/Host/), {
      target: { value: "nuevo.ts.net" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Leer la host key" }));
    fireEvent.click(await screen.findByRole("button", { name: /Coincide/ }));

    await waitFor(() =>
      expect(editarServidorAction).toHaveBeenCalledWith(
        "s1",
        expect.objectContaining({ host: "nuevo.ts.net" }),
        clave,
      ),
    );
  });
});

describe("GestionServidores — eliminar", () => {
  it("pide confirmación y borra", async () => {
    vi.mocked(eliminarServidorAction).mockResolvedValue(undefined);
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Eliminar hetzner-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(eliminarServidorAction).toHaveBeenCalledWith("s1"),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it("muestra el error si no puede borrarlo", async () => {
    vi.mocked(eliminarServidorAction).mockResolvedValue({
      error: "Tiene Proyectos",
    });
    pintar();

    fireEvent.click(screen.getByRole("button", { name: "Eliminar hetzner-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Tiene Proyectos",
    );
  });

  it("se puede cancelar", () => {
    pintar();
    fireEvent.click(screen.getByRole("button", { name: "Eliminar hetzner-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(eliminarServidorAction).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Probar conexión" }),
    ).toBeInTheDocument();
  });
});
