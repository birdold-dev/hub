"""Quita el fondo de los GIF de Gear, los recorta y los normaliza a un lienzo común.

Uso: python3 strip_bg.py <carpeta_gifs> <carpeta_salida>
- Fondo = píxeles "de fondo" (oscuros o blancos poco saturados) CONECTADOS con el borde,
  así lo blanco/negro que forma parte del dibujo (ropa, pelo, humo) se conserva.
- Todas las salidas comparten tamaño y línea de pies -> no hay saltos al cambiar de Gear.
"""
import sys
from collections import deque
from pathlib import Path
from PIL import Image, ImageFilter, ImageSequence

SRC, OUT = Path(sys.argv[1]), Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)
TARGET_H = 220          # alto final del personaje (px)
WORK_SCALE = 0.5        # la máscara se calcula a media resolución (más rápido)

def detect_kind(path):
    """Devuelve ('light'|'dark', color dominante del borde)."""
    from collections import Counter
    im = Image.open(path).convert('RGB'); w, h = im.size
    border = Counter()
    for x in range(0, w, 2):
        border[im.getpixel((x, 0))] += 1; border[im.getpixel((x, h - 1))] += 1
    for y in range(0, h, 2):
        border[im.getpixel((0, y))] += 1; border[im.getpixel((w - 1, y))] += 1
    color = border.most_common(1)[0][0]
    return ('light' if sum(color) / 3 > 128 else 'dark'), color


MIN_ISLAND = 60  # px (a media resolución): trozos más pequeños se consideran restos de fondo
LIGHT_TOL = 4   # en fondos claros solo cuenta el color exacto del fondo (+-4)


def is_bg(px, kind, bgc):
    r, g, b = px[:3]
    if kind == 'dark':   # fondo oscuro con textura: rango amplio
        hi, lo = max(r, g, b), min(r, g, b)
        return hi < 50 and hi - lo < 18
    # Fondo claro: los blancos del personaje van rodeados de contornos/sombras grises
    # (236, 227...). Con tolerancia estrecha esos contornos actúan de barrera.
    return abs(r - bgc[0]) <= LIGHT_TOL and abs(g - bgc[1]) <= LIGHT_TOL and abs(b - bgc[2]) <= LIGHT_TOL


def bg_mask(frame, kind, bgc):
    small = frame.resize((int(frame.width * WORK_SCALE), int(frame.height * WORK_SCALE)), Image.BILINEAR)
    w, h = small.size
    data = small.load()
    cand = bytearray(w * h)
    for y in range(h):
        for x in range(w):
            if is_bg(data[x, y], kind, bgc):
                cand[y * w + x] = 1
    seen = bytearray(w * h)
    q = deque()
    for x in range(w):
        for y in (0, h - 1):
            i = y * w + x
            if cand[i] and not seen[i]:
                seen[i] = 1; q.append(i)
    for y in range(h):
        for x in (0, w - 1):
            i = y * w + x
            if cand[i] and not seen[i]:
                seen[i] = 1; q.append(i)
    while q:
        i = q.popleft()
        x, y = i % w, i // w
        for j in (i - 1 if x > 0 else -1, i + 1 if x < w - 1 else -1, i - w if y > 0 else -1, i + w if y < h - 1 else -1):
            if j >= 0 and cand[j] and not seen[j]:
                seen[j] = 1; q.append(j)
    # Islas sueltas (motas de fondo que no llegaron a conectar con el borde): se borran.
    keep = bytearray(w * h)
    visited = bytearray(w * h)
    for start in range(w * h):
        if seen[start] or visited[start]:
            continue
        comp = [start]; visited[start] = 1; k = 0
        while k < len(comp):
            i = comp[k]; k += 1
            x, y = i % w, i // w
            for j in (i - 1 if x > 0 else -1, i + 1 if x < w - 1 else -1, i - w if y > 0 else -1, i + w if y < h - 1 else -1):
                if j >= 0 and not seen[j] and not visited[j]:
                    visited[j] = 1; comp.append(j)
        if len(comp) >= MIN_ISLAND:
            for i in comp:
                keep[i] = 1
    # alpha: 0 en el fondo, 255 en el personaje
    alpha = Image.frombytes('L', (w, h), bytes(255 if k else 0 for k in keep))
    alpha = alpha.resize(frame.size, Image.BILINEAR)
    alpha = alpha.filter(ImageFilter.MinFilter(3))      # come 1px de halo del fondo
    return alpha.filter(ImageFilter.GaussianBlur(0.8))  # borde suave


results = {}
for n in range(1, 6):
    src = SRC / f'gear{n}.gif'
    kind, bgc = detect_kind(src)
    im = Image.open(src)
    frames, durations = [], []
    for fr in ImageSequence.Iterator(im):
        rgba = fr.convert('RGBA')
        rgba.putalpha(bg_mask(rgba, kind, bgc))
        frames.append(rgba)
        durations.append(fr.info.get('duration', im.info.get('duration', 100)) or 100)
    # caja que engloba al personaje en TODOS los frames
    box = None
    for f in frames:
        b = f.getchannel('A').point(lambda a: 255 if a > 24 else 0).getbbox()
        if b:
            box = b if box is None else (min(box[0], b[0]), min(box[1], b[1]), max(box[2], b[2]), max(box[3], b[3]))
    results[n] = (frames, durations, box)
    print(f'gear{n} ({kind}, fondo {bgc}): {len(frames)} frames, caja {box}', flush=True)

# Escala: misma altura de personaje para todos; lienzo común (ancho = el mayor)
scaled = {}
for n, (frames, durations, box) in results.items():
    bw, bh = box[2] - box[0], box[3] - box[1]
    k = TARGET_H / bh
    scaled[n] = ([f.crop(box).resize((max(1, round(bw * k)), TARGET_H), Image.LANCZOS) for f in frames], durations)
canvas_w = max(fr[0].width for fr, _ in scaled.values())
for n, (frames, durations) in scaled.items():
    out = []
    for f in frames:
        c = Image.new('RGBA', (canvas_w, TARGET_H), (0, 0, 0, 0))
        c.paste(f, ((canvas_w - f.width) // 2, TARGET_H - f.height), f)   # centrado, pies abajo
        out.append(c)
    dest = OUT / f'gear{n}.webp'
    out[0].save(dest, save_all=True, append_images=out[1:], duration=durations, loop=0,
                quality=82, alpha_quality=90, method=5, lossless=False)
    print(f'-> {dest.name}: {canvas_w}x{TARGET_H}, {dest.stat().st_size // 1024} KB', flush=True)
