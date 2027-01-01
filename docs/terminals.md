---
outline: deep
---

# Terminals

<p class="page-tagline">Applications, libraries and multiplexers we test, and some that made history</p>

## App Terminals

Each page shows results from runs of the app itself. Some of these apps have a library that we test separately; see [Parser Backends](/backends).

<div class="term-grid">

<a class="term-card" href="/terminals/ghostty">
  <div class="term-header">
    <span class="term-name">Ghostty</span>
    <span class="term-tag">Zig</span>
  </div>
  <p class="term-desc">GPU-accelerated terminal by Mitchell Hashimoto.</p>
</a>

<a class="term-card" href="/terminals/kitty">
  <div class="term-header">
    <span class="term-name">Kitty</span>
    <span class="term-tag">C / Python</span>
  </div>
  <p class="term-desc">GPU-accelerated terminal by Kovid Goyal.</p>
</a>

<a class="term-card" href="/terminals/iterm2">
  <div class="term-header">
    <span class="term-name">iTerm2</span>
    <span class="term-tag">macOS</span>
  </div>
  <p class="term-desc">macOS terminal with split panes and profiles.</p>
</a>

<a class="term-card" href="/terminals/terminal-app">
  <div class="term-header">
    <span class="term-name">Terminal.app</span>
    <span class="term-tag">macOS</span>
  </div>
  <p class="term-desc">Apple's built-in macOS terminal. Ships with every Mac.</p>
</a>

<a class="term-card" href="/terminals/warp">
  <div class="term-header">
    <span class="term-name">Warp</span>
    <span class="term-tag">Rust</span>
  </div>
  <p class="term-desc">Terminal that groups each command with its output, with AI built in.</p>
</a>

<a class="term-card" href="/terminals/app-alacritty">
  <div class="term-header">
    <span class="term-name">Alacritty</span>
    <span class="term-tag">Rust</span>
  </div>
  <p class="term-desc">Minimal GPU-accelerated terminal written in Rust.</p>
</a>

<a class="term-card" href="/terminals/app-wezterm">
  <div class="term-header">
    <span class="term-name">WezTerm</span>
    <span class="term-tag">Rust</span>
  </div>
  <p class="term-desc">Terminal emulator with built-in multiplexer, Lua configuration, and SSH domain support.</p>
</a>

<a class="term-card" href="/terminals/vs-code">
  <div class="term-header">
    <span class="term-name">VS Code</span>
    <span class="term-tag">xterm.js</span>
  </div>
  <p class="term-desc">Microsoft's code editor with integrated terminal. Uses xterm.js for terminal emulation.</p>
</a>

<a class="term-card" href="/terminals/cursor">
  <div class="term-header">
    <span class="term-name">Grok Build (formerly Cursor)</span>
    <span class="term-tag">xterm.js</span>
  </div>
  <p class="term-desc">AI coding app. Its editor is based on VS Code and has a terminal that uses xterm.js.</p>
</a>

</div>

## Parser Backends

The part of a terminal that reads commands, tested without a window. See [Parser Backends](/backends).

<div class="term-grid">

<a class="term-card" href="/terminals/xterm-js">
  <div class="term-header">
    <span class="term-name">xterm.js</span>
    <span class="term-tag">TypeScript</span>
  </div>
  <p class="term-desc">The terminal library inside VS Code, Grok Build (formerly Cursor) and many web terminals.</p>
</a>

<a class="term-card" href="/terminals/vterm-js">
  <div class="term-header">
    <span class="term-name">vterm.js</span>
    <span class="term-tag">TypeScript</span>
  </div>
  <p class="term-desc">Headless terminal emulator library written in TypeScript.</p>
</a>

<a class="term-card" href="/terminals/vt100-js">
  <div class="term-header">
    <span class="term-name">vt100.js</span>
    <span class="term-tag">TypeScript</span>
  </div>
  <p class="term-desc">A small emulator for VT100-style output.</p>
</a>

</div>

## Multiplexers

They run several shells in one terminal. See [Multiplexers](/multiplexers).

<div class="term-grid">

<a class="term-card" href="/terminals/tmux">
  <div class="term-header">
    <span class="term-name">tmux</span>
    <span class="term-tag">2007</span>
  </div>
  <p class="term-desc">Sessions with windows and panes.</p>
</a>

<a class="term-card" href="/terminals/gnu-screen">
  <div class="term-header">
    <span class="term-name">GNU Screen</span>
    <span class="term-tag">1987</span>
  </div>
  <p class="term-desc">Sessions you can leave and come back to.</p>
</a>

</div>

## Historical

Hardware terminals, and xterm's early years. We have no test results for them.

<div class="term-grid">

<a class="term-card" href="/terminals/vt52-historical">
  <div class="term-header">
    <span class="term-name">DEC VT52</span>
    <span class="term-tag">1975</span>
  </div>
  <p class="term-desc">DEC's terminal with its own commands, older than ECMA-48.</p>
</a>

<a class="term-card" href="/terminals/vt100-historical">
  <div class="term-header">
    <span class="term-name">DEC VT100</span>
    <span class="term-tag">1978</span>
  </div>
  <p class="term-desc">One of the first terminals with ANSI escape sequences.</p>
</a>

<a class="term-card" href="/terminals/vt220-historical">
  <div class="term-header">
    <span class="term-name">DEC VT220</span>
    <span class="term-tag">1983</span>
  </div>
  <p class="term-desc">Supported editing commands and 8-bit controls.</p>
</a>

<a class="term-card" href="/terminals/xterm-historical">
  <div class="term-header">
    <span class="term-name">xterm</span>
    <span class="term-tag">1984</span>
  </div>
  <p class="term-desc">The X Window System's terminal emulator. Maintained by Thomas Dickey since 1996.</p>
</a>

<a class="term-card" href="/terminals/vt510-historical">
  <div class="term-header">
    <span class="term-name">DEC VT510</span>
    <span class="term-tag">1993</span>
  </div>
  <p class="term-desc">Single-session video terminal.</p>
</a>

</div>

---

<p class="back-link">
  <a href="/">&#8592; Back to matrix</a>
</p>

<style>
.page-tagline {
  font-size: 1.15em;
  color: var(--vp-c-text-2);
  margin-top: -0.5em;
  margin-bottom: 1.5em;
}

.beginner-intro {
  background: var(--vp-c-bg-soft);
  border-radius: 8px;
  padding: 1em 1.25em;
  margin-bottom: 1.5em;
  font-size: 0.95em;
  line-height: 1.6;
}

.beginner-intro a {
  color: inherit;
  text-decoration: none;
  font-weight: 600;
}

.beginner-intro a:hover {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}

.term-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin: 1.5em 0 2em;
}

@media (max-width: 960px) {
  .term-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}

@media (max-width: 640px) {
  .term-grid {
    grid-template-columns: 1fr;
  }
}

.term-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  padding: 16px;
  background: var(--vp-c-bg-soft);
  color: inherit;
  text-decoration: none !important;
  display: block;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
  cursor: pointer;
}

.term-card:hover {
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 2px 8px rgba(0,0,0,0.08);
}

.term-card:hover .term-name {
  color: var(--vp-c-brand-1) !important;
}

.term-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.term-name {
  font-weight: 700;
  font-size: 1em;
  transition: color 0.2s ease;
}

.term-tag {
  margin-left: auto;
  font-size: 0.8em;
  color: var(--vp-c-text-3);
  font-weight: 600;
  flex-shrink: 0;
}

.term-desc {
  font-size: 0.85em;
  color: var(--vp-c-text-2);
  margin: 0;
  line-height: 1.5;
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
