"""Build the TitipPC logo kit masters (symbol, small cut, wordmark, lockups, colour variants)."""
import sys
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

FONT = Path(sys.argv[1]); OUT = Path(sys.argv[2]); OUT.mkdir(parents=True, exist_ok=True)
INK, GOLD, GOLD_DK, LIGHT = "#12141F", "#D8B46A", "#A9822F", "#F1EEE7"

def symbol_parts(hole_r, neck_w, base_h, dy=-6):
    # tag body: right corners r16, soft point at the left, string hole near the point
    body = (f"M84 {56+dy}H208A16 16 0 0 1 224 {72+dy}V{160+dy}A16 16 0 0 1 208 {176+dy}H84"
            f"L36.58 {121.29+dy}Q32 {116+dy} 36.58 {110.71+dy}Z"
            f"M{76-hole_r} {116+dy}A{hole_r} {hole_r} 0 1 0 {76+hole_r} {116+dy}A{hole_r} {hole_r} 0 1 0 {76-hole_r} {116+dy}Z")
    nx = 140 - neck_w / 2
    by = 196 + dy
    stand = (f"M{nx} {170+dy}H{nx+neck_w}V{by+1}H{nx}Z"
             f"M{106+base_h/2} {by}H{174-base_h/2}A{base_h/2} {base_h/2} 0 0 1 {174-base_h/2} {by+base_h}"
             f"H{106+base_h/2}A{base_h/2} {base_h/2} 0 0 1 {106+base_h/2} {by}Z")
    return body, stand

MAIN = symbol_parts(14, 20, 16)
SMALL = symbol_parts(19, 30, 24, dy=-8)

def symbol_svg(parts, col, stand_col=None, bg=None, size=256, pad=0):
    body, stand = parts
    v = f"{-pad} {-pad} {256+2*pad} {256+2*pad}"
    rect = f'<rect x="{-pad}" y="{-pad}" width="{256+2*pad}" height="{256+2*pad}" rx="{(256+2*pad)*0.22:.1f}" fill="{bg}"/>' if bg else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{v}" width="{size}" height="{size}"><title>TitipPC</title>{rect}'
            f'<path fill="{col}" fill-rule="evenodd" d="{body}"/><path fill="{stand_col or col}" d="{stand}"/></svg>\n')

def instance(w): return instancer.instantiateVariableFont(TTFont(FONT), {"wght": w})
def text_path(font, text, tracking=0):
    gs = font.getGlyphSet(); cmap = font.getBestCmap(); upm = font["head"].unitsPerEm; hmtx = font["hmtx"]
    x = 0; pen = SVGPathPen(gs)
    for ch in text:
        g = cmap[ord(ch)]
        gs[g].draw(TransformPen(pen, (1, 0, 0, -1, x, 0)))
        x += hmtx[g][0] + tracking * upm
    return pen.getCommands(), x, upm

bold = instance(800)
p1, w1, upm = text_path(bold, "Titip", -0.015)
p2, w2, _ = text_path(bold, "PC", -0.015)
asc = bold["OS/2"].sCapHeight or 0.7 * upm

def wordmark(c1, c2, s, x0, base):
    return (f'<g transform="translate({x0:.2f} {base:.2f}) scale({s:.5f})"><path fill="{c1}" d="{p1}"/>'
            f'<path fill="{c2}" transform="translate({w1:.1f} 0)" d="{p2}"/></g>')

def lockup_h(col, t1, t2, bg=None):
    cap = 256 * 0.32; s = cap / asc; gap = 256 * 0.16
    width = 256 + gap + (w1 + w2) * s
    base = 122 + cap / 2
    body, stand = MAIN
    rect = f'<rect width="{width+64:.1f}" height="320" x="-32" y="-32" fill="{bg}"/>' if bg else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-32 -32 {width+64:.1f} 320"><title>TitipPC</title>{rect}'
            f'<path fill="{col}" fill-rule="evenodd" d="{body}"/><path fill="{col}" d="{stand}"/>{wordmark(t1, t2, s, 256+gap, base)}</svg>\n')

def lockup_v(col, t1, t2, bg=None):
    cap = 256 * 0.30; s = cap / asc; ww = (w1 + w2) * s; width = max(256, ww); xs = (width - 256) / 2
    base = 220 + 256 * 0.16 + cap; h = base + 32
    body, stand = MAIN
    rect = f'<rect width="{width+64:.1f}" height="{h+64:.1f}" x="-32" y="-32" fill="{bg}"/>' if bg else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-32 -32 {width+64:.1f} {h+64:.1f}"><title>TitipPC</title>{rect}'
            f'<g transform="translate({xs:.2f} 0)"><path fill="{col}" fill-rule="evenodd" d="{body}"/><path fill="{col}" d="{stand}"/></g>'
            f'{wordmark(t1, t2, s, (width-ww)/2, base)}</svg>\n')

def wordmark_only(t1, t2):
    s = 100 / asc; ww = (w1 + w2) * s
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16 -16 {ww+32:.1f} 132"><title>TitipPC</title>{wordmark(t1, t2, s, 0, 100)}</svg>\n')

files = {
    "symbol-black.svg": symbol_svg(MAIN, "#000"),
    "symbol-gold.svg": symbol_svg(MAIN, GOLD),
    "symbol-ink.svg": symbol_svg(MAIN, INK),
    "symbol-white.svg": symbol_svg(MAIN, "#FFF"),
    "symbol-small-black.svg": symbol_svg(SMALL, "#000"),
    "appicon-dark.svg": symbol_svg(MAIN, GOLD, bg=INK, pad=56),
    "appicon-small-dark.svg": symbol_svg(SMALL, GOLD, bg=INK, pad=36),
    "lockup-h-light.svg": lockup_h(INK, INK, GOLD_DK),
    "lockup-h-dark.svg": lockup_h(GOLD, LIGHT, GOLD, bg=INK),
    "lockup-h-black.svg": lockup_h("#000", "#000", "#000"),
    "lockup-h-white.svg": lockup_h("#FFF", "#FFF", "#FFF"),
    "lockup-v-light.svg": lockup_v(INK, INK, GOLD_DK),
    "lockup-v-dark.svg": lockup_v(GOLD, LIGHT, GOLD, bg=INK),
    "wordmark-light.svg": wordmark_only(INK, GOLD_DK),
    "wordmark-dark.svg": wordmark_only(LIGHT, GOLD),
}
for n, svg in files.items():
    (OUT / n).write_text(svg, encoding="utf-8"); print("wrote", n)
