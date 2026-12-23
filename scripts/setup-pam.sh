#!/usr/bin/env bash
set -euo pipefail

# Verifica permissões seguras do PAM no Debian 13 para o usuário de serviço jpmusic.
APP_USER="${1:-jpmusic}"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Execute como root: sudo bash scripts/setup-pam.sh ${APP_USER}"
  exit 1
fi

if ! id -u "${APP_USER}" >/dev/null 2>&1; then
  echo "Usuário '${APP_USER}' não encontrado."
  exit 1
fi

# 1. Permite que libpam / unix_chkpwd leia o /etc/shadow sem elevar o servidor para root.
usermod -aG shadow "${APP_USER}"
ls -l /usr/sbin/unix_chkpwd /etc/shadow

echo
echo "Usuário '${APP_USER}' adicionado ao grupo 'shadow'."
echo "Observação: no systemd unit, 'NoNewPrivileges=false' é necessário apenas"
echo "para permitir o bit setgid do /usr/sbin/unix_chkpwd."
echo "Para restringir quem pode fazer login, defina ALLOWED_USERS ou ALLOWED_GROUP"
echo "em /opt/jp-musicplayer/.env e reinicie o serviço:"
echo "  sudo systemctl restart jp-musicplayer"
