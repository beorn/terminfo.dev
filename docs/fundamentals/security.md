---
outline: deep
prev: false
next: false
---

# Terminal Security

<p class="page-tagline">What text on the screen can do</p>

A terminal can't tell a program's commands from commands inside a file or a message that the program prints. So text from somebody else can move the cursor, change the title, or ask the terminal a question.

## If you write a program

- Before you print text from outside (file names, log lines, messages, web pages), remove the control characters from it or show them as visible signs. That means `0x00` to `0x1F`, `0x7F`, and `U+0080` to `U+009F`. Keep line feeds and tabs if you need them.
- Switch [bracketed paste](/modes/decset-2004-bracketed-paste) on if you read typed input. The terminal then puts markers around pasted text. Insert what stands between them as text, line breaks included, and run nothing until the user presses Enter.
- A link's text and its target are separate in [OSC 8](/extensions/osc-8-hyperlinks). Show the target if you didn't choose it yourself.

## What the terminal decides

- **Clipboard.** With [OSC 52](/extensions/osc-52-clipboard) a program can put text on the clipboard, also from another machine over SSH. Reading the clipboard is more sensitive, so a terminal can refuse it or ask first. The [feature page](/extensions/osc52-clipboard-read) shows what each one did.
- **Answers.** A reply from the terminal arrives as if it had been typed. That's why a terminal may keep its window title to itself: a stranger's text could have set it.

## If you use a terminal

- `cat -v file` shows control characters, except line feeds and tabs, instead of carrying them out.
- Text copied from a web page can contain more than you see. Paste it into an editor first if you don't trust the page.

---

<p class="back-link">
  <a href="/fundamentals">&#8592; Back to fundamentals</a>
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
