---
outline: [2, 3]
prev: false
next: false
---

<script setup>
import { ref, computed } from 'vue'
import { data } from './data/probes.data'

// Load standards data at build time via VitePress data loader
// Standards metadata is already embedded in probe data via featureDescriptions tags

// Count features per standard tag
const standardOrder = [
  'ecma-48', 'vt100', 'vt220', 'vt510', 'dec-private-modes',
  'xterm-extensions', 'osc', 'sixel', 'unicode',
  'kitty-extensions', 'iterm2', 'conemu', 'vscode-extensions'
]

const standardsMeta = {
  'ecma-48': {
    label: 'ECMA-48 Standard',
    year: '1976',
    specUrl: 'https://ecma-international.org/publications-and-standards/standards/ecma-48/',
    tagline: "The grammar of escape sequences",
  },
  'vt100': {
    label: 'VT100',
    year: '1978',
    specUrl: 'https://vt100.net/docs/vt100-ug/',
    tagline: "Scroll regions and character sets",
  },
  'vt220': {
    label: 'VT220',
    year: '1983',
    specUrl: 'https://vt100.net/docs/vt220-rm/contents.html',
    tagline: "Editing commands and 8-bit controls",
  },
  'vt510': {
    label: 'VT510',
    year: '1993',
    specUrl: 'https://vt100.net/docs/vt510-rm/contents.html',
    tagline: "DEC's late reference manual",
  },
  'dec-private-modes': {
    label: 'DEC Private Modes',
    specUrl: 'https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Functions-using-CSI-_-ordered-by-the-final-character_s_',
    tagline: "Switches such as the alternate screen",
  },
  'xterm-extensions': {
    label: 'Xterm Extensions',
    specUrl: 'https://invisible-island.net/xterm/ctlseqs/ctlseqs.html',
    tagline: "256 colors, mouse, clipboard",
  },
  'osc': {
    label: 'Operating System Commands (OSC)',
    specUrl: 'https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Operating-System-Commands',
    tagline: "Window title, links, notifications",
  },
  'kitty-extensions': {
    label: 'Kitty Extensions',
    specUrl: 'https://sw.kovidgoyal.net/kitty/protocol-extensions/',
    tagline: "Keyboard, graphics, underline styles",
  },
  'sixel': {
    label: 'Sixel Graphics',
    specUrl: 'https://vt100.net/dec/ek-vt3xx-hr-002.pdf',
    tagline: "Pictures as text",
  },
  'unicode': {
    label: 'Unicode',
    specUrl: 'https://unicode.org/reports/tr11/',
    tagline: "How wide a character is",
  },
  'iterm2': {
    label: 'iTerm2 Extensions',
    specUrl: 'https://iterm2.com/documentation-escape-codes.html',
    tagline: "Images, marks, notifications",
  },
  'conemu': {
    label: 'ConEmu Extensions',
    specUrl: 'https://conemu.github.io/en/AnsiEscapeCodes.html',
    tagline: "Progress bar",
  },
  'vscode-extensions': {
    label: 'VS Code Extensions',
    specUrl: 'https://code.visualstudio.com/docs/terminal/shell-integration',
    tagline: "Shell integration",
  },
}

function countFeaturesForTag(tag) {
  let count = 0
  for (const [id, desc] of Object.entries(data.featureDescriptions)) {
    if (desc.tags?.includes(tag)) count++
  }
  return count
}


// Load analysis
const analysisKey = 'standards-index'
</script>

# Terminal Standards

<p class="page-tagline">Where a terminal's commands come from</p>

<div class="beginner-intro">
<p>There is no single standard for terminals. Some of these are formal standards (ECMA-48, Unicode), some are manuals of DEC's hardware terminals (VT100 to VT510), and some are documents of one terminal that others follow (xterm, Kitty, iTerm2). See the <a href="/glossary">glossary</a> for the short names.</p>
</div>

## Standards

<div class="standards-grid">
  <a v-for="tag in standardOrder" :key="tag" class="standard-card standard-card-link" :href="'/' + tag">
    <div class="standard-header">
      <span class="standard-name">{{ standardsMeta[tag]?.label }}</span>
      <span v-if="standardsMeta[tag]?.year" class="standard-year">{{ standardsMeta[tag]?.year }}</span>
    </div>
    <p class="standard-tagline">{{ standardsMeta[tag]?.tagline }}</p>
    <div class="standard-stats">
      <span class="standard-feature-count">{{ countFeaturesForTag(tag) }} {{ countFeaturesForTag(tag) === 1 ? 'feature' : 'features' }}</span>
    </div>
  </a>
</div>

## One example of each

