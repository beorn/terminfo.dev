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
  expect(definitionDiffers(history, "input.urxvt-mouse", olderMux, currentMux)).toContain(
    "packages/probe-defs/src/input.ts differs",
  )
})
