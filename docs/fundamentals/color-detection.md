---
outline: [2, 3]
prev: false
next: false
---

# Color Detection

<p class="page-tagline">How an app finds out which colors it can use</p>

## What the user asked for

This comes first. An option of the app itself, such as `--color=never`, decides. After that comes [`NO_COLOR`](https://no-color.org): when it is set and not empty, the app adds no color.

## What the environment says

- `COLORTERM` set to `truecolor` or `24bit`: the terminal says it takes 24-bit colors. SSH doesn't pass this variable on unless both sides are set up for it, so a missing one says nothing.
- `TERM` names an entry in the terminfo database. `tput colors` prints how many colors that entry has, for example 256 for `xterm-256color`. Entries that end in `-direct` stand for 24-bit color.
- `TERM=dumb`: send no commands at all.

## What the terminal answers

An app can set a 24-bit color and ask for the current text style with `ESC P $ q m ESC \`. A terminal that knows this question answers with the style it has now; if the color is in it, it took the color. Many don't answer.

Asking for the text or background color ([OSC 10](/extensions/osc-10-fg-color-query), [OSC 11](/extensions/osc-11-bg-color-query)) says which colors the user has, not how many the terminal can show.

## Inside a multiplexer

tmux turns 24-bit colors into similar ones of the 256, or of fewer, unless it knows that the terminal around it takes them (`terminal-features`, `RGB`). So the same app can look different inside it.

