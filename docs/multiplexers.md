---
outline: deep
---

# Terminal Multiplexers

<p class="page-tagline">How tmux and GNU Screen change what an application sees</p>

A multiplexer runs several shells in one terminal and keeps them running when you disconnect. For a program inside it, the multiplexer is the terminal.

## What happens to a command {#the-pass-through-problem}

The multiplexer reads what the program sends and draws the result into the terminal around it. So a feature works in a pane only if the multiplexer knows it or passes it on, and often only if the terminal around it knows it too. Questions such as "which terminal are you?" it mostly answers itself.

Our result says what a program saw in a pane. It doesn't say whether the multiplexer did it alone.

## What to check {#common-casualties}

- **Images.** The terminal around the multiplexer draws them. They show only if that terminal knows the format the multiplexer sends it.
- **Keys.** tmux reports more key combinations only with [`extended-keys`](https://man.openbsd.org/tmux#extended-keys): with `on` when the program asks for them, with `always` in any case.
- **Focus.** tmux reports it with `focus-events` on, to a program that asks with `CSI ? 1004 h`.
- **`TERM`.** Inside tmux it is usually `tmux-256color` or `screen-256color`.
- **Passing a command on.** With [`allow-passthrough`](https://man.openbsd.org/tmux#allow-passthrough) on, a program in a visible pane can send one through tmux to the terminal around it: `ESC P tmux; … ESC \`, with each ESC inside doubled. tmux doesn't know what it changed there.

## Multiplexers

<div class="mux-grid">
  <a class="mux-card" href="/terminals/tmux">
    <div class="mux-header">
      <span class="mux-name">tmux</span>
      <span class="mux-year">2007</span>
    </div>
    <p class="mux-desc">Sessions with windows and panes.</p>
  </a>
  <a class="mux-card" href="/terminals/gnu-screen">
    <div class="mux-header">
      <span class="mux-name">GNU Screen</span>
      <span class="mux-year">1987</span>
    </div>
    <p class="mux-desc">Sessions you can leave and come back to.</p>
  </a>
</div>

## Is my program inside one?

```bash
[ -n "$TMUX" ] && echo "tmux"
[ -n "$STY" ] && echo "GNU Screen"
[ -n "$ZELLIJ" ] && echo "Zellij"
```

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

.mux-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 12px;
  margin: 1.5em 0 2em;
}

@media (max-width: 768px) {
  .mux-grid {
    grid-template-columns: 1fr;
  }
}

.mux-card {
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

.mux-card:hover {
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 2px 8px rgba(0,0,0,0.08);
}

.mux-card:hover .mux-name {
  color: var(--vp-c-brand-1) !important;
}

.mux-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.mux-name {
  font-weight: 700;
  font-size: 1.05em;
  transition: color 0.2s ease;
}

.mux-year {
  margin-left: auto;
  font-size: 0.8em;
  color: var(--vp-c-text-3);
  font-weight: 600;
}

.mux-desc {
  font-size: 0.85em;
  color: var(--vp-c-text-2);
  margin: 0;
  line-height: 1.5;
}

.mux-desc code {
  font-size: 0.85em;
  background: var(--vp-c-bg-alt);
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
