"""Low-memory procedural 3D & motion-graphics scene renderer for ULTRON Studio."""

import json
import math
import sys
from PIL import Image, ImageDraw, ImageFont


def draw_3d_perspective_grid(draw: ImageDraw.ImageDraw, w: int, h: int, accent: tuple[int, int, int]) -> None:
    horizon_y = int(h * 0.48)
    cx = w // 2
    # Radial glow lines
    for i in range(-8, 9):
        x_bottom = cx + int(i * (w * 0.14))
        draw.line([(cx, horizon_y), (x_bottom, h)], fill=(accent[0] // 3, accent[1] // 3, accent[2] // 3), width=1)
    # Horizontal perspective rungs
    for step in range(1, 14):
        t = (step / 14.0) ** 1.9
        y = horizon_y + int(t * (h - horizon_y))
        shade = max(20, int(40 + t * 90))
        draw.line([(0, y), (w, y)], fill=(shade // 3, shade // 2, shade), width=1)
    # Horizon line
    draw.line([(0, horizon_y), (w, horizon_y)], fill=accent, width=2)


def draw_3d_orbital(draw: ImageDraw.ImageDraw, w: int, h: int, accent: tuple[int, int, int]) -> None:
    cx, cy = w // 2, int(h * 0.45)
    base_r = int(min(w, h) * 0.24)
    for idx, mult in enumerate([0.55, 0.85, 1.15, 1.45]):
        rx = int(base_r * mult)
        ry = int(base_r * mult * (0.35 + 0.15 * idx))
        color = accent if idx == 1 else (55, 110, 140)
        draw.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], outline=color, width=2)
    # Isometric wireframe cube
    pts = []
    size = int(base_r * 0.42)
    for dx in (-1, 1):
        for dy in (-1, 1):
            pts.append((cx + dx * size, cy + dy * int(size * 0.65)))
    for i in range(len(pts)):
        for j in range(i + 1, len(pts)):
            draw.line([pts[i], pts[j]], fill=accent, width=2)


def draw_waveform(draw: ImageDraw.ImageDraw, w: int, h: int, accent: tuple[int, int, int]) -> None:
    cy = int(h * 0.46)
    amp = int(h * 0.14)
    prev = None
    for x in range(0, w, 6):
        t = x / max(1, w)
        y = cy + int(math.sin(t * math.pi * 8) * amp * math.sin(t * math.pi))
        if prev is not None:
            draw.line([prev, (x, y)], fill=accent, width=3)
        prev = (x, y)
    # Secondary harmonic
    prev = None
    for x in range(0, w, 8):
        t = x / max(1, w)
        y = cy + int(math.cos(t * math.pi * 5) * amp * 0.55)
        if prev is not None:
            draw.line([prev, (x, y)], fill=(255, 48, 70), width=2)
        prev = (x, y)


def draw_hud_card(draw: ImageDraw.ImageDraw, w: int, h: int, accent: tuple[int, int, int]) -> None:
    pad_x = int(w * 0.1)
    top_y = int(h * 0.22)
    bot_y = int(h * 0.72)
    draw.rectangle([pad_x, top_y, w - pad_x, bot_y], outline=accent, width=2)
    for k in range(1, 5):
        y = top_y + int((bot_y - top_y) * (k / 5.0))
        draw.line([(pad_x + 20, y), (w - pad_x - 20, y)], fill=(35, 50, 70), width=1)


def main() -> int:
    if len(sys.argv) != 2:
        return 2
    spec = json.loads(sys.argv[1])
    w = int(spec["width"])
    h = int(spec["height"])
    title = str(spec.get("title") or "ULTRON STUDIO")[:60]
    subtitle = str(spec.get("subtitle") or "")[:90]
    asset_type = str(spec.get("assetType") or "procedural_3d_grid")
    scene_index = int(spec.get("index") or 1)
    out_path = str(spec["outputPath"])

    img = Image.new("RGB", (w, h), (6, 8, 16))
    draw = ImageDraw.Draw(img)

    # Subtle background vertical gradient bands
    for y in range(0, h, 4):
        shade = 6 + int(10 * (y / max(1, h)))
        draw.line([(0, y), (w, y)], fill=(shade, shade + 2, shade + 10), width=4)

    accent = (0, 229, 255) if scene_index % 2 == 1 else (255, 72, 92)

    if asset_type == "procedural_orbital":
        draw_3d_orbital(draw, w, h, accent)
    elif asset_type == "procedural_waveform":
        draw_waveform(draw, w, h, accent)
    elif asset_type == "procedural_hud_card":
        draw_hud_card(draw, w, h, accent)
    else:
        draw_3d_perspective_grid(draw, w, h, accent)

    # Corner telemetry brackets
    m = max(16, int(min(w, h) * 0.04))
    b = max(20, int(min(w, h) * 0.05))
    draw.line([(m, m), (m + b, m)], fill=accent, width=2)
    draw.line([(m, m), (m, m + b)], fill=accent, width=2)
    draw.line([(w - m, h - m), (w - m - b, h - m)], fill=accent, width=2)
    draw.line([(w - m, h - m), (w - m, h - m - b)], fill=accent, width=2)

    try:
        font_lg = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", max(18, int(min(w, h) * 0.042)))
        font_sm = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", max(13, int(min(w, h) * 0.025)))
    except Exception:
        font_lg = ImageFont.load_default()
        font_sm = ImageFont.load_default()

    draw.text((m + 12, m + 12), f"ULTRON // SCENE 0{scene_index}", fill=accent, font=font_sm)
    draw.text((m + 12, int(h * 0.14)), title, fill=(244, 246, 252), font=font_lg)
    if subtitle:
        draw.text((m + 12, int(h * 0.78)), subtitle[:46], fill=(190, 205, 225), font=font_sm)

    img.save(out_path, format="PNG", optimize=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
