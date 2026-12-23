"""Configurações centrais do JP-MusicPlayer (Web) carregadas via ambiente."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Set

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on", "sim"}


def _parse_csv(value: str | None) -> List[str]:
    if not value:
        return []
    return [item.strip() for item in value.split(",") if item.strip()]


def _parse_root_dirs(value: str | None) -> List[Path]:
    raw = value if value and value.strip() else "/mnt:/media:/home"
    roots: List[Path] = []
    for entry in raw.split(":"):
        cleaned = entry.strip()
        if not cleaned:
            continue
        p = Path(cleaned)
        if not p.is_absolute():
            continue
        resolved = Path(os.path.realpath(str(p)))
        if resolved not in roots:
            roots.append(resolved)
    return roots or [Path("/mnt"), Path("/media"), Path("/home")]


@dataclass(frozen=True)
class Settings:
    host: str = os.getenv("HOST", "0.0.0.0")
    port: int = int(os.getenv("PORT", "3007"))
    app_name: str = "JP-MusicPlayer (Web)"

    data_dir: Path = field(default_factory=lambda: Path(os.getenv("DATA_DIR", str(BASE_DIR / "data"))).resolve())
    frontend_dir: Path = field(default_factory=lambda: Path(os.getenv("FRONTEND_DIR", str(BASE_DIR / "frontend"))).resolve())

    # Diretórios raiz permitidos para navegação manual (separados por ":")
    root_music_dirs: List[Path] = field(default_factory=lambda: _parse_root_dirs(os.getenv("ROOT_MUSIC_DIRS")))

    # Autenticação PAM e restrições
    pam_service: str = os.getenv("PAM_SERVICE", "login")
    allowed_users: Set[str] = field(default_factory=lambda: set(_parse_csv(os.getenv("ALLOWED_USERS"))))
    allowed_group: str = os.getenv("ALLOWED_GROUP", "").strip()

    # Sessão e cookies
    session_cookie_name: str = os.getenv("SESSION_COOKIE_NAME", "jp_mp_session")
    session_ttl_hours: int = max(1, int(os.getenv("SESSION_TTL_HOURS", "24")))
    cookie_secure: bool = _parse_bool(os.getenv("COOKIE_SECURE"), default=False)
    allowed_origins: List[str] = field(default_factory=lambda: _parse_csv(os.getenv("ALLOWED_ORIGINS")))

    # Rate limit de login
    login_max_attempts: int = max(3, int(os.getenv("LOGIN_MAX_ATTEMPTS", "5")))
    login_window_seconds: int = max(60, int(os.getenv("LOGIN_WINDOW_SECONDS", "300")))
    login_lockout_seconds: int = max(60, int(os.getenv("LOGIN_LOCKOUT_SECONDS", "900")))

    # Capas externas (MusicBrainz / Cover Art Archive / iTunes Search API)
    cover_fetch_enabled: bool = _parse_bool(os.getenv("COVER_FETCH_ENABLED"), default=True)
    cover_http_timeout: float = float(os.getenv("COVER_HTTP_TIMEOUT", "4.0"))
    cover_user_agent: str = os.getenv(
        "COVER_USER_AGENT",
        "JP-MusicPlayer/1.0 (https://localhost:3007; local-debian-server)",
    )

    # Fontes de rede
    allow_private_network_sources: bool = _parse_bool(os.getenv("ALLOW_PRIVATE_NETWORK_SOURCES"), default=True)
    allow_loopback_network_sources: bool = _parse_bool(os.getenv("ALLOW_LOOPBACK_NETWORK_SOURCES"), default=False)
    network_http_timeout: float = float(os.getenv("NETWORK_HTTP_TIMEOUT", "10.0"))
    credential_key: str = os.getenv("CREDENTIAL_KEY", "").strip()

    # Extensões de áudio suportadas
    audio_extensions: Set[str] = field(default_factory=lambda: {".mp3", ".ogg", ".wav", ".flac"})

    @property
    def db_path(self) -> Path:
        return self.data_dir / "jp_musicplayer.db"

    @property
    def covers_dir(self) -> Path:
        return self.data_dir / "covers"


settings = Settings()
settings.data_dir.mkdir(parents=True, exist_ok=True)
settings.covers_dir.mkdir(parents=True, exist_ok=True)
