import { expect, test } from "vitest"
import { definitionDiffers, gitSourceHistory } from "../docs/data/source-history.ts"

// This commit changed the registry, leaving the probes' defining files byte-equal.
const legacyRegistry = "b6fc7e43c555bf14eac840f27f49a0ee741c0e81"
const familyRegistry = "9e7cb21b9d82475d4d3c85c2fca6b57b969c583c"
const history = gitSourceHistory()

test.each(["input.urxvt-mouse", "text.wide.emoji-vs16", "extensions.osc52-clipboard"])(
  "the registry refactor keeps %s comparable across its unchanged defining file",
  (feature) => {
    expect(definitionDiffers(history, feature, legacyRegistry, familyRegistry)).toBeNull()
  },
)

test("a changed defining file still refuses a join across the two registry forms", () => {
  const olderMux = "ffb9539b645bea512f5e84aa0fe07dbdf439748f"
  const currentMux = "42222c1b599fed32e73b99d8a956b808bfde0b52"
  const reason = definitionDiffers(history, "input.urxvt-mouse", olderMux, currentMux)
  expect(reason).toContain("packages/probe-defs/src/input.ts")
  expect(reason).toContain("packages/probe-defs/src/helpers.ts")
})

// #45630 (@cto a6fa0f80) rule (a) alone: Terminal.app 2.15, Nov 19 (2438af90) against Dec 13 (3bb71bd6). The
// defining file editing.ts is byte-equal, so the old file-only rule matched; helpers.ts, which editing.ts imports,
// and six other modules in its import closure are not equal, and the December revision adds retained-pixels.ts.
const novTerminal = "85e70b3af824439288492a948c7ae4f8aafff9dd"
const decTerminal = "bbc32543b5634738e75b873b95ac99178b0f7bb8"

test.each(["editing.insert-lines", "editing.delete-lines"])(
  "rule (a) alone refuses the Terminal.app pair for %s: the defining file is equal, its import closure is not",
  (feature) => {
    const defining = "packages/probe-defs/src/editing.ts"
    expect(history.blobId(novTerminal, defining)).toBe(history.blobId(decTerminal, defining))
    const reason = definitionDiffers(history, feature, novTerminal, decTerminal)
    expect(reason).not.toBeNull()
    expect(reason).toContain("packages/probe-defs/src/helpers.ts")
  },
)
