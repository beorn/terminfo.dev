---
title: How we measure
description: How a test runs, in terminal apps and in terminal libraries, and what we don't test
prev:
  text: How it works
  link: /how-it-works/
next:
  text: How to read a result
  link: /how-it-works/how-to-read-a-result
---

[How it works](/how-it-works/) › How we measure

# How we measure

Most tests send a command to a terminal and look at what happens: the answer, the cursor, the screen, or the bytes a key sends. A few read something the terminal sets for its programs, such as a variable. A program does the comparing. If we doubt a result, we take it back; nobody sets one by hand.

## Apps

We start the real app and test inside its window. On Linux it runs on a virtual display, on macOS and Windows on a machine with that system. If a feature is about how something looks, we take pictures of the window and compare their pixels. In a few apps we can only read the text on the screen; the card shows that text instead of a picture.

## Libraries

A library such as xterm.js or libvterm is the part of a terminal that reads commands. It has no window, so we run it through [Termless](https://termless.dev) and read its cells, cursor and modes. That says what the library did, not what an app built on it shows.

## Multiplexers

tmux, GNU Screen, Zellij and herdr run inside another terminal. The result says what a program saw in a pane. See [Multiplexers](/multiplexers).

## Windows

On Windows the system's own console sits between a program and its terminal. It can change a command on the way or answer it itself. So most of the results we have there are about Windows Console itself.

## What a result covers

One version on one system, at the time of the test. A terminal's page can bring together tests from several runs of the same version. If a feature was tested more than once on the same setup, the newest result counts. If two setups disagree, there is no result, unless they differ in a setting that the result names. With another setting, font or version the result can differ. If our run had a setting on that isn't on by default, the result says so.

If a terminal stays silent, that alone isn't a No. We count it as one only if the same run showed that the terminal was still answering.

## Checks that many tests share

- **The program's own log.** Some apps and libraries write down the commands they don't know. If our command and a made-up one are in that log, and a command they do know isn't, the result is Unsupported.
- **The log around a multiplexer.** We read which commands reach the terminal around it. If our window title and printed text arrived there and the tested command didn't, the multiplexer dropped it, and the result is Unsupported.
- **Late answers in a multiplexer.** An answer that comes after the multiplexer's own comes from the terminal around it. It doesn't count.
- **Pictures beside an answer.** If a terminal answers yes but the picture shows no change, the result is Unsupported. For color questions and resets, if the picture can't settle it, the answer counts.
- **Your own terminal.** We change a color, the clipboard or a setting only in a terminal we started ourselves. In yours, the test stops there without a result.

## What we don't test {#where-the-lab-stops}

- Sessions on another machine, and settings other than the ones a result names.
- Whether a terminal starts a program again after a restart ([OSC 7577](/extensions/osc-7577-program-resume-token)).
- Whether a terminal shows a program's status ([OSC 7501](/extensions/osc-7501-program-status-query)).

If your setup isn't here, you can [contribute a run](/how-it-works/contribute-a-run).
