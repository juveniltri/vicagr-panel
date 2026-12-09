import { describe, expect, it } from "vitest";
import {
  aliasServidor,
  clasificarErrorSsh,
  configSsh,
  datosConexionSchema,
  huellaSha256,
  lineaKnownHosts,
  parsearKeyscan,
  procesoReenvioDocker,
  procesoRemoto,
  socketDocker,
} from "./ssh";

const ED25519 =
  "AAAAC3NzaC1lZDI1NTE5AAAAIFqqC+xbL/lWBN2erel5Geeoc7KFe4J5zHiS/UWbJXEh";

const servidor = {
  id: "clx1",
  host: "hetzner-1.tail1234.ts.net",
  puerto: 22,
  usuario: "vicagr",
};

describe("datosConexionSchema", () => {
  it.each([
    "hetzner-1.tail1234.ts.net",
    "100.101.102.103",
    "2a01:4f8:c0c:1234::1",
    "vps",
  ])("acepta el host %s", (host) => {
    expect(
      datosConexionSchema.safeParse({ host, puerto: 22, usuario: "vicagr" })
        .success,
    ).toBe(true);
  });

  // A host or user that reaches ssh_config can add directives of its own.
  it.each([
    ["un host con espacios", { host: "a b", usuario: "vicagr" }],
    [
      "un host con salto de línea",
      { host: "a\nProxyCommand x", usuario: "vicagr" },
    ],
    [
      "un host que empieza por guion",
      { host: "-oProxyCommand=x", usuario: "vicagr" },
    ],
    ["un usuario con espacios", { host: "vps", usuario: "vic agr" }],
    ["un usuario root con mayúsculas raras", { host: "vps", usuario: "Root!" }],
  ])("rechaza %s", (_, datos) => {
    expect(
      datosConexionSchema.safeParse({ ...datos, puerto: 22 }).success,
    ).toBe(false);
  });

  it("rechaza puertos fuera de rango", () => {
    for (const puerto of [0, 65536, 22.5])
      expect(
        datosConexionSchema.safeParse({ host: "vps", puerto, usuario: "u" })
          .success,
      ).toBe(false);
  });
});

describe("aliasServidor", () => {
  it("nombra al servidor por su id", () => {
    expect(aliasServidor("clx1")).toBe("srv-clx1");
  });
});

describe("configSsh", () => {
  const config = configSsh(servidor, "/tmp/vicagr-ssh");

  it("fija la host key aceptada y nunca acepta otra", () => {
    expect(config).toContain("StrictHostKeyChecking yes");
    expect(config).toContain("HostKeyAlias srv-clx1");
    expect(config).toContain(
      "UserKnownHostsFile /tmp/vicagr-ssh/srv-clx1.known_hosts",
    );
    expect(config).not.toMatch(/accept-new|StrictHostKeyChecking no/);
  });

  it("usa solo la clave del servidor, desde el agente del Panel", () => {
    expect(config).toContain("IdentitiesOnly yes");
    expect(config).toContain("IdentityFile /tmp/vicagr-ssh/srv-clx1.pub");
    expect(config).toContain("IdentityAgent /tmp/vicagr-ssh/agent.sock");
  });

  it("nunca pide contraseña ni interacción", () => {
    expect(config).toContain("BatchMode yes");
    expect(config).toContain("PasswordAuthentication no");
  });

  it("reutiliza una conexión maestra por servidor", () => {
    expect(config).toContain("ControlMaster auto");
    expect(config).toContain("ControlPath /tmp/vicagr-ssh/srv-clx1.ctl");
    expect(config).toMatch(/ControlPersist \d+/);
  });

  // A socket left by a dead master connection would block the new forward.
  it("sustituye el socket local de un reenvío anterior", () => {
    expect(config).toContain("StreamLocalBindUnlink yes");
  });

  it("apunta al host, puerto y usuario del servidor", () => {
    expect(config).toMatch(/^Host srv-clx1$/m);
    expect(config).toContain("HostName hetzner-1.tail1234.ts.net");
    expect(config).toContain("Port 22");
    expect(config).toContain("User vicagr");
  });

  it("rechaza datos de conexión no válidos", () => {
    expect(() =>
      configSsh({ ...servidor, host: "a\nProxyCommand x" }, "/tmp/x"),
    ).toThrow();
  });
});

