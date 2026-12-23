"""Explorador manual de diretórios sem varredura automática, com bloqueio de path traversal."""

from __future__ import annotations

import os
import pwd
import stat
from pathlib import Path
from typing import Any, List

from fastapi import HTTPException, status

from backend.audio_meta import read_audio_metadata
from backend.config import settings


def _get_user_ids(username: str) -> tuple[int, set[int]]:
    try:
        pw = pwd.getpwnam(username)
        gids = set(os.getgrouplist(username, pw.pw_gid))
        gids.add(pw.pw_gid)
        return pw.pw_uid, gids
    except (KeyError, OSError):
        return -1, set()


def user_can_access(path_obj: Path, username: str, require_exec: bool = False) -> bool:
    """Verifica permissões Unix reais do usuário autenticado (read/exec) sem depender só do processo."""
    try:
        st = os.stat(path_obj)
    except OSError:
        return False

    # Processo do servidor também precisa conseguir acessar o arquivo
    proc_mode = os.R_OK | (os.X_OK if require_exec else 0)
    if not os.access(path_obj, proc_mode):
        return False

    uid, gids = _get_user_ids(username)
    if uid == 0:
        return True
    if uid < 0:
        return False

    mode = st.st_mode
    need_read = stat.S_IRUSR if st.st_uid == uid else (stat.S_IRGRP if st.st_gid in gids else stat.S_IROTH)
    if not (mode & need_read):
        return False
    if require_exec:
        need_exec = stat.S_IXUSR if st.st_uid == uid else (stat.S_IXGRP if st.st_gid in gids else stat.S_IXOTH)
        if not (mode & need_exec):
            return False
    return True


def resolve_safe_path(raw_path: str, username: str, must_be_dir: bool = False, must_be_file: bool = False) -> Path:
    """Garante confinamento estrito dentro de ROOT_MUSIC_DIRS (bloqueia '..', symlink escape e null byte)."""
    if not raw_path or "\x00" in raw_path:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Caminho inválido.")

    candidate = Path(raw_path)
    if not candidate.is_absolute():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Informe um caminho absoluto.")

    resolved = Path(os.path.realpath(str(candidate)))

    allowed = False
    for root in settings.root_music_dirs:
        root_str = str(root)
        res_str = str(resolved)
        if res_str == root_str or res_str.startswith(root_str.rstrip(os.sep) + os.sep):
            allowed = True
            break

    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Acesso negado: diretório fora de ROOT_MUSIC_DIRS.",
        )

    if not resolved.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Caminho não encontrado.")

    if must_be_dir and not resolved.is_dir():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="O caminho não é um diretório.")

    if must_be_file and not resolved.is_file():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="O caminho não é um arquivo.")

    if not user_can_access(resolved, username, require_exec=resolved.is_dir()):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Sem permissão de leitura neste diretório/arquivo para o usuário autenticado.",
        )

    return resolved


def get_roots(username: str) -> List[dict[str, Any]]:
    roots: List[dict[str, Any]] = []
    for root in settings.root_music_dirs:
        exists = root.is_dir()
        accessible = exists and user_can_access(root, username, require_exec=True)
        roots.append(
            {
                "name": root.name or str(root),
                "path": str(root),
                "exists": exists,
                "accessible": accessible,
            }
        )
    return roots


def list_directory(raw_path: str, username: str) -> dict[str, Any]:
    """Lista APENAS o conteúdo imediato da pasta solicitada pelo usuário (sem varredura recursiva)."""
    target = resolve_safe_path(raw_path, username, must_be_dir=True)

    parent_path: str | None = None
    parent = target.parent
    if parent != target:
        for root in settings.root_music_dirs:
            p_str = str(parent)
            r_str = str(root)
            if p_str == r_str or p_str.startswith(r_str.rstrip(os.sep) + os.sep):
                if user_can_access(parent, username, require_exec=True):
                    parent_path = p_str
                break

    folders: List[dict[str, Any]] = []
    audio_files: List[dict[str, Any]] = []

    try:
        with os.scandir(target) as it:
            entries = sorted(it, key=lambda e: e.name.lower())
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Permissão negada ao listar pasta.") from exc
    except OSError as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Erro ao ler pasta: {exc}") from exc

    for entry in entries:
        if entry.name.startswith("."):
            continue
        try:
            resolved_entry = Path(os.path.realpath(entry.path))
            # Impede symlinks que escapem de ROOT_MUSIC_DIRS
            in_root = any(
                str(resolved_entry) == str(r) or str(resolved_entry).startswith(str(r).rstrip(os.sep) + os.sep)
                for r in settings.root_music_dirs
            )
            if not in_root:
                continue

            if entry.is_dir(follow_symlinks=True):
                accessible = user_can_access(resolved_entry, username, require_exec=True)
                folders.append(
                    {
                        "name": entry.name,
                        "path": str(resolved_entry),
                        "accessible": accessible,
                    }
                )
            elif entry.is_file(follow_symlinks=True):
                ext = resolved_entry.suffix.lower()
                if ext in settings.audio_extensions and user_can_access(resolved_entry, username, require_exec=False):
                    stat_info = resolved_entry.stat()
                    audio_files.append(
                        {
                            "name": entry.name,
                            "path": str(resolved_entry),
                            "ext": ext.lstrip("."),
                            "size": stat_info.st_size,
                        }
                    )
        except OSError:
            continue

    return {
        "current_path": str(target),
        "parent_path": parent_path,
        "folders": folders,
        "audio_files_count": len(audio_files),
        "audio_files": audio_files[:50],
    }


def load_folder_tracks(raw_path: str, username: str, recursive: bool = False, max_tracks: int = 1000) -> dict[str, Any]:
    """Carrega e extrai metadados SOMENTE da pasta escolhida pelo usuário."""
    target = resolve_safe_path(raw_path, username, must_be_dir=True)
    tracks: List[dict[str, Any]] = []
    truncated = False

    def _collect(directory: Path) -> None:
        nonlocal truncated
        if len(tracks) >= max_tracks:
            truncated = True
            return
        try:
            with os.scandir(directory) as it:
                entries = sorted(it, key=lambda e: e.name.lower())
        except OSError:
            return

        subdirs: List[Path] = []
        for entry in entries:
            if entry.name.startswith("."):
                continue
            try:
                resolved = Path(os.path.realpath(entry.path))
                in_root = any(
                    str(resolved) == str(r) or str(resolved).startswith(str(r).rstrip(os.sep) + os.sep)
                    for r in settings.root_music_dirs
                )
                if not in_root:
                    continue

                if entry.is_file(follow_symlinks=True):
                    if resolved.suffix.lower() in settings.audio_extensions:
                        if user_can_access(resolved, username, require_exec=False):
                            tracks.append(read_audio_metadata(resolved))
                            if len(tracks) >= max_tracks:
                                truncated = True
                                return
                elif recursive and entry.is_dir(follow_symlinks=True):
                    if user_can_access(resolved, username, require_exec=True):
                        subdirs.append(resolved)
            except OSError:
                continue

        if recursive:
            for sub in subdirs:
                _collect(sub)
                if len(tracks) >= max_tracks:
                    truncated = True
                    return

    _collect(target)
    return {
        "folder": str(target),
        "recursive": recursive,
        "count": len(tracks),
        "truncated": truncated,
        "tracks": tracks,
    }
