/**
 * @failure A console paste result can use another window's clipboard or leave test text behind.
 * @level l1
 * @consumer Classic conhost on a disposable Windows runner
 * @testonly none
 */
import { expect, test } from "vitest"
import { conhostClipboardSelection, windowsClipboard, type ConsoleClipboard } from "./windows-clipboard.ts"

const paste = "terminfo-paste-853ca488-ab73-48b3-95c8-18c743cd7bba"
const osc = "terminfo-osc52-7fdcf9bb-41df-4ce0-a17a-777accd4ea57"

function setup() {
  const state = { owned: true, text: null as string | null, writes: 0, pasted: [] as (string | null)[] }
  const os: ConsoleClipboard = {
    access(change) {
      const value = change(state.text)
      if (value !== undefined) {
        state.text = value
        state.writes++
      }
    },
    paste() {
      state.pasted.push(state.text)
    },
  }
  const adapter = windowsClipboard(async () => {
    if (!state.owned) throw new Error("console lost")
    return os
  })
  const run = (work: Parameters<typeof adapter.withClipboardFixture>[0]) =>
    adapter.withClipboardFixture(
      work,
      () => {},
      async () => {},
    )
  return { adapter, state, run }
}

test("only a named clipboard selection gets this route", () => {
  const all = [
    "extensions.clipboard-paste",
    "modes.bracketed-paste",
    "extensions.osc52-clipboard",
    "extensions.osc52-read",
    "extensions.osc52-write",
  ]
  expect(conhostClipboardSelection(all)).toBe(true)
  for (const ids of [undefined, [], ["input.xtest-key"], [...all, "extensions.osc52-unknown"]]) {
    expect(conhostClipboardSelection(ids)).toBe(false)
  }
})

test("verify a fresh baseline, observe an OSC write, paste only the test nonce, then clear our own text", async () => {
  const { adapter, state, run } = setup()
  expect(state.writes).toBe(0)
  await expect(adapter.pasteRoute!.press()).rejects.toThrow(/nonce/)
  await run(async (fixture) => {
    expect(fixture.baseline).toMatch(/^terminfo-baseline-/)
    expect(state.text).toBe(fixture.baseline)
    state.text = osc
    expect(await fixture.readText()).toBe(osc)
    return { pass: true }
  })
  await run(async (fixture) => {
    expect(state.text).toBe(fixture.baseline)
    await fixture.writeText(paste)
    await adapter.pasteRoute!.press()
    return { pass: true }
  })
  expect(state.pasted).toEqual([paste])
  await adapter.dispose()
  expect(state.text).toBeNull()
  await expect(adapter.assertOwned()).rejects.toThrow(/ended/)
})

test.each(["entry", "read", "paste", "restore", "dispose"])(
  "foreign data at %s is never overwritten or printed",
  async (phase) => {
    const { adapter, state, run } = setup()
    const foreign = "unrelated fixture"
    if (phase === "entry") state.text = foreign
    const result = run(async (fixture) => {
      if (phase === "paste") await fixture.writeText(paste)
      if (phase !== "dispose") state.text = foreign
      if (phase === "paste") await adapter.pasteRoute!.press()
      if (phase === "read") await fixture.readText()
      return { pass: true }
    })
    if (phase === "dispose") {
      await result
      state.text = foreign
      await expect(adapter.dispose()).rejects.toThrow(/changed/)
    } else {
      await expect(result).rejects.toThrow(/occupied|changed/)
      await expect(result).rejects.not.toThrow(foreign)
      await adapter.dispose()
    }
    expect(state.text).toBe(foreign)
    expect(state.pasted).toEqual([])
    if (phase === "entry") expect(state.writes).toBe(0)
  },
)

test("lost window stops paste and cleanup", async () => {
  const { adapter, state, run } = setup()
  await expect(
    run(async (fixture) => {
      await fixture.writeText(paste)
      state.owned = false
      await adapter.pasteRoute!.press()
      return { pass: true }
    }),
  ).rejects.toThrow(/console lost/)
  expect(state.text).toBe(paste)
  expect(state.pasted).toEqual([])
})
