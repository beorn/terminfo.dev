---
title: Contribute a run
description: Run the probes on a setup we have not measured, and send us the raw result for review
prev:
  text: How to read a result
  link: /how-it-works/how-to-read-a-result
next: false
---

[How it works](/how-it-works/) › Contribute a run

# Contribute a run

We run the probes ourselves on everything our lab can hold ([How we measure](/how-it-works/how-we-measure)). If your terminal, OS or setup has no published result on the [home page](/), or you use tmux, GNU Screen, a remote session or a non-default configuration, you can run the probes and send us the result.

## Run the probes

You need Node.js. Check `npx terminfo.dev --help` first. The example requires a version with `test --output` and `submit --draft`.

```bash
npx terminfo.dev --version                              # record the CLI version
npx terminfo.dev detect                                 # check which terminal it sees
npx terminfo.dev test --output /tmp/terminfo-run.json   # one raw run, saved to a new file
npx terminfo.dev submit /tmp/terminfo-run.json --draft /tmp/terminfo-draft.md
```

`test` sends the probes to your terminal and records the replies. In an ordinary terminal it skips probes that would change terminal state. Skipped tests appear blank. The raw file keeps the original fields. Leave your terminal's permissions as they are; clipboard access stays off.

`submit --draft` writes two files and posts nothing: the draft issue at the path you gave, and next to it an exact copy of the raw run named `<sha256>.json`.

## Send it

Read both files. Then open an issue yourself at [github.com/beorn/terminfo.dev/issues](https://github.com/beorn/terminfo.dev/issues): paste the draft as the issue text, attach the `<sha256>.json` file (not the `--output` file), and keep the consent line the draft contains:

> I dedicate these results to the public domain (CC0 1.0) so terminfo.dev can publish them under any license.

We publish a contributed run only with that line. Add to the issue:

- terminal and version, OS version, configuration, font and window size;
- whether tmux, Screen or a remote connection is involved;
- what you expected and what happened;
- for a visual claim, the original screenshot showing only the test window, with no private text.

## What happens next

1. **Identity.** The terminal's own reply inside the run, and its version, must match the terminal you name.
2. **Scope.** A partial run is kept as history, not shown as current support. Missing probes are not failures.
3. **Evidence.** Each probe result is determined from its evidence, with the same rules as a lab run. A screenshot claim needs the original image.
4. **Probe result.** Each probe result comes from the same-run checks recorded in your raw file; no reviewer changes it. Your raw file stays unchanged; the result page links to it.

If your run is published, the result shows its run ID and measurement time. Earlier runs remain available through the API as history.
