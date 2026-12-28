---
outline: [2, 3]
prev: false
next: false
---

# Terminal Modes & stty

<p class="page-tagline">What the kernel does between the terminal and the program</p>

Between a terminal and a program sits a part of the kernel, the line discipline. It collects a line, shows what you type, and turns Ctrl+C into a signal. `stty` shows and changes its settings. It changes nothing in the terminal itself.

## Line by line, or key by key

In the normal mode (canonical, or "cooked") a program gets a whole line when you press Enter. Until then the kernel handles Backspace, Ctrl+U (delete the line) and, on most systems, Ctrl+W (delete a word).

A full-screen program such as vim switches to raw mode. It then gets the bytes without waiting for Enter, Ctrl+C included, works out the keys and draws everything itself. When it ends it puts the old settings back.

A password prompt switches the display of typed characters off (`stty -echo`).

## Signals

| Key | Setting | What the kernel does |
| --- | --- | --- |
| Ctrl+C | `intr` | Sends SIGINT to the programs in the foreground |
| Ctrl+\\ | `quit` | Sends SIGQUIT |
| Ctrl+Z | `susp` | Sends SIGTSTP; `fg` continues the program |
| Ctrl+D | `eof` | Not a signal: on an empty line it ends the input |

## Commands

| Command | What it does |
| --- | --- |
| `stty -a` | Shows all settings |
| `stty size` | Shows rows and columns |
| `stty -echo`, `stty echo` | Switches the display of typed characters off and on |
| `stty raw -echo` | Raw mode |
| `stty sane` | Puts the settings back to usable values |

## When a program crashed

If you no longer see what you type, enter `stty sane` and press Ctrl+J, because Enter may not work. If the screen still looks wrong, `reset` also resets the terminal: character sets, colors, modes.

---

<p class="back-link">
  <a href="/fundamentals">&#8592; Back to Fundamentals</a>
</p>

<style>
.beginner-intro {
  background: var(--vp-c-bg-soft);
  border-radius: 8px;
  padding: 1em 1.25em;
  margin-bottom: 1.5em;
  font-size: 0.95em;
  line-height: 1.6;
}

.page-tagline {
  font-size: 1.15em;
  color: var(--vp-c-text-2);
  margin-top: -0.5em;
  margin-bottom: 1.5em;
}

.signal-table-wrapper,
.command-table-wrapper {
  overflow-x: auto;
  margin: 1.5em 0;
}

.signal-table,
.command-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.88em;
}

.signal-table th,
.signal-table td,
.command-table th,
.command-table td {
  padding: 6px 10px;
  border: 1px solid var(--vp-c-divider);
  text-align: left;
}

.signal-table th,
.command-table th {
  background: var(--vp-c-bg-soft);
  font-weight: 600;
}

.signal-table code,
.command-table code {
  font-size: 0.9em;
  background: var(--vp-c-bg-soft);
  padding: 1px 4px;
  border-radius: 3px;
}

.back-link {
  margin-top: 2em;
  font-size: 0.9em;
}

.back-link a {
  color: var(--vp-c-brand-1);
  text-decoration: none;
}

.back-link a:hover {
  text-decoration: underline;
}
</style>
