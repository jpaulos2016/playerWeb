# JP-MusicPlayer (Web) — Guia de Instalação no Debian 13 (Trixie)

Player de música web moderno servido na **porta `3007`** (`http://0.0.0.0:3007`), com:
- Backend **Python 3 (FastAPI + Uvicorn)** em `venv` (compatível com PEP 668 no Debian 13).
- Autenticação real com usuários Linux via **PAM** (`python-pam` / `/usr/sbin/unix_chkpwd` + grupo `shadow`).
- Frontend SPA puro (`frontend/`) sem dependência de Node.js em produção.
- Equalizador gráfico de **10 bandas** em tempo real (`BiquadFilterNode` / Web Audio API).
- Seleção **manual** de pastas (zero varredura automática), proteção contra *path traversal* e checagem de permissões Unix do usuário autenticado.
- Streaming com **HTTP Range Requests** (`206 Partial Content`) para MP3, OGG, WAV e FLAC.
- Pipeline de capas: tag embutida → cache local (`data/covers/`) → MusicBrainz/Cover Art Archive → iTunes Search API → fallback visual.
- Suporte modular a **SMB/CIFS e NFS** montados no sistema, **WebDAV/HTTP(S)**, **Subsonic/Navidrome**, **Emby/Jellyfin** e descoberta **DLNA/UPnP**.

## Árvore do projeto

```text
JP-MusicPlayer/
├── backend/
│   ├── __init__.py
│   ├── requirements.txt
│   ├── config.py
│   ├── db.py
│   ├── auth.py
│   ├── fs_browser.py
│   ├── audio_meta.py
│   ├── covers.py
│   ├── streaming.py
│   ├── network_sources.py
│   └── main.py
├── frontend/
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   ├── manifest.webmanifest
│   ├── sw.js
│   └── icon.svg
├── data/
│   └── .gitkeep
├── deploy/
│   ├── jp-musicplayer.service
│   ├── jp-musicplayer.env.example
│   └── jp-musicplayer.nginx.conf
└── scripts/
    ├── install-debian13.sh
    ├── setup-pam.sh
    └── generate-icons.py
```

## Instalação rápida no Debian 13 (Trixie)

```bash
sudo bash scripts/install-debian13.sh
```

O instalador realiza automaticamente:
1. Instalação dos pacotes `apt` (`python3`, `python3-venv`, `python3-pip`, `libpam0g`, `libpam0g-dev`, `rsync`).
2. Criação do usuário dedicado `jpmusic` e adição ao grupo `shadow` (sem rodar o Uvicorn como `root`).
3. Criação do `venv` em `/opt/jp-musicplayer/venv` (respeitando PEP 668).
4. Cópia do template `.env` em `/opt/jp-musicplayer/.env`.
5. Instalação e ativação do serviço `systemd` (`jp-musicplayer.service`).
6. Liberação da porta `3007/tcp` no UFW caso o firewall esteja ativo.

## Configuração manual (resumo)

Edite `/opt/jp-musicplayer/.env`:

```bash
sudo nano /opt/jp-musicplayer/.env
sudo systemctl restart jp-musicplayer
```

Principais variáveis:
- `ROOT_MUSIC_DIRS=/mnt:/media:/home` — pontos de partida do navegador manual.
- `ALLOWED_USERS=joao,maria` — opcional; restringe quem pode autenticar via PAM.
- `ALLOWED_GROUP=musica` — opcional; exige que o usuário pertença ao grupo Linux indicado.
- `COOKIE_SECURE=true` — **obrigatório** quando exposto atrás de HTTPS/proxy reverso.
- `CREDENTIAL_KEY=` — chave Fernet opcional para criptografar senhas de fontes de rede salvas no SQLite.

## Firewall manual (se usar UFW)

```bash
sudo ufw allow 3007/tcp comment 'JP-MusicPlayer Web'
```

## Verificação e logs

```bash
sudo systemctl status jp-musicplayer
sudo journalctl -u jp-musicplayer -f
curl http://127.0.0.1:3007/api/health
```

## Limitações conhecidas e segurança

1. **HTTPS para PWA completo e proteção de senha PAM**: navegadores exigem contexto seguro (`https://` ou `localhost`) para instalar PWA e habilitar Service Worker completo. Como o login usa a **senha real do usuário Linux**, **não exponha a porta `3007` em HTTP diretamente na internet** — utilize o proxy reverso `deploy/jp-musicplayer.nginx.conf` (ou Caddy/Tailscale) com TLS e `COOKIE_SECURE=true`.
2. **Permissão de leitura nas pastas**: o servidor valida tanto se o processo `jpmusic` consegue ler o arquivo quanto se o **usuário Linux logado** possui permissão de leitura (`r`/`x`). Garanta que os diretórios de música em `/mnt` ou `/media` tenham permissões adequadas para ambos.
3. **DLNA/UPnP**: a descoberta SSDP funciona dentro da mesma sub-rede L2 da LAN (multicast `239.255.255.250:1900`).
4. **Ícones PNG PWA**: execute `/opt/jp-musicplayer/venv/bin/python scripts/generate-icons.py` (com `pillow` instalado) para gerar `pwa-192x192.png`, `pwa-512x512.png`, `pwa-maskable-512x512.png` e `apple-touch-icon.png`.
