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

**The version on npm is older than this site.** `terminfo.dev` 4.0.0 writes a file format we can't publish from. A run with it still shows you what your terminal answers, and it helps us as a report: we then measure the setup ourselves.

You need Node.js 24 or newer, on Linux or macOS. Use the same version of `terminfo.dev` for `test` and `submit`; another one can refuse the file.

```bash
npx terminfo.dev --version                              # record the CLI version
npx terminfo.dev detect                                 # check which terminal it sees
npx terminfo.dev test --output /tmp/terminfo-run.json   # one raw run, saved to a new file
npx terminfo.dev submit /tmp/terminfo-run.json --draft /tmp/terminfo-draft.md
```

`test` sends the probes to your terminal and records the replies. In an ordinary terminal it runs only tests that ask a question, and skips those that would change the terminal. The file names each skipped test with the reason. Leave your terminal's permissions as they are; clipboard access stays off.

`submit --draft` writes the text of an issue to the path you gave, and an exact copy of the run, `<sha256>.json`, next to it. It posts nothing. It doesn't take runs with pictures.

## Send it

Read both files. Then open an issue yourself at [github.com/beorn/terminfo.dev/issues](https://github.com/beorn/terminfo.dev/issues): paste the draft as the issue text and attach the `<sha256>.json` file (not the `--output` file). The draft's link to that file works only on your computer, so put the link of the attachment in its place. Keep the consent line the draft contains:

> I dedicate these results to the public domain (CC0 1.0) so terminfo.dev can publish them under any license.

We publish a contributed run only with that line, and only from a version newer than 4.0.0. Add to the issue:

- terminal and version, OS version, configuration, font and window size;
- whether tmux, Screen or a remote connection is involved;
- what you expected and what happened;
- for a visual claim, the original screenshot showing only the test window, with no private text.

## What happens next

1. **Identity.** The terminal and version in the run must match the ones you name.
2. **Scope.** A partial run can give results for the features it tested. Missing tests are not failures.
3. **Evidence.** Each probe result is determined from its evidence, with the same rules as a lab run. A screenshot claim needs the original image.
4. **Probe result.** Each probe result comes from the same-run checks recorded in your raw file; no reviewer changes it. Your raw file stays unchanged.

If your run is published, **Technical details** on the result shows the date and the start of the run's number. The [API](/api) has both in full, and earlier runs.
