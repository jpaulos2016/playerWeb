"""Leitura de metadados/tags e extração de capas embutidas usando mutagen."""

from __future__ import annotations

import base64
import hashlib
from pathlib import Path
from typing import Any, Optional, Tuple

from mutagen import File as MutagenFile
from mutagen.flac import FLAC
from mutagen.id3 import ID3
from mutagen.oggvorbis import OggVorbis

MIME_BY_EXT = {
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".flac": "audio/flac",
}


def make_track_id(path: Path) -> str:
    return hashlib.sha256(str(path).encode("utf-8")).hexdigest()[:16]


def _first_tag(tags: Any, keys: list[str]) -> str:
    if not tags:
        return ""
    for key in keys:
        if key in tags:
            val = tags[key]
            if isinstance(val, list) and val:
                text = str(val[0]).strip()
            else:
                text = str(val).strip()
            if text:
                return text
    return ""


def _parse_int_prefix(value: str) -> Optional[int]:
    if not value:
        return None
    part = value.split("/")[0].strip()
    return int(part) if part.isdigit() else None


def read_audio_metadata(path: Path) -> dict[str, Any]:
    """Lê tags de MP3, OGG, WAV e FLAC com fallback seguro para nome de arquivo."""
    stat = path.stat()
    title = path.stem
    artist = "Artista Desconhecido"
    album = path.parent.name or "Sem Álbum"
    year = ""
    genre = ""
    track_number: Optional[int] = None
    duration = 0.0
    bitrate = 0
    sample_rate = 0
    has_embedded_cover = False

    try:
        audio = MutagenFile(str(path), easy=True)
        if audio is not None:
            if audio.info is not None:
                duration = round(float(getattr(audio.info, "length", 0.0) or 0.0), 2)
                bitrate = int(getattr(audio.info, "bitrate", 0) or 0) // 1000
                sample_rate = int(getattr(audio.info, "sample_rate", 0) or 0)
            tags = audio.tags
            title = _first_tag(tags, ["title"]) or title
            artist = _first_tag(tags, ["artist", "albumartist"]) or artist
            album = _first_tag(tags, ["album"]) or album
            year = _first_tag(tags, ["date", "year"])[:4]
            genre = _first_tag(tags, ["genre"])
            track_number = _parse_int_prefix(_first_tag(tags, ["tracknumber"]))

        raw = MutagenFile(str(path))
        if raw is not None:
            if isinstance(raw, FLAC) and raw.pictures:
                has_embedded_cover = True
            elif raw.tags:
                if any(str(k).startswith("APIC") for k in raw.tags.keys()):
                    has_embedded_cover = True
                elif "metadata_block_picture" in raw.tags:
                    has_embedded_cover = True
    except Exception:
        pass

    ext = path.suffix.lower()
    return {
        "id": make_track_id(path),
        "path": str(path),
        "filename": path.name,
        "format": ext.lstrip(".").upper(),
        "mime_type": MIME_BY_EXT.get(ext, "application/octet-stream"),
        "title": title,
        "artist": artist,
        "album": album,
        "year": year,
        "genre": genre,
        "track_number": track_number,
        "duration": duration,
        "bitrate": bitrate,
        "sample_rate": sample_rate,
        "size": stat.st_size,
        "has_embedded_cover": has_embedded_cover,
        "source": "local",
    }


def extract_embedded_cover(path: Path) -> Optional[Tuple[bytes, str]]:
    """Extrai bytes e mime-type de capa embutida em ID3 (MP3/WAV), FLAC ou OGG Vorbis."""
    try:
        ext = path.suffix.lower()
        if ext == ".flac":
            audio = FLAC(str(path))
            if audio.pictures:
                pic = audio.pictures[0]
                return bytes(pic.data), (pic.mime or "image/jpeg")

        if ext in {".mp3", ".wav"}:
            tags = ID3(str(path))
            for key in tags.keys():
                if key.startswith("APIC"):
                    frame = tags[key]
                    return bytes(frame.data), (frame.mime or "image/jpeg")

        if ext == ".ogg":
            audio = OggVorbis(str(path))
            if audio.tags and "metadata_block_picture" in audio.tags:
                from mutagen.flac import Picture

                for b64_data in audio.tags["metadata_block_picture"]:
                    raw = base64.b64decode(b64_data)
                    pic = Picture(raw)
                    return bytes(pic.data), (pic.mime or "image/jpeg")

        # Fallback genérico mutagen
        generic = MutagenFile(str(path))
        if generic is not None and generic.tags:
            for key in generic.tags.keys():
                if str(key).startswith("APIC"):
                    frame = generic.tags[key]
                    return bytes(frame.data), (frame.mime or "image/jpeg")
    except Exception:
        return None
    return None
