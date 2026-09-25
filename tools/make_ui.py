"""
Генерирует текстуры кнопок и иконок в едином стиле.

Запуск из корня проекта:  python3 tools/make_ui.py
Файлы перезаписываются под теми же именами, что ждёт data.js.

Кнопка — 9-slice (PanelSprite): поля в data.js должны совпадать с MARGINS.
"""
from PIL import Image, ImageDraw, ImageFilter

SS = 4  # суперсэмплинг для сглаживания краёв

# Размер текстуры кнопки и поля 9-slice (left, top, right, bottom).
BTN_W, BTN_H = 240, 120
MARGINS = (36, 36, 36, 50)

RADIUS = 30
EDGE = 10       # высота "объёмного" нижнего края
SHADOW = 6      # мягкая тень под кнопкой
BORDER = 3

PALETTES = {
    "Blue": dict(top=(92, 188, 255), bottom=(30, 120, 232), edge=(18, 78, 168), border=(12, 58, 128)),
    "Red": dict(top=(255, 128, 92), bottom=(232, 64, 56), edge=(160, 34, 34), border=(118, 22, 22)),
}


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def rounded_mask(size, box, radius):
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, radius=radius, fill=255)
    return mask


def vertical_gradient(size, top, bottom, y0, y1):
    w, h = size
    img = Image.new("RGB", size)
    px = ImageDraw.Draw(img)
    for y in range(h):
        t = min(1.0, max(0.0, (y - y0) / max(1, y1 - y0)))
        px.line([(0, y), (w, y)], fill=lerp(top, bottom, t))
    return img