**ECMA-48** says how a command is built: `ESC [`, numbers separated by semicolons, and a letter. DEC, xterm and later terminals use the same form for commands of their own. People often call all of them "ANSI escape codes", after ANSI X3.64, a standard [ANSI withdrew in 1994](https://en.wikipedia.org/wiki/ANSI_escape_code#History) in favor of the international one.

<div class="escape-examples">
<table>
  <thead><tr><th>Standard</th><th>Example Sequence</th><th>Effect</th></tr></thead>
  <tbody>
    <tr><td><a href="/ecma-48">ECMA-48</a></td><td><code>ESC[1m</code>Bold<code>ESC[0m</code></td><td><strong>Bold</strong> — SGR text styling</td></tr>
    <tr><td><a href="/vt100">VT100</a></td><td><code>ESC[5;10H</code></td><td>Cursor to row 5, col 10</td></tr>
    <tr><td><a href="/vt220">VT220</a></td><td><code>ESC[2P</code></td><td>Delete 2 characters at cursor</td></tr>
    <tr><td><a href="/xterm-extensions">Xterm</a></td><td><code>ESC[38;2;255;0;0m</code>Red<code>ESC[0m</code></td><td><span style="color:red">Red</span> — truecolor</td></tr>
    <tr><td><a href="/kitty-extensions">Kitty</a></td><td><code>ESC[&gt;1u</code></td><td>Unambiguous keyboard mode</td></tr>
    <tr><td><a href="/osc">OSC</a></td><td><code>ESC]8;;url\x07</code>Link<code>ESC]8;;\x07</code></td><td>Hyperlinks</td></tr>
  </tbody>
</table>
</div>

::: details Try some in your shell

```bash
# Lines 2 to 23 scroll, line 1 stays
printf '\e[2;23r'
# Cursor to row 5, column 10
printf '\e[5;10H'
# Delete 2 characters at the cursor
printf '\e[2P'
# Switch to the alternate screen, and back
printf '\e[?1049h'
printf '\e[?1049l'
# Undo all of it
printf '\e[!p'
```

:::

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

.beginner-intro a {
  color: inherit;
  text-decoration: none;
  font-weight: 600;
}

.beginner-intro a:hover {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}

.page-tagline {
  font-size: 1.15em;
  color: var(--vp-c-text-2);
  margin-top: -0.5em;
  margin-bottom: 1.5em;
}

.standards-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 12px;
  margin: 1.5em 0 2.5em;
}

@media (max-width: 768px) {
  .standards-grid {
    grid-template-columns: 1fr;
  }
}

.standard-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  padding: 16px;
  background: var(--vp-c-bg-soft);
}

.standard-card-link,
.standard-card-link:link,
.standard-card-link:visited {
  color: inherit;
  text-decoration: none !important;
  display: block;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
  cursor: pointer;
}

.standard-card-link:hover {
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 2px 8px rgba(0,0,0,0.08);
}

.standard-card-link:hover .standard-name {
  color: var(--vp-c-brand-1) !important;
}

.standard-card-link:hover,
.standard-card-link:hover * {
  text-decoration: none !important;
}

.standard-header {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 4px;
}

.standard-name {
  font-weight: 700;
  font-size: 1em;
  transition: color 0.2s ease;
}

.standard-year {
  font-size: 0.85em;
  color: var(--vp-c-text-3);
  font-family: var(--vp-font-family-mono);
}

.standard-tagline {
  font-size: 0.85em;
  color: var(--vp-c-text-2);
  margin: 0 0 8px;
  line-height: 1.4;
}

.standard-stats {
  display: flex;
  gap: 12px;
  font-size: 0.8em;
}

.standard-feature-count {
  color: var(--vp-c-text-3);
  font-weight: 600;
}


.standard-link {
  margin-top: 0.5em;
  font-size: 0.9em;
}

/* Hover-links: look like normal text, reveal as links on hover */
.hover-link,
.hover-link:link,
.hover-link:visited {
  color: inherit !important;
  text-decoration: none !important;
  font-weight: inherit;
}

.hover-link:hover {
  color: var(--vp-c-brand-1) !important;
  text-decoration: underline !important;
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

.escape-examples table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9em;
  margin: 1.5em 0;
}

.escape-examples th,
.escape-examples td {
  padding: 8px 12px;
  border: 1px solid var(--vp-c-divider);
  text-align: left;
}

.escape-examples th {
  background: var(--vp-c-bg-soft);
  font-weight: 600;
}

.escape-examples code {
  font-size: 0.85em;
  background: var(--vp-c-bg-soft);
  padding: 1px 4px;
  border-radius: 3px;
}

.escape-examples td:nth-child(2) {
  font-size: 1.05em;
}

.escape-examples a {
  color: inherit;
  text-decoration: none;
}

.escape-examples a:hover {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}
</style>
