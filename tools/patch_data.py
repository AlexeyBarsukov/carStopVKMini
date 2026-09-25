"""
Правки внешнего вида в экспортированном data.js (исходника GDevelop нет).

Запуск из корня проекта:  python3 tools/patch_data.py
Скрипт идемпотентен: повторный запуск ничего не ломает.
"""
import json
import re

PATH = "data.js"
PREFIX = "gdjs.projectData = "

FONT_FILE = "Rubik-ExtraBold.ttf"  # в LuckiestGuy/CantoraOne нет кириллицы
BUTTON_MARGINS = dict(leftMargin=36.0, topMargin=36.0, rightMargin=36.0, bottomMargin=50.0)
BUTTON_TEXTURE_SIZE = dict(width=240.0, height=120.0)
# Цвет тени подписи — тёмный оттенок цвета кнопки.
LABEL_SHADOW = {"Blue": "12;58;128", "Red": "118;22;22"}
LABEL_SIZE = 72.0
LABEL_SIZE_BIG = {"PlayButton": 96.0}
TEXT_OUTLINE = "16;36;60"

src = open(PATH, encoding="utf-8").read()
head, rest = src.split(PREFIX, 1)
data, end = json.JSONDecoder().raw_decode(rest)
tail = rest[end:]

# 1. Шрифт с кириллицей вместо LuckiestGuy и CantoraOne.
for res in data["resources"]["resources"]:
    if res["kind"] == "font":
        res["file"] = FONT_FILE

objects = list(data["objects"])
for layout in data["layouts"]:
    objects += layout["objects"]


def button_color(children):
    texture = children.get("Idle", {}).get("texture", "")
    for color in LABEL_SHADOW:
        if texture.startswith(color + " Button"):
            return color
    return None


for obj in objects:
    # 2. Кнопки: новые текстуры тянутся (не тайлятся), подпись с тенью.
    if obj["type"] == "PanelSpriteButton::PanelSpriteButton":
        children = obj["childrenContent"]
        color = button_color(children)
        if not color:
            continue
        for state in ("Idle", "Hovered", "Pressed"):
            children[state].update(BUTTON_MARGINS, **BUTTON_TEXTURE_SIZE, tiled=False)
        # Нижний объёмный край выше не центрируем подпись — сдвигаем её вверх.
        obj["content"].update(TopPadding=24.0, BottomPadding=40.0, PressedLabelOffsetY=7.0)
        size = LABEL_SIZE_BIG.get(obj["name"], LABEL_SIZE)
        label = children["Label"]
        label.update(characterSize=size)
        label["content"].update(
            characterSize=size,
            isShadowEnabled=True,
            shadowColor=LABEL_SHADOW[color],
            shadowOpacity=220.0,
            shadowDistance=5.0,
            shadowAngle=90.0,
            shadowBlurRadius=0.0,
            isOutlineEnabled=False,
        )
        if obj["name"] == "SubmitScoreButton":
            label["string"] = label["content"]["text"] = "Сохранить"

    # 3. Тексты: белые с одинаковой тёмной обводкой.
    elif obj["type"] == "TextObject::Text":
        content = obj["content"]
        if obj["name"] == "Play_Text":
            continue  # подложка под кнопкой, не видна
        content.update(color="255;255;255", isOutlineEnabled=True, outlineColor=TEXT_OUTLINE)
        content["outlineThickness"] = max(8.0, min(12.0, content.get("outlineThickness", 8.0)))
        if obj["name"] == "CurrentLevel_Text":
            # Rubik шире LuckiestGuy: при 100 слово "Уровень" не влезает в рамку и рвётся.
            content.update(outlineThickness=12.0, characterSize=78.0)
        if obj["name"] == "ViewLeaderboard_Text":
            content["text"] = "Рекорды"
        if obj["name"] == "OpenGDevelop_Text":
            content["text"] = ""  # "Edit this game in GDevelop"

    # 4. Иконки перерисованы в 192×192 — маска нажатия должна покрыть всю картинку.
    elif obj["name"] == "MusicButton":
        for anim in obj["animations"]:
            for direction in anim["directions"]:
                for sprite in direction["sprites"]:
                    sprite["customCollisionMask"] = [
                        [{"x": 0.0, "y": 0.0}, {"x": 192.0, "y": 0.0}, {"x": 192.0, "y": 192.0}, {"x": 0.0, "y": 192.0}]
                    ]

out = head + PREFIX + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + tail
open(PATH, "w", encoding="utf-8").write(out)
print("data.js обновлён")
