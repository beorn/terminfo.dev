/**
 * @failure The Windows WezTerm text read returns a screen WezTerm has not drawn yet (rerun 47782886633:
 *   a blank control, then a control one shape behind), a fence falls through to get-text on timeout,
 *   matches a stale title, or leaves the fence's title where a probe's title was.
 * @level l1
 * @consumer OwnedTerminal Windows WezTerm readCells (wezterm-windows-text-cells-v1).
 * @testonly none
 */
import { expect, test, vi } from "vitest"

const run = vi.hoisted(() => vi.fn())
vi.mock("node:child_process", () => ({ spawnSync: run }))

import { fenceWezTermText, paneTitleForFence, type WezTermTextFence } from "./windows-wezterm-text.ts"
import { readOwnedWezTermPane } from "./wezterm-owned-history.ts"

/**
 * ConPTY between the console host and WezTerm: every console title change goes into the next frame,
 * and a frame carries its title AHEAD of its cells, as the fence's comment says ConPTY can. WezTerm
 * takes one queued item per pane-list poll, so its model lags the host the way the rerun's reads did.
 */
function conpty(options: { prior: string; unsent?: string; stuck?: string }) {
  let consoleTitle = options.prior
  let unsentCells = options.unsent
  const queue: Array<{ readonly title: string } | { readonly cells: string }> = []
  const wezterm = { title: options.stuck ?? options.prior, cells: "stale" }
  const writes: string[] = []
  const matchedWithCells: string[] = []
  let clock = 0
  let nonces = 0
  const fence: WezTermTextFence = {
    pane: "42",
    readConsoleTitle: () => consoleTitle,
    writeConsoleTitle: (title) => {
      consoleTitle = title
      writes.push(title)
      queue.push({ title })
      if (unsentCells !== undefined) queue.push({ cells: unsentCells })
      unsentCells = undefined
    },
    readPaneTitle: () => {
      if (options.stuck === undefined) {
        const next = queue.shift()
        if (next && "title" in next) wezterm.title = next.title
        if (next && "cells" in next) wezterm.cells = next.cells
      }
      if (wezterm.title.startsWith("terminfo-text-fence-")) matchedWithCells.push(wezterm.cells)
      return { status: "listed", title: wezterm.title }
    },
    nonce: () => `n${String(++nonces)}`,
    now: () => clock,
    pause: async (ms) => {
      clock += ms
    },
  }
  return { fence, wezterm, writes, matchedWithCells, consoleTitle: () => consoleTitle }
}

// One fence would stop here with WezTerm still showing the stale cells; only the second title proves them drawn.
// The probe title is empty so no restore wait follows: a non-empty restore would drain the queue by itself and
// hide a missing second fence.
test("the read waits for WezTerm to draw the cells sent behind the first fence title", async () => {
  const pipe = conpty({ prior: "", unsent: "painted" })
  expect(await fenceWezTermText(pipe.fence)).toEqual({ status: "fenced" })
  expect(pipe.matchedWithCells[0]).toBe("stale")
  expect(pipe.wezterm.cells).toBe("painted")
})

test("the probe's title is written back and shown by WezTerm before the read", async () => {
  const pipe = conpty({ prior: "probe title" })
  await fenceWezTermText(pipe.fence)
  expect(pipe.writes).toEqual(["terminfo-text-fence-n1", "terminfo-text-fence-n2", "probe title"])
  expect(pipe.consoleTitle()).toBe("probe title")
  expect(pipe.wezterm.title).toBe("probe title")
})

test("a title that never arrives refuses the read by name, naming the pane, and restores the title", async () => {
  const pipe = conpty({ prior: "probe title", stuck: "probe title" })
  const fenced = await fenceWezTermText(pipe.fence)
  expect(fenced.status).toBe("refused")
  if (fenced.status !== "refused") throw new Error("expected a refusal")
  expect(fenced.reason).toMatch(/^WEZTERM_TEXT_FENCE_TIMEOUT: WezTerm pane 42 did not show the first fence title/)
  expect(fenced.reason).toContain("within the fence's 5000 ms")
  expect(pipe.writes).toEqual(["terminfo-text-fence-n1", "probe title"])
  expect(pipe.consoleTitle()).toBe("probe title")
})

// A per-read nonce: the title an earlier read's fence left must not satisfy this read's fence.
test("a pane still showing an earlier read's fence title does not satisfy this read", async () => {
  const pipe = conpty({ prior: "", stuck: "terminfo-text-fence-n1" })
  pipe.fence.nonce()
  const fenced = await fenceWezTermText(pipe.fence)
  expect(fenced).toMatchObject({ status: "refused" })
  expect(pipe.writes[0]).toBe("terminfo-text-fence-n2")
})

