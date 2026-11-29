/**
 * #39385: a run file GitHub cannot push is refused at placement, before anything is written. The tmux 3.8 Linux run
 * 5f186b8b was 108,036,988 bytes; it passed place, the dry run and check:merge and failed only at the component push.
 * The limit judges the stored text, after large raw replies moved to artifacts (raw-reply-artifacts.test.ts), so it
 * is the backstop for a run still too big after that move (@cto cd362ce2).
 *
 * @failure  a run file over GitHub's push limit places, and the change fails only at the component push
 * @level    l1
 * @consumer #39385 terminfo place: the #34566 tmux placement refused by GitHub GH001 at 103.03 MiB
 * @testonly none
 */
import { expect, test } from "vitest"
import { RUN_FILE_MAX_BYTES, assertRunFitsPush } from "./corpus-placement.ts"

test("the limit sits under GitHub's 100 MiB push limit", () => {
  expect(RUN_FILE_MAX_BYTES).toBeLessThan(100 * 1024 * 1024)
  expect(() => assertRunFitsPush("run.json", RUN_FILE_MAX_BYTES)).not.toThrow()
})

test("a run over the limit is refused with its file, byte count and MiB", () => {
  expect(() => assertRunFitsPush("/x/tmux-run.json", 108_036_988)).toThrow(
    "/x/tmux-run.json: run file is 108036988 bytes (103.03 MiB), over placement's 95.00 MiB limit",
  )
})
