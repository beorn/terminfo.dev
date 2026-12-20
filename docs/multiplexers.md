---
outline: deep
---

# Terminal Multiplexers

<p class="page-tagline">How tmux and GNU Screen change what an application sees</p>

<div class="beginner-intro">
<p>Terminal multiplexers like <strong>tmux</strong> and <strong>GNU Screen</strong> sit between your terminal emulator and your shell. They keep sessions running when you disconnect. They can also change how a program draws its screen or reads input.</p>
</div>

## What Multiplexers Do

A multiplexer creates a **virtual terminal** inside your real terminal. When you run `tmux`, your shell isn't talking to Ghostty or iTerm2 anymore — it's talking to tmux's internal terminal emulator. Tmux then translates that output into escape sequences that your real terminal understands.

This indirection gives you powerful features:

- **Session persistence** — detach from a session, close your laptop, SSH back in, reattach. Your processes never noticed you left. Persistence ends when the multiplexer itself ends, for example at a reboot ([OSC 7577 motivation](https://www.superlogical.com/rex/docs/build/program-resume#motivation)). Tools such as `tmux-resurrect` and kitty sessions try to survive restarts by re-running the process command read from the OS, which is often not how to resume the program ([relationship to other approaches](https://www.superlogical.com/rex/docs/build/program-resume#relationship-to-other-approaches)). [Program Resume (OSC 7577)](/extensions/osc-7577-program-resume-token) lets a program declare its own signed resume command instead.
- **Window management** — multiple shells in one terminal, split panes, tabs, all managed by the multiplexer.
- **Remote pairing** — multiple users can attach to the same tmux session simultaneously.

The cost? Every escape sequence your application sends must now pass through an intermediary that may not understand it.

```
┌───────────────────────────────────────────────┐
│  Terminal Emulator (Ghostty, iTerm2, etc.)    │
│  ┌─────────────────────────────────────────┐  │
│  │  Multiplexer (tmux, screen)             │  │
│  │  ┌───────────────────────────────────┐  │  │
│  │  │  Shell / Application (vim, htop)  │  │  │
│  │  └───────────────────────────────────┘  │  │
│  └─────────────────────────────────────────┘  │
└───────────────────────────────────────────────┘
```

## How a Multiplexer Handles Output {#the-pass-through-problem}

When an application asks for bold text, tmux records the style in its own screen buffer. It can then draw that text in the right pane when the pane is visible. A query can take a shorter path. The multiplexer may answer it directly without consulting the outer terminal.

::: tip The TERM variable clue
When you're inside tmux, `$TERM` is typically set to `tmux-256color` or `screen-256color` — not your outer terminal's value. This tells applications they're talking to a multiplexer's virtual terminal, not the real thing. Applications can use this to adjust their behavior, but many don't.
:::

## What We Test

A multiplexer result describes what the probe observed inside a particular session. A pass alone cannot tell you whether the multiplexer forwarded the original bytes, translated them or answered a query itself.

For example, in the Linux runs here, Kitty's direct device attributes reply omitted the SIXEL capability. Inside tmux on Kitty the reply included it. That test checks what the session advertises. To check whether images actually appear, look for a separate rendering test.

## Features to Check {#common-casualties}

### Kitty Keyboard Protocol

The tested tmux and GNU Screen configurations failed Kitty keyboard negotiation. The [tmux `extended-keys` option](https://man.openbsd.org/tmux#extended-keys) controls how tmux reports modified keys. Enabling it alone tells you nothing about which Kitty keyboard flags a program can negotiate.

### Graphics Protocols

[tmux 3.4](https://raw.githubusercontent.com/tmux/tmux/master/CHANGES) added basic SIXEL support when built with `--enable-sixel`. Check which features the installed build includes and test the outer terminal too.

### OSC Sequences

[OSC 8](https://iterm2.com/feature-reporting/Hyperlinks_in_Terminal_Emulators.html) sets the hyperlink for following text. A new OSC 8 sequence can replace or clear the link. Check that links still cover the intended text after the multiplexer redraws a pane.

### Focus Reporting

Focus events (`CSI ? 1004 h`) tell applications when the terminal window gains or loses focus. Multiplexers complicate this because the "focus" concept becomes ambiguous — does it mean the outer terminal has focus, or the multiplexer pane? Tmux supports focus events with the `focus-events` option, but the semantics differ from direct terminal focus.

### Synchronized Output

The synchronized output mode (`CSI ? 2026 h`) prevents screen tearing during rapid updates. Multiplexers that don't understand this mode may drop the begin/end markers, causing the exact flickering the protocol was designed to prevent.

## Multiplexers

<div class="mux-grid">
  <a class="mux-card" href="/terminals/tmux">
    <div class="mux-header">
      <span class="mux-name">tmux</span>
      <span class="mux-year">2007</span>
    </div>
    <p class="mux-desc">Organize sessions into windows and panes. The focus event test passed in our run with <code>focus-events</code> enabled.</p>
  </a>
  <a class="mux-card" href="/terminals/gnu-screen">
    <div class="mux-header">
      <span class="mux-name">GNU Screen</span>
      <span class="mux-year">1987</span>
    </div>
    <p class="mux-desc">Detach and resume sessions. Both runs with an empty configuration file passed the 256-color foreground and background tests.</p>
  </a>
</div>

## Practical Advice for Developers

If you're building a terminal application, multiplexer compatibility is not optional — a significant portion of your users will be running inside tmux.

### Test Both Ways

Always test your application with and without a multiplexer. A feature that works in a bare terminal may silently fail through tmux. Your CI should include both direct and multiplexer test runs if you depend on modern terminal features.

### Detect Multiplexer Presence

```bash
# Check if running inside tmux
if [ -n "$TMUX" ]; then
  echo "Inside tmux"
fi

# Inside tmux, TERM_PROGRAM reports "tmux" — the outer terminal's value
# is not exposed (try `tmux show-environment` for what tmux captured)
echo "$TERM_PROGRAM"

# Check for any multiplexer via TERM
case "$TERM" in
  screen*|tmux*) echo "Inside a multiplexer" ;;
esac
```

### Use Tmux Passthrough Mode

With [`allow-passthrough`](https://man.openbsd.org/tmux#allow-passthrough) enabled, applications can wrap an escape sequence for the outer terminal in a tmux passthrough sequence.

::: warning
The outer terminal can change state without tmux tracking the change. For example, if you send an OSC 8 hyperlink this way, tmux can redraw text while the outer terminal still has the link open.
:::

### Degrade Gracefully

Test the feature from inside the session. If a program cannot negotiate the keyboard flags it needs, keep ordinary key bindings available.

### Version Awareness

Start by checking the multiplexer version. Build options and session settings can also affect the result.

```bash
# Get tmux version
tmux -V
# => tmux 3.5a

# Get screen version
screen --version
# => Screen version 5.0.1 (GNU) ...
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
