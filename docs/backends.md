---
outline: deep
---

# Parser Backends

<p class="page-tagline">Standalone terminal libraries and app parser engines, tested without a GUI</p>

The part of a terminal that reads commands and keeps the screen, tested without a window through [Termless](https://termless.dev). Some are libraries that other programs build in, such as xterm.js in VS Code. Others are the inside of a terminal application, such as Kitty's.

A **Supported** here means that the library understood the command: the cell is bold, the cursor moved, the answer came back. Whether an application shows it depends on the application. So a library and its application can have different results, and each has a page of its own.

## Standalone Libraries

Other programs build these in.

<div class="backend-grid">

<a class="backend-card" href="/terminals/xterm-js">
  <div class="backend-header">
    <span class="backend-name">xterm.js</span>
    <span class="backend-lang">TypeScript</span>
  </div>
  <p class="backend-desc">The terminal library inside VS Code, Cursor, Hyper and many web terminals.</p>
</a>

<a class="backend-card" href="/terminals/vterm-js">
  <div class="backend-header">
    <span class="backend-name">vterm.js</span>
    <span class="backend-lang">TypeScript</span>
  </div>
  <p class="backend-desc">Headless terminal emulator library written in TypeScript.</p>
</a>

<a class="backend-card" href="/terminals/vt100-js">
  <div class="backend-header">
    <span class="backend-name">vt100.js</span>
    <span class="backend-lang">TypeScript</span>
  </div>
  <p class="backend-desc">A small emulator for VT100-style output.</p>
</a>

<a class="backend-card" href="/terminals/vt220-js">
  <div class="backend-header">
    <span class="backend-name">vt220.js</span>
    <span class="backend-lang">TypeScript</span>
  </div>
  <p class="backend-desc">A small emulator for VT220-style output.</p>
</a>

<a class="backend-card" href="/terminals/libvterm">
  <div class="backend-header">
    <span class="backend-name">libvterm (Neovim fork)</span>
    <span class="backend-lang">C</span>
  </div>
  <p class="backend-desc">Neovim's own copy of the C library libvterm, now archived.</p>
</a>

<a class="backend-card" href="/terminals/vt100-rust">
  <div class="backend-header">
    <span class="backend-name">vt100 (Rust)</span>
    <span class="backend-lang">Rust</span>
  </div>
  <p class="backend-desc">A Rust library that reads terminal output and keeps the screen.</p>
</a>

</div>

## App Parser Backends

The part of a terminal application that reads commands, tested without its window, fonts and drawing. Each page names the package and version we tested, which isn't always the one inside the app.

<div class="backend-grid">

<a class="backend-card" href="/terminals/alacritty">
  <div class="backend-header">
    <span class="backend-name">Alacritty</span>
    <span class="backend-lang">Rust</span>
  </div>
  <p class="backend-desc">The terminal library inside Alacritty.</p>
</a>

<a class="backend-card" href="/terminals/wezterm">
  <div class="backend-header">
    <span class="backend-name">WezTerm</span>
    <span class="backend-lang">Rust</span>
  </div>
  <p class="backend-desc">WezTerm's terminal library, tested from a published copy.</p>
</a>

<a class="backend-card" href="/terminals/headless-ghostty-native">
  <div class="backend-header">
    <span class="backend-name">Ghostty</span>
    <span class="backend-lang">Zig</span>
  </div>
  <p class="backend-desc">Ghostty's terminal library, libghostty-vt.</p>
</a>

<a class="backend-card" href="/terminals/headless-kitty">
  <div class="backend-header">
    <span class="backend-name">Kitty</span>
    <span class="backend-lang">C, Python</span>
  </div>
  <p class="backend-desc">The part of Kitty that reads commands, run without a window.</p>
</a>

</div>

## How a test runs

1. Start the library with an empty screen.
2. Send the command.
3. Read the screen, the cursor, the mode or the answer.
4. Compare it with what the command should do.

[How we measure](/how-it-works/how-we-measure) has the details.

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

.backend-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 12px;
  margin: 1.5em 0 2em;
}

@media (max-width: 768px) {
  .backend-grid {
    grid-template-columns: 1fr;
  }
}

.backend-card {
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

.backend-card:hover {
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 2px 8px rgba(0,0,0,0.08);
}

.backend-card:hover .backend-name {
  color: var(--vp-c-brand-1) !important;
}

.backend-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.backend-name {
  font-weight: 700;
  font-size: 1em;
  transition: color 0.2s ease;
}

.backend-lang {
  margin-left: auto;
  font-size: 0.8em;
  color: var(--vp-c-text-3);
  font-weight: 600;
  flex-shrink: 0;
}

.backend-desc {
  font-size: 0.85em;
  color: var(--vp-c-text-2);
  margin: 0;
  line-height: 1.5;
}

.backend-desc .dual-link {
  color: var(--vp-c-brand-1);
  font-weight: 600;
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
