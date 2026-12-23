#!/usr/bin/env bash
set -euo pipefail

# Instalador oficial do JP-MusicPlayer (Web) para Debian 13 (Trixie)
# Uso: sudo bash scripts/install-debian13.sh

APP_DIR="/opt/jp-musicplayer"
APP_USER="jpmusic"
SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Execute este script como root (sudo bash scripts/install-debian13.sh)."
  exit 1
fi

echo "[1/6] Instalando pacotes do sistema (apt)..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --no-install-recommends \
  python3 \
  python3-venv \
  python3-pip \
  libpam0g \
  libpam0g-dev \
  libjpeg62-turbo-dev \
  zlib1g-dev \
  rsync \
  ca-certificates

echo "[2/6] Criando usuário de serviço '${APP_USER}' e permissões PAM seguras..."
if ! id -u "${APP_USER}" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "${APP_DIR}" --shell /usr/sbin/nologin "${APP_USER}"
fi
# Adiciona ao grupo shadow para validar senhas reais via libpam/unix_chkpwd sem rodar como root
usermod -aG shadow "${APP_USER}"

echo "[3/6] Copiando arquivos do projeto para ${APP_DIR}..."
mkdir -p "${APP_DIR}/data/covers"
rsync -a --delete \
  --exclude '.git' \
  --exclude 'node_modules' \
  --exclude 'dist' \
  --exclude 'venv' \
  --exclude 'data/jp_musicplayer.db*' \
  "${SOURCE_DIR}/backend" \
  "${SOURCE_DIR}/frontend" \
  "${SOURCE_DIR}/deploy" \
  "${SOURCE_DIR}/scripts" \
  "${APP_DIR}/"

if [[ ! -f "${APP_DIR}/.env" ]]; then
  cp "${APP_DIR}/deploy/jp-musicplayer.env.example" "${APP_DIR}/.env"
  chmod 0640 "${APP_DIR}/.env"
fi

echo "[4/6] Criando venv Python (PEP 668) e instalando dependências..."
python3 -m venv "${APP_DIR}/venv"
"${APP_DIR}/venv/bin/pip" install --upgrade pip wheel
"${APP_DIR}/venv/bin/pip" install -r "${APP_DIR}/backend/requirements.txt"

# Gera ícones PNG PWA se Pillow estiver disponível (opcional)
if "${APP_DIR}/venv/bin/python" -c "import PIL" >/dev/null 2>&1; then
  "${APP_DIR}/venv/bin/python" "${APP_DIR}/scripts/generate-icons.py" || true
fi

chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}"
chmod 0750 "${APP_DIR}/data" "${APP_DIR}/data/covers"

echo "[5/6] Instalando e ativando serviço systemd..."
cp "${APP_DIR}/deploy/jp-musicplayer.service" /etc/systemd/system/jp-musicplayer.service
systemctl daemon-reload
systemctl enable --now jp-musicplayer.service

echo "[6/6] Verificando firewall (UFW)..."
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 3007/tcp comment 'JP-MusicPlayer Web'
fi

echo
echo "Instalação concluída com sucesso!"
echo "Acesse: http://$(hostname -I | awk '{print $1}'):3007"
echo "Logs:   sudo journalctl -u jp-musicplayer -f"
echo "Config: sudo nano ${APP_DIR}/.env && sudo systemctl restart jp-musicplayer"
