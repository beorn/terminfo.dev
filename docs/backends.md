---
outline: deep
---

# Parser Backends

<p class="page-tagline">Standalone terminal libraries and app parser engines, tested without a GUI</p>

<div class="beginner-intro">
<p>Parser backends are terminal emulator cores tested in isolation — no window, no renderer, just the escape sequence parser and state machine. They come in two forms: <strong>standalone libraries</strong> are embeddable terminal emulators (xterm.js powers VS Code), while <strong>app parser backends</strong> are the VT parsers extracted from full terminal applications like Ghostty and Kitty, tested in headless mode. Both are probed through <a href="https://termless.dev">Termless</a>, our headless terminal testing framework.</p>
</div>

## Parser Testing vs Real Terminal Testing

Parser backend probes test whether the **library correctly parses and processes escape sequences**. When a probe sends `ESC[1m` (bold) and the parser's internal state reflects "bold is active," that's a pass. This differs from app terminal testing, which also verifies visual rendering, font support, and OS integration.

A parser pass means **"the parser understands this sequence"** — not "it renders correctly on screen." An app probe can measure more of the full stack when its recorded behavior or reviewed pixels establish that effect; a query alone does not prove rendering.

This distinction matters in practice. A library might correctly parse Kitty keyboard protocol sequences but the app embedding it might not wire up the key events. Or a library might handle Sixel parsing but the host application has no image rendering pipeline.

| Dimension       | Parser Backend Test                  | App Terminal Test                                |
| --------------- | ------------------------------------ | ------------------------------------------------ |
| What runs       | Library parser + state machine       | Full terminal application                        |
| What's verified | Internal state changes               | The recorded query, behavior, or pixels          |
| A "pass" means  | Measured parser behavior             | The specific observed app effect works           |
| Example         | Bold is recorded in a cell attribute | A captured fixture shows a visibly heavier glyph |

## Why This Matters

An embedded terminal's features depend on the library version, its configuration and the host application's integration. For example, [xterm.js added Kitty keyboard support upstream](https://github.com/xtermjs/xterm.js/pull/5600); its [optional `vtExtensions.kittyKeyboard` setting](https://github.com/xtermjs/xterm.js/blob/master/typings/xterm.d.ts) defaults to off. An embedding application must use a supporting version and enable the feature. This does not establish support in any particular VS Code or Cursor release.

Backend testing reveals these constraints:

- **Framework authors** can check whether their terminal library supports the features they need before committing to it.
- **Library authors** can verify their parser against the full feature matrix and identify gaps.
- **App developers** embedding a terminal (Electron apps, web IDEs, VS Code extensions) can see exactly which escape sequences their chosen library handles.

## Standalone Libraries

Embeddable terminal emulator libraries -- these **are** the terminal. They don't have a GUI; applications embed them to provide terminal functionality. xterm.js, for example, is the terminal inside VS Code.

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

## How Testing Works

Parser probes run through [Termless](https://termless.dev), a headless terminal testing framework (think Playwright, but for terminals). Each probe:

1. **Creates a headless terminal instance** from the backend library
2. **Writes escape sequences** to the terminal's input stream
3. **Reads back terminal state** — cursor position, cell attributes, mode flags, response strings
4. **Asserts correctness** — did the parser interpret the sequence as specified?

These tests inspect backend state without an app window. Execution time and process isolation depend on the backend.

```
Probe: "SGR bold"
  → Write: \x1b[1mHello\x1b[0m
  → Read cell(0,0): text="H", bold=true
  → Read cell(0,5): text=" ", bold=false
  → Result: pass
```

## App Terminal Overlap

A terminal can have separate results for its parser and its desktop app. Check the badge on the result page to see which one the probe tested.

The two test types answer different questions:

- **Headless results** report what the backend exposes: cell attributes, state or protocol replies. They do not establish the app's pixels or user interaction.
- **App results** report what the specific probe observed in a running terminal. Query replies establish response behavior; controlled screenshots can establish the visible property they show. Input and permission behavior need their own tests.

When results differ, compare the terminal version, configuration, probe method and evidence before attributing a cause. A difference can come from the adapter or probe as well as the terminal. The [result definitions](/contribute#reading-results) separate Unsupported from Untestable, and explain why a result we haven't decided is left blank.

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
