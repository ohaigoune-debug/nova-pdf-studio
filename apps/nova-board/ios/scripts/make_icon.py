#!/usr/bin/env python3
"""NOVA Board app icon (1024×1024, no alpha): a white board on brand blue, a calligraphic stroke, a nova spark.

    pip install cairocffi && python3 scripts/make_icon.py   # writes NovaBoard/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon.png
"""
import math, os
import cairocffi as cairo

S = 1024
surf = cairo.ImageSurface(cairo.FORMAT_RGB24, S, S)
c = cairo.Context(surf)

# Background: brand blue (#1C50F9) deepening towards the bottom corner.
g = cairo.LinearGradient(0, 0, S, S)
g.add_color_stop_rgb(0.0, 0.20, 0.42, 1.00)
g.add_color_stop_rgb(0.55, 0.11, 0.31, 0.98)
g.add_color_stop_rgb(1.0, 0.04, 0.13, 0.55)
c.set_source(g); c.paint()
rg = cairo.RadialGradient(S * 0.28, S * 0.2, 10, S * 0.28, S * 0.2, S * 0.75)
rg.add_color_stop_rgba(0, 1, 1, 1, 0.22); rg.add_color_stop_rgba(1, 1, 1, 1, 0)
c.set_source(rg); c.paint()


def rrect(x, y, w, h, r):
    c.new_sub_path()
    c.arc(x + w - r, y + r, r, -math.pi / 2, 0)
    c.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
    c.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
    c.arc(x + r, y + r, r, math.pi, 1.5 * math.pi)
    c.close_path()


# Board: soft shadow, then the white surface.
bx, by, bw, bh = 150, 232, 724, 470
for i, a in enumerate([0.05, 0.06, 0.07, 0.08]):
    off = 44 - i * 9
    rrect(bx - off / 2, by + 34 - off / 4, bw + off, bh + off / 2, 70 + off / 2)
    c.set_source_rgba(0.01, 0.05, 0.25, a); c.fill()
rrect(bx, by, bw, bh, 66)
wg = cairo.LinearGradient(0, by, 0, by + bh)
wg.add_color_stop_rgb(0, 1, 1, 1); wg.add_color_stop_rgb(1, 0.93, 0.95, 1.0)
c.set_source(wg); c.fill()

# Stand of the display.
c.set_source_rgb(1, 1, 1)
rrect(S / 2 - 22, by + bh - 4, 44, 96, 10); c.fill()
rrect(S / 2 - 150, by + bh + 84, 300, 34, 17); c.fill()

# Calligraphic stroke: a flat nib at 50° gives thick and thin parts.
pts = []
N = 260
for i in range(N + 1):
    t = i / N
    x = bx + 96 + t * (bw - 215)
    y = by + bh * 0.52 + math.sin(t * math.pi * 2.6 - 1.15) * 118 * (1 - 0.18 * t)
    pts.append((x, y))
nib = -math.radians(50)
W = 74
left, right = [], []
for i, (x, y) in enumerate(pts):
    x0, y0 = pts[max(0, i - 2)]; x1, y1 = pts[min(N, i + 2)]
    d = math.atan2(y1 - y0, x1 - x0)
    w = W * (0.16 + 0.84 * abs(math.sin(d - nib)))
    taper = min(1.0, i / 34 + 0.12, (N - i) / 20 + 0.3)
    w *= max(0.2, taper)
    nx, ny = -math.sin(d), math.cos(d)
    left.append((x + nx * w / 2, y + ny * w / 2)); right.append((x - nx * w / 2, y - ny * w / 2))
c.move_to(*left[0])
for p in left[1:]: c.line_to(*p)
for p in reversed(right): c.line_to(*p)
c.close_path()
sg = cairo.LinearGradient(bx, 0, bx + bw, 0)
sg.add_color_stop_rgb(0, 0.04, 0.10, 0.36); sg.add_color_stop_rgb(1, 0.11, 0.31, 0.98)
c.set_source(sg); c.fill()

# Nova spark where the stroke ends.
sx, sy = pts[-1][0] + 34, pts[-1][1] - 44


def spark(cx, cy, r, inner=0.22):
    c.new_path()
    for k in range(8):
        ang = -math.pi / 2 + k * math.pi / 4
        rad = r if k % 2 == 0 else r * inner
        px, py = cx + math.cos(ang) * rad, cy + math.sin(ang) * rad
        c.line_to(px, py) if k else c.move_to(px, py)
    c.close_path()


gl = cairo.RadialGradient(sx, sy, 4, sx, sy, 120)
gl.add_color_stop_rgba(0, 1.0, 0.82, 0.25, 0.55); gl.add_color_stop_rgba(1, 1.0, 0.82, 0.25, 0)
c.set_source(gl); c.arc(sx, sy, 120, 0, 2 * math.pi); c.fill()
spark(sx, sy, 78); c.set_source_rgb(1.0, 0.78, 0.16); c.fill()
spark(sx, sy, 40, 0.3); c.set_source_rgb(1.0, 0.95, 0.75); c.fill()

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "NovaBoard", "Resources", "Assets.xcassets", "AppIcon.appiconset", "AppIcon.png")
surf.write_to_png(out)
print("wrote", os.path.normpath(out))
