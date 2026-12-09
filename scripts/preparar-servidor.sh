#!/usr/bin/env bash
# Prepara un VPS (Debian/Ubuntu) para que el Panel despliegue en él por SSH.
# Se ejecuta como root en el VPS; se puede repetir sin romper nada.
#
# Uso: bash preparar-servidor.sh "<clave pública del Panel>" [opciones]
#
#   --sin-tailscale      acepta la clave desde cualquier IP (por defecto solo
#                        desde la tailnet, 100.64.0.0/10)
#   --permitir <usuario> otro usuario que pueda seguir entrando por SSH, además
#                        de vicagr (sin él, solo queda la consola del proveedor)
#
# Guía completa: production.md § G.
set -euo pipefail

USUARIO=vicagr
RED_TAILSCALE="100.64.0.0/10"

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
ok()   { echo -e "${GREEN}✓${NC} $*"; }
warn() { echo -e "${YELLOW}!${NC} $*"; }
die()  { echo -e "${RED}✗${NC} $*" >&2; exit 1; }

CLAVE="${1:-}"
[[ -n "$CLAVE" ]] || die "Falta la clave pública del Panel (Configuración → Credenciales SSH)."
shift

SOLO_TAILNET=1
PERMITIR=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --sin-tailscale) SOLO_TAILNET=0 ;;
    --permitir)
      [[ -n "${2:-}" ]] || die "--permitir necesita un usuario"
      PERMITIR+=("$2"); shift ;;
    *) die "Opción desconocida: $1" ;;
  esac
  shift
done

[[ $EUID -eq 0 ]] || die "Ejecútalo como root."
command -v apt-get &>/dev/null || die "Solo Debian o Ubuntu (apt)."

# Solo el tipo y la clave: un comentario o unas opciones pegadas por error
# acabarían dentro de authorized_keys.
read -r TIPO DATOS _ <<<"$CLAVE"
[[ "$TIPO" =~ ^(ssh-ed25519|ecdsa-sha2-nistp(256|384|521)|ssh-rsa)$ ]] \
  || die "No parece una clave pública SSH: $TIPO"
[[ "$DATOS" =~ ^[A-Za-z0-9+/]+={0,2}$ ]] || die "La clave pública no es válida."

for u in "${PERMITIR[@]}"; do
  id "$u" &>/dev/null || die "El usuario $u no existe: --permitir dejaría fuera a todos los demás."
done

# ── Paquetes ─────────────────────────────────────────────────────────────────
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git fail2ban ca-certificates curl >/dev/null
if ! command -v docker &>/dev/null; then
  curl -fsSL https://get.docker.com | sh
fi
docker compose version &>/dev/null || die "Docker está instalado pero falta el plugin compose."
systemctl enable --now docker fail2ban >/dev/null
ok "Docker $(docker version --format '{{.Server.Version}}'), git y fail2ban"

# ── Usuario del Panel ────────────────────────────────────────────────────────
# Sin contraseña ni sudo. El grupo docker equivale a root: por eso solo entra
# la clave del Panel, y por defecto solo desde la tailnet.
if ! id "$USUARIO" &>/dev/null; then
  useradd --create-home --shell /bin/bash "$USUARIO"
fi
passwd -l "$USUARIO" >/dev/null
usermod -aG docker "$USUARIO"
for g in sudo wheel admin; do
  gpasswd -d "$USUARIO" "$g" &>/dev/null || true
done
ok "Usuario $USUARIO en el grupo docker, sin contraseña ni sudo"

# ── Carpetas ─────────────────────────────────────────────────────────────────
mkdir -p /var/vicagr/repos /var/vicagr/traefik/dynamic /var/vicagr/traefik/static
chown -R "$USUARIO:$USUARIO" /var/vicagr
ok "/var/vicagr del usuario $USUARIO"

# ── Clave del Panel ──────────────────────────────────────────────────────────
OPCIONES="restrict,port-forwarding"
[[ $SOLO_TAILNET -eq 1 ]] && OPCIONES+=",from=\"$RED_TAILSCALE\""
DIR_SSH="/home/$USUARIO/.ssh"
AUTORIZADAS="$DIR_SSH/authorized_keys"
install -d -m 700 -o "$USUARIO" -g "$USUARIO" "$DIR_SSH"
touch "$AUTORIZADAS"
# Repetirlo con otras opciones sustituye la línea de esa clave.
grep -vF " $TIPO $DATOS" "$AUTORIZADAS" > "$AUTORIZADAS.tmp" || true
echo "$OPCIONES $TIPO $DATOS vicagr-panel" >> "$AUTORIZADAS.tmp"
mv "$AUTORIZADAS.tmp" "$AUTORIZADAS"
chown "$USUARIO:$USUARIO" "$AUTORIZADAS"
chmod 600 "$AUTORIZADAS"
if [[ $SOLO_TAILNET -eq 1 ]]; then
  ok "Clave del Panel autorizada solo desde la tailnet ($RED_TAILSCALE)"
else
  warn "Clave del Panel autorizada desde cualquier IP (--sin-tailscale)"
fi

# ── sshd ─────────────────────────────────────────────────────────────────────
grep -qE '^\s*Include\s+/etc/ssh/sshd_config\.d/\*\.conf' /etc/ssh/sshd_config \
  || die "/etc/ssh/sshd_config no incluye sshd_config.d: añade 'Include /etc/ssh/sshd_config.d/*.conf' al principio."
# sshd se queda con el primer valor de cada opción: 00- va antes que los demás.
CONF_SSHD=/etc/ssh/sshd_config.d/00-vicagr.conf
cat > "$CONF_SSHD" <<EOF
# generado por vicagr-panel (scripts/preparar-servidor.sh)
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
AllowUsers $USUARIO ${PERMITIR[*]:-}
# El Panel reenvía el socket de Docker; uno que quedó de una conexión caída se reemplaza.
StreamLocalBindUnlink yes
EOF
sshd -t || { rm -f "$CONF_SSHD"; die "sshd rechaza la configuración; no se ha aplicado."; }
# Con activación por socket (Ubuntu 24.04) no hay demonio que recargar: cada
# conexión vuelve a leer la configuración.
systemctl try-reload-or-restart ssh sshd 2>/dev/null || true
ok "sshd: sin root, sin contraseñas, solo $USUARIO ${PERMITIR[*]:-}"
[[ ${#PERMITIR[@]} -eq 0 ]] && warn "Solo $USUARIO puede entrar por SSH: para administrar el VPS usa la consola del proveedor."

echo
echo "Huella del servidor (compárala con la que muestra el Panel al darlo de alta):"
for f in /etc/ssh/ssh_host_ed25519_key.pub /etc/ssh/ssh_host_ecdsa_key.pub; do
  [[ -f "$f" ]] && ssh-keygen -lf "$f"
done
echo
echo "Siguiente: Configuración → Servidores → + Servidor, «Probar conexión» y «Preparar servidor»."
