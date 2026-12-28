---
outline: [2, 3]
prev: false
next: false
---

# Color Fundamentals

<p class="page-tagline">Three ways to name a color</p>

| Way | Text | Background | What it means |
| --- | --- | --- | --- |
| 16 colors | `CSI 30`–`37 m`, `90`–`97 m` | `CSI 40`–`47 m`, `100`–`107 m` | A name such as red. The user's color scheme decides the shade. |
| 256 colors | `CSI 38;5;N m` | `CSI 48;5;N m` | A number in a table. |
| Truecolor | `CSI 38;2;R;G;B m` | `CSI 48;2;R;G;B m` | Red, green and blue, each from 0 to 255. |

`CSI 39 m` goes back to the default text color and `CSI 49 m` to the default background.

30 to 37 and 40 to 47 are in ECMA-48. The bright ones, 90 to 97 and 100 to 107, come from IBM's aixterm.

## The 256 colors

0 to 15 are the 16 named colors. 16 to 231 are a cube of six levels each of red, green and blue. 232 to 255 are grays. A program or the user can change any of them, with [OSC 4](/extensions/osc-4-color-palette) or in the terminal's settings.

## Truecolor

The terminal gets exact numbers. What you see can still differ, because of transparency or the color settings of the window and the screen.

## Coloring text or changing the color

`CSI … m` colors the text that comes next. OSC 4, OSC 10 and OSC 11 change a color itself, so text that is already on the screen can change too.

