# About Terminfo.dev

terminfo.dev shows which features work in which terminal. We run the same tests in each one and keep what happened, so you can open a result and see it.

## What a result means

A test ends as **Supported**, **Unsupported** or **Untestable**. If it didn't decide, there is no result, and the page says so. A result holds for the version and the system shown with it. [How to read a result](/how-it-works/how-to-read-a-result)

## What we test

- **[Terminals](/terminals)**: the real application. We read its answers, take pictures of its window, and send it keys and clicks.
- **[Libraries](/backends)**: the part that reads commands, without a window, through [Termless](https://termless.dev). What a library does isn't always what the application built on it does.
- **[Multiplexers](/multiplexers)**: tmux and others, inside a terminal.

[How we measure](/how-it-works/how-we-measure) describes the tests, and [Contribute](/contribute) how to run them yourself or report a wrong result.

## And terminfo?

The [terminfo database](https://invisible-island.net/ncurses/man/terminfo.5.html) that comes with ncurses tells a program which commands to send to a terminal, by the name in `TERM`. This site shows what a terminal did when we sent them. The two don't replace each other.

## Acknowledgments

Terminfo.dev builds on ideas and approaches from these projects:

- **[esctest2](https://github.com/ThomasDickey/esctest2)** (Thomas Dickey, George Nachman) — VT conformance test suite. Our edge-case probes are inspired by their comprehensive test cases.
- **[ucs-detect](https://github.com/jquast/ucs-detect)** (Jeff Quast) — Unicode terminal width testing. Our emoji ZWJ, regional indicator, and variation selector probes follow their cursor-position-based width measurement approach.
- **[terminal-colorsaurus](https://github.com/bash/terminal-colorsaurus)** — Terminal color detection. Our DA1 sentinel pattern (query + DA1 fallback for faster response detection) is adapted from their approach.
- **[notcurses](https://github.com/dankamongmen/notcurses)** (Nick Black) — TUI library with terminal feature detection. Their XTGETTCAP and graphics detection approaches inform our probe design.
- **[vttest](https://invisible-island.net/vttest/)** (Per Lindberg, Thomas Dickey) — A test program for VT100 and VT220 behavior.
- **[termstandard/colors](https://github.com/termstandard/colors)** — Community-maintained TrueColor terminal support list.

All probe code is original. No code was copied from these projects.

## Built By

Created by [Bjørn Stabell](https://beorn.codes), who needed to know which terminal features [Silvery](https://silvery.dev) can rely on.

---

Powered by [Termless](https://termless.dev).
