---
outline: [2, 3]
prev: false
next: false
---

# How Terminals Work

<p class="page-tagline">What happens between a key press and the screen</p>

Between a key press and a letter on the screen several programs work together. These pages describe them one by one.

<div class="fundamentals-grid">
  <a class="fundamentals-card fundamentals-card-link" href="/fundamentals/control-characters">
    <div class="fundamentals-header">
      <span class="fundamentals-icon">⌃</span>
      <span class="fundamentals-name">Control Characters</span>
    </div>
    <p class="fundamentals-tagline">The 33 bytes that do something instead of showing a letter</p>
  </a>

  <a class="fundamentals-card fundamentals-card-link" href="/fundamentals/tty-architecture">
    <div class="fundamentals-header">
      <span class="fundamentals-icon">⇅</span>
      <span class="fundamentals-name">TTY Architecture</span>
    </div>
    <p class="fundamentals-tagline">The parts between your keyboard and a program</p>
  </a>

  <a class="fundamentals-card fundamentals-card-link" href="/fundamentals/stty">
    <div class="fundamentals-header">
      <span class="fundamentals-icon">⚙</span>
      <span class="fundamentals-name">stty & Line Discipline</span>
    </div>
    <p class="fundamentals-tagline">What the kernel does with your keys: lines, echo, signals, raw mode</p>
  </a>

  <a class="fundamentals-card fundamentals-card-link" href="/fundamentals/term-detection">
    <div class="fundamentals-header">
      <span class="fundamentals-icon">🔍</span>
      <span class="fundamentals-name">Terminal Detection</span>
    </div>
    <p class="fundamentals-tagline">How a program finds out what a terminal can do</p>
  </a>

  <a class="fundamentals-card fundamentals-card-link" href="/fundamentals/color-fundamentals">
    <div class="fundamentals-header">
      <span class="fundamentals-icon">🎨</span>
      <span class="fundamentals-name">Color Fundamentals</span>
    </div>
    <p class="fundamentals-tagline">16 colors, 256 colors and truecolor</p>
  </a>

  <a class="fundamentals-card fundamentals-card-link" href="/fundamentals/color-schemes">
    <div class="fundamentals-header">
      <span class="fundamentals-icon">🌗</span>
      <span class="fundamentals-name">Color Schemes</span>
    </div>
    <p class="fundamentals-tagline">The colors a user can set, and how an app reads them</p>
  </a>

  <a class="fundamentals-card fundamentals-card-link" href="/fundamentals/color-detection">
    <div class="fundamentals-header">
      <span class="fundamentals-icon">🔦</span>
      <span class="fundamentals-name">Color Detection</span>
    </div>
    <p class="fundamentals-tagline">How an app finds out which colors it can use</p>
  </a>

  <a class="fundamentals-card fundamentals-card-link" href="/fundamentals/security">
    <div class="fundamentals-header">
      <span class="fundamentals-icon">🔒</span>
      <span class="fundamentals-name">Terminal Security</span>
    </div>
    <p class="fundamentals-tagline">What text on the screen can do</p>
  </a>
</div>

## From a key to the screen

1. The terminal turns the key into one or more bytes and writes them to its end of the pseudo-terminal.
2. The kernel may act on them: show them, collect a line until Enter, or send a signal for Ctrl+C. In raw mode it passes them on as they are.
3. The shell or the program reads them and writes its answer, text and commands together.
4. The terminal carries out the commands and draws the text.

---

<p class="back-link">
  <a href="/">&#8592; Back to matrix</a>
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

.fundamentals-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 12px;
  margin: 1.5em 0 2.5em;
}

@media (max-width: 768px) {
  .fundamentals-grid {
    grid-template-columns: 1fr;
  }
}

.fundamentals-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  padding: 16px;
  background: var(--vp-c-bg-soft);
}

.fundamentals-card-link,
.fundamentals-card-link:link,
.fundamentals-card-link:visited {
  color: inherit;
  text-decoration: none !important;
  display: block;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
  cursor: pointer;
}

.fundamentals-card-link:hover {
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 2px 8px rgba(0,0,0,0.08);
}

.fundamentals-card-link:hover .fundamentals-name {
  color: var(--vp-c-brand-1) !important;
}

.fundamentals-card-link:hover,
.fundamentals-card-link:hover * {
  text-decoration: none !important;
}

.fundamentals-header {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 4px;
}

.fundamentals-icon {
  font-size: 1.2em;
}

.fundamentals-name {
  font-weight: 700;
  font-size: 1em;
  transition: color 0.2s ease;
}

.fundamentals-tagline {
  font-size: 0.85em;
  color: var(--vp-c-text-2);
  margin: 0 0 8px;
  line-height: 1.4;
  font-style: italic;
}

.fundamentals-desc {
  font-size: 0.88em;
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
