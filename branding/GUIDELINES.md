# TitipPC — logo guidelines

## Idea
A monitor whose body is a claim tag, with the string hole at the point. The admin hands ("titip") the family PC over to the app, and the tag marks it clearly.

## Files
| Use | File |
|---|---|
| Symbol, light backgrounds | `symbol-ink.svg` |
| Symbol, dark backgrounds | `symbol-gold.svg` |
| One colour | `symbol-black.svg`, `symbol-white.svg` |
| 32 px and smaller | `symbol-small-black.svg` (bigger hole, thicker stand) |
| Horizontal lockup | `lockup-h-light.svg`, `lockup-h-dark.svg`, `lockup-h-black.svg`, `lockup-h-white.svg` |
| Stacked lockup | `lockup-v-light.svg`, `lockup-v-dark.svg` |
| Wordmark only | `wordmark-light.svg`, `wordmark-dark.svg` |
| App icon (gold on ink) | `appicon-dark.svg`, `dist/icon-192.png`, `dist/icon-512.png`, `dist/maskable-512.png`, `dist/apple-touch-icon.png` |
| Windows icon | `dist/titippc.ico` (16–256 px) |
| Favicon | `dist/favicon.svg`, `dist/favicon.ico`, `dist/favicon-16/32/48.png` |

## Colour
| Name | HEX | Use |
|---|---|---|
| Ink | `#12141F` | symbol and text on light backgrounds; app-icon tile |
| Gold 400 | `#D8B46A` | symbol on dark; "PC" on dark |
| Gold 600 | `#A9822F` | "PC" on light (contrast) |
| Paper | `#F1EEE7` | "Titip" on dark |

## Type
Wordmark: Plus Jakarta Sans ExtraBold (800), tracking −1.5 %, set as outlines (SIL Open Font License, see `OFL.txt`). "Titip" takes the text colour and "PC" takes gold. In one-colour versions both take the same colour.

## Clear space and minimum size
- Clear space on every side: the diameter of the string hole × 2.
- Minimum size: the symbol at 16 px (use the small cut up to 32 px); the horizontal lockup at 96 px wide.

## Don't
- Recolour outside the palette, add gradients, shadows or outlines.
- Fill the string hole, or rotate or mirror the tag.
- Put "Titip" and "PC" in different weights or fonts, or add a space ("Titip PC").
- Place the ink symbol on dark backgrounds or the gold symbol on light ones (low contrast).

## Rebuild
`python build.py <PlusJakartaSans-variable.ttf> <out-dir>` regenerates every master SVG.