describe("lineaKnownHosts", () => {
  it("guarda la host key con el alias del servidor", () => {
    expect(
      lineaKnownHosts("clx1", { tipo: "ssh-ed25519", clave: ED25519 }),
    ).toBe(`srv-clx1 ssh-ed25519 ${ED25519}\n`);
  });
});

describe("huellaSha256", () => {
  it("coincide con la de ssh-keygen -lf", () => {
    expect(huellaSha256(ED25519)).toBe(
      "SHA256:81lBO7eE+aWahzZLbgs3azhnFWagZCrdNcydGniVv3I",
    );
  });
});

describe("parsearKeyscan", () => {
  it("devuelve cada host key con su huella, ed25519 primero", () => {
    const salida = [
      "# vps:22 SSH-2.0-OpenSSH_9.9",
      "vps ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ",
      `vps ssh-ed25519 ${ED25519}`,
      "",
    ].join("\n");
    expect(parsearKeyscan(salida)).toEqual([
      {
        tipo: "ssh-ed25519",
        clave: ED25519,
        huella: "SHA256:81lBO7eE+aWahzZLbgs3azhnFWagZCrdNcydGniVv3I",
      },
      {
        tipo: "ssh-rsa",
        clave: "AAAAB3NzaC1yc2EAAAADAQABAAABAQ",
        huella: huellaSha256("AAAAB3NzaC1yc2EAAAADAQABAAABAQ"),
      },
    ]);
  });

  it("ignora tipos que no conoce y líneas mal formadas", () => {
    expect(
      parsearKeyscan(
        "vps ssh-dss AAAA\nbasura\nvps ssh-ed25519 no-base64!\nvps ssh-ed25519\n",
      ),
    ).toEqual([]);
  });
});

describe("procesoRemoto", () => {
  it("lanza el comando en el servidor por ssh, con cada argumento entrecomillado", () => {
    expect(
      procesoRemoto("/tmp/vicagr-ssh/config", "clx1", {
        comando: "docker",
        args: ["exec", "db", "sh", "-c", "echo 'hola'"],
      }),
    ).toEqual({
      comando: "ssh",
      args: [
        "-F",
        "/tmp/vicagr-ssh/config",
        "srv-clx1",
        "--",
        `'docker' 'exec' 'db' 'sh' '-c' 'echo '\\''hola'\\'''`,
      ],
    });
  });

  it("pasa las variables en el servidor con env", () => {
    expect(
      procesoRemoto("/c", "clx1", {
        comando: "docker",
        args: ["compose", "up"],
        env: { DOCKER_BUILDKIT: "1" },
      }).args.at(-1),
    ).toBe(`'env' 'DOCKER_BUILDKIT=1' 'docker' 'compose' 'up'`);
  });
});

describe("procesoReenvioDocker", () => {
  it("reenvía el socket Docker del servidor a uno local por la conexión maestra", () => {
    expect(
      procesoReenvioDocker(
        "/tmp/vicagr-ssh/srv-clx1.config",
        "clx1",
        "/tmp/vicagr-ssh",
      ),
    ).toEqual({
      comando: "ssh",
      args: [
        "-F",
        "/tmp/vicagr-ssh/srv-clx1.config",
        "-O",
        "forward",
        "-L",
        "/tmp/vicagr-ssh/srv-clx1.docker.sock:/var/run/docker.sock",
        "srv-clx1",
      ],
    });
  });

  it("da a cada servidor su propio socket", () => {
    expect(socketDocker("clx2", "/d")).toBe("/d/srv-clx2.docker.sock");
  });
});

describe("clasificarErrorSsh", () => {
  it.each([
    ["ssh: connect to host vps port 22: Connection timed out", "no_responde"],
    ["ssh: connect to host vps port 22: Connection refused", "no_responde"],
    [
      "ssh: Could not resolve hostname vps: Name or service not known",
      "no_responde",
    ],
    ["ssh: connect to host vps port 22: No route to host", "no_responde"],
    [
      "@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed.",
      "host_key_cambiada",
    ],
    [
      "No ED25519 host key is known for srv-clx1 and you have requested strict checking.\nHost key verification failed.",
      "host_key_desconocida",
    ],
    ["vicagr@vps: Permission denied (publickey).", "autenticacion"],
    ["kex_exchange_identification: read: Connection reset by peer", "otro"],
  ])("«%s» → %s", (stderr, esperado) => {
    expect(clasificarErrorSsh(stderr)).toBe(esperado);
  });
});
