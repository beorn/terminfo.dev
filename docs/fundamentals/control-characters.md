---
outline: [2, 3]
prev: false
next: false
---

# Control Characters

<p class="page-tagline">Single bytes that do something instead of showing a letter</p>

ASCII has 33 of them: 0 to 31, and 127. In the usual key encoding Ctrl with a letter sends the letter's place in the alphabet: Ctrl+A is 1, Ctrl+Z is 26.

## Sent to the terminal

| Byte | Name | What the terminal does |
| --- | --- | --- |
| `0x07` | BEL | Rings the bell. Also ends an OSC command. |
| `0x08` | BS | Moves the cursor one column to the left. It erases nothing. |
| `0x09` | HT | Moves the cursor to the next tab stop, by default every eight columns. |
| `0x0A` | LF | Moves the cursor down one line, and scrolls at the bottom. |
| `0x0B`, `0x0C` | VT, FF | The same as LF. |
| `0x0D` | CR | Moves the cursor to the first column. |
| `0x0E`, `0x0F` | SO, SI | Switch to the second character set (G1) and back (G0). |
| `0x18`, `0x1A` | CAN, SUB | Break off a command that has begun. |
| `0x1B` | ESC | Starts a command. |

A program that ends a line with LF alone still starts the next one at the left, because the kernel normally sends CR and LF for it. In raw mode it doesn't, so the program sends both. See [Terminal Modes & stty](/fundamentals/stty).

## Typed by the user

In the normal mode the kernel acts on these before the program sees them.

| Key | Byte | What happens |
| --- | --- | --- |
| Ctrl+C | `0x03` | Interrupts the running program (SIGINT). |
| Ctrl+D | `0x04` | On an empty line: end of input. |
| Ctrl+Z | `0x1A` | Stops the program (SIGTSTP); `fg` continues it. |
| Ctrl+\\ | `0x1C` | Ends the program (SIGQUIT). |
| Ctrl+S, Ctrl+Q | `0x13`, `0x11` | Hold the output, and let it go on. |

## Keys that share a byte

Tab is Ctrl+I, Enter is Ctrl+M, and Escape is Ctrl+[. A program can't tell them apart unless the terminal has a newer keyboard protocol, such as [Kitty's](/extensions/kitty-keyboard-protocol).

The Backspace key usually sends `0x7F` (DEL), and sometimes `0x08`.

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

.control-table-wrapper {
  overflow-x: auto;
  margin: 1.5em 0;
}

.control-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.88em;
}

.control-table th,
.control-table td {
  padding: 6px 10px;
  border: 1px solid var(--vp-c-divider);
  text-align: left;
}

.control-table th {
  background: var(--vp-c-bg-soft);
  font-weight: 600;
  position: sticky;
  top: 0;
}

.control-table code {
  font-size: 0.9em;
  background: var(--vp-c-bg-soft);
  padding: 1px 4px;
  border-radius: 3px;
}

.control-table .highlight-row {
  background: var(--vp-c-brand-soft);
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
