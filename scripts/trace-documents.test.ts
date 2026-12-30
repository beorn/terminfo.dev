/**
 * @failure A result card opened with a short version of itself and swapped it for the full one when its run arrived, so
 *   the lines a reader was reading moved or went away (the operator, Dec 30 2026).
 * @level l1
 * @consumer every result card: ResultEvidenceCell.vue, DelegatedMatrix.vue, SupportBar.vue
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"

vi.mock("vitepress", () => ({ withBase: (path: string) => path }))
const { fetchAhead, fetchWhenIdle, forgetIdleRuns, readyTrace, traceDocument, traceOf } =
  await import("../docs/.vitepress/theme/trace-documents.ts")

const run = (name: string) => {
  const body = JSON.stringify({ name })
  return {
    body,
    receipt: { url: `/api/v3/traces/${name}.json`, sha256: createHash("sha256").update(body).digest("hex") },
  }
}
const serve = (...bodies: (string | number)[]) => {
  const answer = vi.fn(async () => {
    const next = bodies.length > 1 ? bodies.shift()! : bodies[0]!
    return typeof next === "number" ? new Response("", { status: next }) : new Response(next)
  })
  vi.stubGlobal("fetch", answer)
  return answer
}
afterEach(() => {
  vi.unstubAllGlobals()
  forgetIdleRuns()
})

describe("a card's evidence is there before the card opens", () => {
  test("two cards of one run share one fetch, and the second finds it ready", async () => {
    const { body, receipt } = run("shared")
    const answer = serve(body)
    fetchAhead(receipt)
    expect(readyTrace(receipt)).toBeUndefined()
    expect((await traceDocument(receipt)).parsed).toEqual({ name: "shared" })
    expect(readyTrace(receipt)?.actualSha256).toBe(receipt.sha256)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  test("a failed fetch is tried again the next time", async () => {
    const { body, receipt } = run("again")
    serve(503, body)
    await expect(traceDocument(receipt)).rejects.toThrow("HTTP 503")
    expect((await traceDocument(receipt)).parsed).toEqual({ name: "again" })
  })

  test("a file that isn't the one the result names is refused", async () => {
    const { receipt } = run("named")
    serve('{"name":"another"}')
    await expect(traceDocument(receipt)).rejects.toThrow("trace failed its receipt")
    expect(readyTrace(receipt)).toBeUndefined()
  })

  test("an idle page fetches its few runs, and a page of thirty terminals none", () => {
    const later: (() => void)[] = []
    vi.stubGlobal("window", { requestIdleCallback: (work: () => void) => later.push(work) })
    const answer = serve("{}")
    for (const name of ["one", "two", "two"]) fetchWhenIdle(run(name).receipt)
    later.splice(0).forEach((work) => work())
    expect(answer).toHaveBeenCalledTimes(2)
    forgetIdleRuns()
    for (let i = 0; i < 30; i++) fetchWhenIdle(run(`terminal-${i}`).receipt)
    later.splice(0).forEach((work) => work())
    expect(answer).toHaveBeenCalledTimes(2)
  })

  test("jobs of a page left before it was idle fetch nothing", () => {
    const later: (() => void)[] = []
    vi.stubGlobal("window", { requestIdleCallback: (work: () => void) => later.push(work) })
    const answer = serve("{}")
    for (let i = 0; i < 30; i++) fetchWhenIdle(run(`left-${i}`).receipt)
    forgetIdleRuns()
    fetchWhenIdle(run("arrived").receipt)
    later.forEach((work) => work())
    expect(answer).toHaveBeenCalledTimes(1)
  })

  test("a download that hangs ends as a failure, and the next opening tries again", async () => {
    vi.useFakeTimers()
    const answer = vi.fn(
      (_url: string, options?: { signal?: AbortSignal }) =>
        new Promise<Response>((_done, fail) =>
          options?.signal?.addEventListener("abort", () => fail(options.signal!.reason)),
        ),
    )
    vi.stubGlobal("fetch", answer)
    const { receipt } = run("hangs")
    const first = traceDocument(receipt).catch((error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await first).toBe("the download stood still")
    traceDocument(receipt).catch(() => undefined)
    expect(answer).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  test("a slow download that keeps coming may take longer than the limit", async () => {
    vi.useFakeTimers()
    const { body, receipt } = run("slow")
    const bytes = new TextEncoder().encode(body)
    vi.stubGlobal("fetch", async (_url: string, options: { signal: AbortSignal }) => {
      let sent = 0
      const slow = new ReadableStream<Uint8Array>({
        start(line) {
          options.signal.addEventListener("abort", () => line.error(options.signal.reason))
          const next = () => {
            if (sent === bytes.length) return line.close()
            line.enqueue(bytes.slice(sent, ++sent))
            setTimeout(next, 15_000)
          }
          setTimeout(next, 15_000)
        },
      })
      return new Response(slow)
    })
    const document = traceDocument(receipt).catch((error: Error) => error)
    await vi.advanceTimersByTimeAsync(15_000 * (bytes.length + 2))
    expect(await document).toMatchObject({ parsed: { name: "slow" } })
    vi.useRealTimers()
  })

  test("a terminal's result names the run it came from", () => {
    const { receipt } = run("origin")
    const terminal = {
      featureResults: { "sgr.bold": { origin: { runId: "r1" } } },
      sources: { r1: { trace: receipt } },
    }
    expect(traceOf(terminal as never, "sgr.bold")).toBe(receipt)
    expect(traceOf(terminal as never, "sgr.faint")).toBeUndefined()
    expect(traceOf({ trace: receipt } as never, "sgr.bold")).toBe(receipt)
  })
})

test("until its run is here a card says nothing it would have to take back", () => {
  const card = readFileSync(join(import.meta.dirname, "../docs/.vitepress/theme/ResultEvidenceCell.vue"), "utf8")
  const inline = card.slice(card.indexOf("<template>"), card.indexOf('<span v-else class="result-evidence"'))
  const [head, failed, rest] = inline.split(
    /<p v-if="waiting"[^>]*>Loading…<\/p>\s*(<!--.*?-->\s*<p v-else-if="evidenceError"[^>]*>[^{]*?<\/p>)\s*<template v-else>/s,
  )
  expect(rest, "the waiting line stands alone, everything else is its other half").toBeDefined()
  expect([...head!.matchAll(/class="(rc-[a-z-]+)/g)].map((m) => m[1])).toEqual([
    "rc-card",
    "rc-top",
    "rc-title",
    "rc-title-link",
    "rc-top-right",
    "rc-state",
    "rc-close-mini",
    "rc-who",
    "rc-who-name",
  ])
  expect(failed).toContain("didn’t load")
  expect(rest, "our own loading error is never the test's result").not.toContain("evidenceError")
  expect(rest!.trimEnd().endsWith("</template>\n  </div>"), "nothing follows the other half").toBe(true)
})
