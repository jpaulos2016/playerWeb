#!/usr/bin/env python3
"""Gera ícones PNG PWA (180, 192, 512 e maskable 512) sem depender de Node.js."""

from pathlib import Path
from PIL import Image, ImageDraw

OUT_DIR = Path(__file__).resolve().parent.parent / "frontend"


def draw_icon(size: int, padding_ratio: float = 0.0) -> Image.Image:
    img = Image.new("RGBA", (size, size), (11, 11, 13, 255))
    draw = ImageDraw.Draw(img)
    pad = int(size * padding_ratio)
    cx, cy = size // 2, size // 2
    r_outer = int((size // 2 - pad) * 0.72)
    r_inner = int((size // 2 - pad) * 0.50)
    stroke = max(2, int(size * 0.032))

    draw.ellipse((cx - r_outer, cy - r_outer, cx + r_outer, cy + r_outer), outline=(39, 39, 42, 255), width=stroke)
    draw.ellipse((cx - r_inner, cy - r_inner, cx + r_inner, cy + r_inner), outline=(220, 38, 38, 255), width=max(2, stroke - 2))

    tri_r = int((size // 2 - pad) * 0.25)
    points = [
        (cx - int(tri_r * 0.65), cy - tri_r),
        (cx - int(tri_r * 0.65), cy + tri_r),
        (cx + int(tri_r * 1.1), cy),
    ]
    draw.polygon(points, fill=(220, 38, 38, 255))
    return img


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    draw_icon(180, 0.06).save(OUT_DIR / "apple-touch-icon.png")
    draw_icon(192, 0.05).save(OUT_DIR / "pwa-192x192.png")
    draw_icon(512, 0.05).save(OUT_DIR / "pwa-512x512.png")
    draw_icon(512, 0.16).save(OUT_DIR / "pwa-maskable-512x512.png")
    print("Ícones PNG PWA gerados em", OUT_DIR)


if __name__ == "__main__":
    main()
