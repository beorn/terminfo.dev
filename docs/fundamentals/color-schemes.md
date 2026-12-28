---
outline: [2, 3]
prev: false
next: false
---

# Color Schemes

<p class="page-tagline">The colors a user can set, and how an app reads them</p>

A color scheme gives a shade to each of the 16 named colors, and to the default text and background, often also to the cursor and the selection.

| Color | How an app asks |
| --- | --- |
| One of the 16, number N | `OSC 4 ; N ; ?` |
| Default text | `OSC 10 ; ?` |
| Default background | `OSC 11 ; ?` |
| Cursor | `OSC 12 ; ?` |
| Selection background | `OSC 17 ; ?` |
| Selection text | `OSC 19 ; ?` |

End each one with `ESC \`; BEL works too. A terminal that answers sends the same command back with the color in place of the question mark, such as `rgb:1e1e/1e1e/2e2e`. Not every terminal answers every question; the [feature pages](/extensions) show which do.

## Dark or light

An app can read the background with OSC 11 and work out whether it is dark. Some terminals also say whether the scheme is meant as dark or light: the answer to `CSI ? 996 n` is `CSI ? 997 ; 1 n` for dark and `CSI ? 997 ; 2 n` for light. With mode 2031 on, they send it again when the user changes the scheme.

## Using it

Text in one of the 16 colors follows the user's scheme by itself. A 24-bit color doesn't, so check that it can be read on the background the user has.