def draw_button(w, h, pal, pressed=False, hovered=False):
    """Кнопка с лицевой частью, объёмным краем и тенью. Размеры — в итоговых пикселях."""
    W, H = w * SS, h * SS
    r, edge, shadow, border = RADIUS * SS, EDGE * SS, SHADOW * SS, BORDER * SS
    face_h = H - edge - shadow
    shift = (edge - 3 * SS) if pressed else 0  # нажатая кнопка "проседает"
    top_c, bottom_c = pal["top"], pal["bottom"]
    if hovered:
        top_c, bottom_c = lerp(top_c, (255, 255, 255), 0.12), lerp(bottom_c, (255, 255, 255), 0.08)

    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))

    # Тень
    sh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((0, edge + shadow // 2, W - 1, H - 1), radius=r, fill=(0, 0, 0, 90))
    out.alpha_composite(sh.filter(ImageFilter.GaussianBlur(shadow / 2)))

    # Объёмный край (под лицевой частью, смещён вниз)
    ImageDraw.Draw(out).rounded_rectangle((0, edge, W - 1, face_h + edge - 1), radius=r, fill=pal["border"] + (255,))
    ImageDraw.Draw(out).rounded_rectangle(
        (border, edge + border, W - 1 - border, face_h + edge - 1 - border), radius=r - border, fill=pal["edge"] + (255,)
    )

    # Лицевая часть: обводка + градиент + блик сверху
    y0 = shift
    ImageDraw.Draw(out).rounded_rectangle((0, y0, W - 1, y0 + face_h - 1), radius=r, fill=pal["border"] + (255,))
    inner = (border, y0 + border, W - 1 - border, y0 + face_h - 1 - border)
    grad = vertical_gradient((W, H), top_c, bottom_c, inner[1], inner[3]).convert("RGBA")
    out.paste(grad, (0, 0), rounded_mask((W, H), inner, r - border))

    gloss = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gh = (face_h - 2 * border) * 0.42
    ImageDraw.Draw(gloss).rounded_rectangle(
        (inner[0] + 3 * SS, inner[1] + 2 * SS, inner[2] - 3 * SS, inner[1] + gh), radius=r - border - 3 * SS, fill=(255, 255, 255, 46)
    )
    out.alpha_composite(gloss)

    return out.resize((w, h), Image.LANCZOS)


def draw_icon(size, pal, glyph):
    """Квадратная кнопка-иконка в стиле кнопок; glyph рисует белый символ на слое 0..1."""
    img = draw_button(size, size, pal).resize((size * SS, size * SS), Image.LANCZOS)
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    face_h = (size - EDGE - SHADOW) * SS
    glyph(ImageDraw.Draw(layer), size * SS, face_h)
    shadow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    shadow.paste((*pal["border"], 200), (0, 2 * SS), layer)
    img.alpha_composite(shadow)
    img.alpha_composite(layer)
    return img.resize((size, size), Image.LANCZOS)


WHITE = (255, 255, 255, 255)


def pause_glyph(d, s, fh):
    bw, bh = s * 0.13, fh * 0.44
    cy = fh / 2
    for cx in (s * 0.38, s * 0.62):
        d.rounded_rectangle((cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2), radius=bw * 0.3, fill=WHITE)


def note_glyph(d, s, fh, crossed=False):
    cy = fh / 2
    # две ноты, соединённые ребром
    hx, hy, hr = s * 0.38, cy + fh * 0.16, s * 0.085
    hx2 = s * 0.62
    sw = s * 0.045
    for x in (hx, hx2):
        d.ellipse((x - hr * 1.15, hy - hr * 0.9, x + hr * 1.15, hy + hr * 0.9), fill=WHITE)
        d.rectangle((x + hr * 1.15 - sw, hy - fh * 0.34, x + hr * 1.15, hy), fill=WHITE)
    d.polygon(
        [
            (hx + hr * 1.15 - sw, hy - fh * 0.34),
            (hx2 + hr * 1.15, hy - fh * 0.40),
            (hx2 + hr * 1.15, hy - fh * 0.30),
            (hx + hr * 1.15 - sw, hy - fh * 0.24),
        ],
        fill=WHITE,
    )
    if crossed:
        w = s * 0.07
        d.line((s * 0.24, cy - fh * 0.30, s * 0.76, cy + fh * 0.30), fill=(230, 60, 60, 255), width=int(w))


def bulb_glyph(d, s, fh):
    cx, cy = s / 2, fh * 0.44
    r = s * 0.19
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=WHITE)
    # горлышко и цоколь
    d.polygon([(cx - r * 0.62, cy + r * 0.72), (cx + r * 0.62, cy + r * 0.72), (cx + r * 0.42, cy + r * 1.35), (cx - r * 0.42, cy + r * 1.35)], fill=WHITE)
    for i, k in enumerate((1.48, 1.78)):
        w = r * (0.42 - 0.06 * i)
        d.rounded_rectangle((cx - w, cy + r * k, cx + w, cy + r * (k + 0.2)), radius=r * 0.08, fill=WHITE)
    # лучи
    for x1, y1, x2, y2 in ((-1.45, -0.95, -1.9, -1.35), (1.45, -0.95, 1.9, -1.35), (0, -1.35, 0, -1.9), (-1.6, 0.05, -2.1, 0.05), (1.6, 0.05, 2.1, 0.05)):
        d.line((cx + r * x1, cy + r * y1, cx + r * x2, cy + r * y2), fill=WHITE, width=int(s * 0.04))


def main():
    for color, pal in PALETTES.items():
        draw_button(BTN_W, BTN_H, pal).save(f"{color} Button With Shadow_Idle.png")
        draw_button(BTN_W, BTN_H, pal, hovered=True).save(f"{color} Button With Shadow_Hovered.png")
        draw_button(BTN_W, BTN_H, pal, pressed=True).save(f"{color} Button With Shadow_Pressed.png")

    blue = PALETTES["Blue"]
    draw_icon(192, blue, pause_glyph).save("Pause button.png")
    draw_icon(192, blue, bulb_glyph).save("Hint button.png")
    pressed = draw_button(192, 192, blue, pressed=True).resize((192 * SS, 192 * SS), Image.LANCZOS)
    layer = Image.new("RGBA", pressed.size, (0, 0, 0, 0))
    shift = (EDGE - 3) * SS
    bulb_glyph(ImageDraw.Draw(layer), 192 * SS, (192 - EDGE - SHADOW) * SS)
    layer = layer.transform(layer.size, Image.AFFINE, (1, 0, 0, 0, 1, -shift))
    pressed.alpha_composite(layer)
    pressed.resize((192, 192), Image.LANCZOS).save("Hint button_pressed.png")
    draw_icon(192, blue, note_glyph).save(
        "faef09ed21193d52c5319b2eb4098445095e536c6c5ff96a4976c87daa4ea36e_Music button_on.png"
    )
    draw_icon(192, blue, lambda d, s, fh: note_glyph(d, s, fh, crossed=True)).save(
        "7751fc9d5b3a7f239fc2bf3afe87b9021c95d98d9306f33326d764ef7d9a66b6_Music button_off.png"
    )


if __name__ == "__main__":
    main()
