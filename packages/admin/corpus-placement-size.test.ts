/**
 * #39385: a run file GitHub cannot push is refused at placement, before anything is written. The tmux 3.8 Linux run
 * 5f186b8b was 108,036,988 bytes; it passed place, the dry run and check:merge and failed only at the component push.
 *
 * @failure  a run file over GitHub's push limit places, and the change fails only at the component push
 * @level    l2
 * @consumer #39385 terminfo place: the #34566 tmux placement refused by GitHub GH001 at 103.03 MiB
 * @testonly none
 */
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, test } from "vitest"
import { RUN_FILE_MAX_BYTES, assertRunFitsPush, prepareCollectedRun } from "./corpus-placement.ts"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test("the limit sits under GitHub's 100 MiB push limit", () => {
  expect(RUN_FILE_MAX_BYTES).toBeLessThan(100 * 1024 * 1024)
  expect(() => assertRunFitsPush("run.json", RUN_FILE_MAX_BYTES)).not.toThrow()
})

test("a run over the limit is refused with its file, byte count and MiB", () => {
  expect(() => assertRunFitsPush("/x/tmux-run.json", 108_036_988)).toThrow(
    "/x/tmux-run.json: run file is 108036988 bytes (103.03 MiB), over placement's 95.00 MiB limit",
  )
})

test("prepareCollectedRun refuses an oversized run before it parses or writes anything", () => {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-run-size-"))
  dirs.push(dir)
  const source = join(dir, "run.json")
  writeFileSync(source, "")
  truncateSync(source, RUN_FILE_MAX_BYTES + 1) // sparse: no disk cost, not valid JSON or UTF-8 text
  const contentDir = join(dir, "content")
  // A parse or schema refusal here would mean the size check ran too late; only the size refusal may answer.
  expect(() => prepareCollectedRun(source, {} as never, contentDir)).toThrow(/run file is 99614721 bytes/)
})