test("an empty probe title is restored in the console host without waiting for WezTerm to show it", async () => {
  const pipe = conpty({ prior: "" })
  expect(await fenceWezTermText(pipe.fence)).toEqual({ status: "fenced" })
  expect(pipe.writes.at(-1)).toBe("")
  expect(pipe.consoleTitle()).toBe("")
})

// @dev/18 r1: the borrowed title must come back on every exit, including a throw mid-fence.
test("a fence write that throws still restores the probe's title", async () => {
  const pipe = conpty({ prior: "probe title" })
  const write = pipe.fence.writeConsoleTitle
  const fence: WezTermTextFence = {
    ...pipe.fence,
    writeConsoleTitle: (title) => {
      if (title === "terminfo-text-fence-n2") throw new Error("SetConsoleTitleW failed with error 5")
      write(title)
    },
  }
  await expect(fenceWezTermText(fence)).rejects.toThrow("SetConsoleTitleW failed with error 5")
  expect(pipe.consoleTitle()).toBe("probe title")
})

// One deadline covers the whole fence, not each title (@dev/18 r1).
test("the bound covers both fence titles together", async () => {
  const pipe = conpty({ prior: "", stuck: "probe title" })
  let polls = 0
  const fence: WezTermTextFence = {
    ...pipe.fence,
    readPaneTitle: () => {
      polls += 1
      // The first fence title arrives at 4 s; the second never does, so the refusal lands at 5 s, not 9 s.
      return { status: "listed", title: pipe.fence.now() >= 4000 && polls < 400 ? "terminfo-text-fence-n1" : "x" }
    },
  }
  const fenced = await fenceWezTermText(fence)
  expect(fenced).toMatchObject({ status: "refused" })
  expect(pipe.fence.now()).toBeLessThanOrEqual(5020)
})

const binding = { pane: "42", socket: "C:\\owned\\gui.sock" }

test("the fence reads the owned pane's one titled row", () => {
  expect(paneTitleForFence(binding, { status: "listed", matchingPanes: 1, title: "terminfo-text-fence-n1" })).toEqual({
    status: "listed",
    title: "terminfo-text-fence-n1",
  })
})

test.each([
  ["two rows for the pane", { status: "listed", matchingPanes: 2, title: "a" }],
  ["a row without a string title", { status: "listed", matchingPanes: 1, title: undefined }],
] as const)("an ambiguous or untitled pane refuses the fence: %s", (_case, listed) => {
  expect(paneTitleForFence(binding, listed)).toMatchObject({ status: "refused" })
})

test("a pane-list refusal names the pane and socket the fence read", () => {
  const read = paneTitleForFence(binding, { status: "refused", reason: "WezTerm owned pane list unavailable: {}" })
  expect(read).toEqual({
    status: "refused",
    reason: "WezTerm text fence on pane 42 via socket C:\\owned\\gui.sock: WezTerm owned pane list unavailable: {}",
  })
})

// @cto b7532a53: the deadline is checked before each pane-list spawn, and each spawn gets only what is left.
test("each pane read gets only what is left of the deadline, and none starts at or after it", async () => {
  const pipe = conpty({ prior: "", stuck: "x" })
  const given: number[] = []
  const fence: WezTermTextFence = {
    ...pipe.fence,
    readPaneTitle: (timeoutMs) => {
      given.push(timeoutMs)
      // A runaway loop (no pre-spawn check) stops here and fails the expectations below instead of hanging.
      if (given.length > 8) return { status: "refused", reason: "runaway pane reads" }
      // Each spawn takes 1.5 s, or its whole cap when less is left, then answers with a stale title.
      void pipe.fence.pause(Math.min(1500, timeoutMs))
      return { status: "listed", title: "x" }
    },
    pause: async () => {},
  }
  const fenced = await fenceWezTermText(fence)
  expect(fenced).toMatchObject({ status: "refused" })
  if (fenced.status !== "refused") throw new Error("expected a refusal")
  expect(fenced.reason).toMatch(/^WEZTERM_TEXT_FENCE_TIMEOUT: /)
  expect(given).toEqual([5000, 3500, 2000, 500])
  expect(pipe.fence.now()).toBe(5000)
})

test("the one pane-list reader caps its spawn at the fence's remaining time, and history keeps 5 s", () => {
  run.mockReturnValue({ status: 0, signal: null, stdout: JSON.stringify([{ pane_id: 42, title: "t" }]), stderr: "" })
  const owned = { executable: "wezterm.exe", pane: "42", socket: "gui.sock" }
  expect(readOwnedWezTermPane({ ...owned, timeoutMs: 249.2 })).toMatchObject({ status: "listed", title: "t" })
  expect(readOwnedWezTermPane(owned)).toMatchObject({ status: "listed", title: "t" })
  expect(run.mock.calls.map((call) => (call[2] as { timeout: number }).timeout)).toEqual([250, 5000])
})
