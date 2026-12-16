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

// #45464 (@cto b61d1222 finding 1): a relative import the walker cannot follow is refused by name, never skipped.
test.each([
  ["a parent-relative module", "import { v } from '../shared/value.ts'\n", "../shared/value.ts"],
  ["a single-quoted module", "import { v } from './helpers.ts'\n", "./helpers.ts"],
])("a probe-defs module importing %s refuses the closure by name", (_label, importing, specifier) => {
  const REV_A = "c".repeat(40)
  const REV_B = "d".repeat(40)
  const registry = [
    'import { zzProbes } from "./zz.ts"',
    "export const PROBE_FAMILIES = [",
    '  { module: "zz.ts", probes: zzProbes },',
    "]",
    "export const ALL_PROBES = PROBE_FAMILIES.flatMap((family) => family.probes)",
    "",
  ].join("\n")
  const zz = (body: string) => `${body}// rev\n`
  const files = new Map<string, Map<string, string>>([
    [
      REV_A,
      new Map([
        ["packages/probe-defs/src/index.ts", registry],
        ["packages/probe-defs/src/zz.ts", zz(importing)],
      ]),
    ],
    [
      REV_B,
      new Map([
        ["packages/probe-defs/src/index.ts", registry],
        ["packages/probe-defs/src/zz.ts", zz(importing.replace("./helpers.ts", "./other.ts"))],
      ]),
    ],
  ])
  const history = {
    isAncestor: () => true,
    blobId: (revision: string, path: string) =>
      files.get(revision)?.has(path) ? `${revision.slice(0, 8)}:${path}` : null,
    text: (revision: string, path: string) => files.get(revision)?.get(path) ?? null,
  }
  const reason = definitionDiffers(history, "zz.row", REV_A, REV_B)
  expect(reason).toContain(specifier.split("/").pop()!)
})

// #45532 follow-up (@dev/20 9626d855): a relative import the walker CAN follow is followed and compared —
// climbing with ../ inside probe-defs/src, and written with single quotes against a file that exists. Neither is
// a refusal; the changed helper is named as the change.
test.each([
  [
    "a ../ import that stays inside probe-defs/src",
    new Map([
      ["packages/probe-defs/src/zz.ts", 'export const zzProbes = []\nimport { w } from "./sub/deep.ts"\n'],
      ["packages/probe-defs/src/sub/deep.ts", "import { v } from '../helpers.ts'\n"],
    ]),
  ],
  [
    "a single-quoted import whose file exists",
    new Map([["packages/probe-defs/src/zz.ts", "export const zzProbes = []\nimport { v } from './helpers.ts'\n"]]),
  ],
])("%s is followed and compared, never refused", (_label, modules) => {
  const REV_A = "e".repeat(40)
  const REV_B = "f".repeat(40)
  const registry = [
    'import { zzProbes } from "./zz.ts"',
    "export const PROBE_FAMILIES = [",
    '  { module: "zz.ts", probes: zzProbes },',
    "]",
    "export const ALL_PROBES = PROBE_FAMILIES.flatMap((family) => family.probes)",
    "",
  ].join("\n")
  const files = new Map<string, Map<string, string>>([
    [
      REV_A,
      new Map([
        ["packages/probe-defs/src/index.ts", registry],
        ...modules,
        ["packages/probe-defs/src/helpers.ts", "export const v = 1\n"],
      ]),
    ],
    [
      REV_B,
      new Map([
        ["packages/probe-defs/src/index.ts", registry],
        ...modules,
        ["packages/probe-defs/src/helpers.ts", "export const v = 2\n"],
      ]),
    ],
  ])
  const history = {
    isAncestor: () => true,
    blobId: (revision: string, path: string) =>
      files.get(revision)?.has(path) ? `${revision.slice(0, 8)}:${path}` : null,
    text: (revision: string, path: string) => files.get(revision)?.get(path) ?? null,
  }
  const reason = definitionDiffers(history, "zz.row", REV_A, REV_B)
  expect(reason).toContain("packages/probe-defs/src/helpers.ts")
})
