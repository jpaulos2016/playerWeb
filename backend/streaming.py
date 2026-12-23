"""Streaming de áudio com suporte completo a HTTP Range Requests (seek instantâneo)."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import AsyncIterator

from fastapi import HTTPException, Request, status
from fastapi.responses import StreamingResponse

from backend.audio_meta import MIME_BY_EXT
from backend.config import settings

_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
CHUNK_SIZE = 64 * 1024  # 64 KiB


async def _file_chunk_generator(file_path: Path, start: int, length: int) -> AsyncIterator[bytes]:
    remaining = length
    with open(file_path, "rb") as f:
        f.seek(start)
        while remaining > 0:
            read_size = min(CHUNK_SIZE, remaining)
            data = f.read(read_size)
            if not data:
                break
            remaining -= len(data)
            yield data


def stream_audio_file(file_path: Path, request: Request) -> StreamingResponse:
    ext = file_path.suffix.lower()
    if ext not in settings.audio_extensions:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Formato de áudio não suportado.",
        )

    try:
        file_size = os.path.getsize(file_path)
    except OSError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Arquivo indisponível.") from exc

    mime_type = MIME_BY_EXT.get(ext, "application/octet-stream")
    range_header = request.headers.get("range")

    common_headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
    }

    if not range_header:
        return StreamingResponse(
            _file_chunk_generator(file_path, 0, file_size),
            status_code=status.HTTP_200_OK,
            media_type=mime_type,
            headers={**common_headers, "Content-Length": str(file_size)},
        )

    match = _RANGE_RE.match(range_header.strip())
    if not match:
        raise HTTPException(
            status_code=status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE,
            detail="Cabeçalho Range inválido.",
            headers={"Content-Range": f"bytes */{file_size}"},
        )

    start_str, end_str = match.groups()
    if not start_str and not end_str:
        raise HTTPException(
            status_code=status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE,
            detail="Intervalo Range vazio.",
            headers={"Content-Range": f"bytes */{file_size}"},
        )

    if not start_str:
        # Suffix byte range: bytes=-500
        suffix = int(end_str)
        start = max(0, file_size - suffix)
        end = file_size - 1
    else:
        start = int(start_str)
        end = int(end_str) if end_str else file_size - 1

    if start >= file_size or end < start:
        raise HTTPException(
            status_code=status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE,
            detail="Intervalo fora do tamanho do arquivo.",
            headers={"Content-Range": f"bytes */{file_size}"},
        )

    end = min(end, file_size - 1)
    content_length = (end - start) + 1

    return StreamingResponse(
        _file_chunk_generator(file_path, start, content_length),
        status_code=status.HTTP_206_PARTIAL_CONTENT,
        media_type=mime_type,
        headers={
            **common_headers,
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(content_length),
        },
    )
