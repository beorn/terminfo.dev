---
outline: [2, 3]
prev: false
next: false
---

# TTY Architecture

<p class="page-tagline">The parts between your keyboard and a program</p>

```
terminal  ⇄  pseudo-terminal in the kernel  ⇄  shell or program
```

- **Terminal.** The window. It draws text, carries out commands such as "make this red", and turns keys into bytes.
- **Pseudo-terminal (PTY).** A pair of ends in the kernel. The terminal holds one end, the program the other. Between them the kernel handles line editing, echo and Ctrl+C; see [Terminal Modes & stty](/fundamentals/stty).
- **Shell.** An ordinary program. It reads a line and starts other programs, which use the same pseudo-terminal.

Input and output are streams of bytes. The commands stand among the text, so a program that writes to a file writes them there too, unless it checks first (`isatty`).

## Size

The terminal tells the kernel its rows and columns. When they change, the kernel sends the signal SIGWINCH to the programs in the foreground, and they can ask for the new size.

## SSH

For a session at the prompt, the SSH server opens a pseudo-terminal on the other machine and sends the bytes through the connection. So the commands of a program there reach the terminal in front of you.

## Multiplexers

tmux, GNU Screen, Zellij and herdr are terminals and programs at once. Each pane has a pseudo-terminal of its own. The multiplexer reads the commands that arrive there and draws the result into the terminal around it. A feature works inside a pane only if the multiplexer knows it or passes it on.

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

.architecture-diagram {
  background: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  padding: 1em 1.5em;
  margin: 1.5em 0;
  overflow-x: auto;
}

.architecture-diagram pre {
  margin: 0;
  font-size: 0.85em;
  line-height: 1.5;
  color: var(--vp-c-text-1);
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
