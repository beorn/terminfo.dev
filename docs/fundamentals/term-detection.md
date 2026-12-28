---
outline: [2, 3]
prev: false
next: false
---

# Terminal Detection

<p class="page-tagline">How a program finds out what a terminal can do</p>

There are two ways: read what the environment says, or ask the terminal. Neither covers everything.

## `TERM` and terminfo

`TERM` names an entry in the terminfo database, for example `xterm-256color`. `infocmp` prints the entry. Programs that use ncurses take their commands from it.

The name is a claim, not a test. Many terminals call themselves `xterm-256color` because that entry is widely installed. The database also has no fields for many newer commands. SSH passes `TERM` on when it opens a terminal there, so the other machine needs the same entry.

Other variables, such as `TERM_PROGRAM` and `COLORTERM`, are set by some terminals. SSH doesn't pass them on by default, and inside a multiplexer they can be left over from the terminal around it.

## Asking the terminal

| Question | Send | Answer |
| --- | --- | --- |
| What are you? (DA1) | `CSI c` | `CSI ? … c`, for example `CSI ? 1 ; 2 c` |
| Name and version (XTVERSION) | `CSI > q` | `ESC P > \| text ESC \`, for example with `XTerm(414)` |
| Is mode N on? (DECRQM) | `CSI ? N $ p` | `CSI ? N ; 1 $ y` on, `2` off, `3` always on, `4` always off, `0` unknown |
| Kitty keyboard protocol? | `CSI ? u` | `CSI ? flags u` |

A terminal that doesn't know a question usually stays silent. So send the question, then DA1, because a terminal hardly ever leaves that one open. If only the DA1 answer comes, the first question most likely got none. Wait a moment longer all the same: on Windows the DA1 answer can come first.

An answer says what the terminal claims. Whether the feature works is another matter, and that is what the tests on this site look at. [How we measure](/how-it-works/how-we-measure)

## Inside a multiplexer

tmux, GNU Screen and others answer these questions themselves. The answer is about the multiplexer, not about the terminal around it.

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
