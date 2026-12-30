/**
 * The evidence behind the result cards. One file holds a whole run, so all cards of a run share one fetch, and it starts
 * before a card opens: a card that opens complete never has to change in front of the reader.
 */
import { withBase } from "vitepress"
import type { PublicContextSummary, PublicRunMetadata } from "../../data/public-results.ts"

export interface TraceDocument {
  parsed: unknown
  actualSha256: string
}
export interface TraceReceipt {
  url: string
  sha256: string
}

const requested = new Map<string, Promise<TraceDocument>>()
const ready = new Map<string, TraceDocument>()
let idleRuns = new Set<string>()
/** A terminal's page shows one to four runs, a feature's page some thirty: there only the badge you go to is fetched. */
const IDLE_RUNS = 4
/** A download that stands still this long ends as a failure, and the next opening tries again. A slow one may finish. */
const STILL_LIMIT_MS = 20_000

const keyOf = (receipt: TraceReceipt) => `${receipt.url}#${receipt.sha256}`

async function download(path: string): Promise<ArrayBuffer> {
  const stop = new AbortController()
  let limit: ReturnType<typeof setTimeout> | undefined
  const alive = () => {
    clearTimeout(limit)
    limit = setTimeout(() => stop.abort(new Error("the download stood still")), STILL_LIMIT_MS)
  }
  alive()
  try {
    const response = await fetch(withBase(path), { signal: stop.signal })
    if (!response.ok) throw new Error(`Evidence request returned HTTP ${response.status}`)
    const parts: Uint8Array<ArrayBuffer>[] = []
    const reader = response.body?.getReader()
    for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
      alive()
      parts.push(next.value)
    }
    return await new Blob(parts).arrayBuffer()
  } finally {
    clearTimeout(limit)
  }
}

async function verified({ url, sha256 }: TraceReceipt): Promise<TraceDocument> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("trace failed its receipt")
  const [resourcePath] = url.split("#")
  if (!resourcePath) throw new Error("Invalid evidence URL")
  const bytes = await download(resourcePath)
  if (!globalThis.crypto?.subtle) throw new Error("SHA-256 verification is unavailable in this browser")
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes)
  const actualSha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
  if (actualSha256 !== sha256) throw new Error("trace failed its receipt")
  return { parsed: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), actualSha256 }
}

/** The run behind one result of a terminal; a single run is its own. */
export function traceOf(
  version: PublicContextSummary | PublicRunMetadata | undefined,
  featureId: string,
): TraceReceipt | undefined {
  if (!version || !("featureResults" in version)) return version?.trace
  const runId = version.featureResults[featureId]?.origin.runId
  return runId ? version.sources[runId]?.trace : undefined
}

/** The document if it's already here, so a card can draw it in its first frame. */
export const readyTrace = (receipt: TraceReceipt): TraceDocument | undefined => ready.get(keyOf(receipt))

export function traceDocument(receipt: TraceReceipt): Promise<TraceDocument> {
  const key = keyOf(receipt)
  const known = requested.get(key)
  if (known) return known
  const document = verified(receipt)
  requested.set(key, document)
  // A failed fetch is forgotten, so opening the card again tries again.
  document.then(
    (value) => ready.set(key, value),
    () => requested.delete(key),
  )
  return document
}

/** The pointer or the focus reaches a badge before its card opens. The card itself reports a failure. */
export function fetchAhead(receipt: TraceReceipt | undefined): void {
  if (receipt) traceDocument(receipt).catch(() => undefined)
}

export function fetchWhenIdle(receipt: TraceReceipt | undefined): void {
  if (!receipt || idleRuns.has(receipt.url)) return
  const page = idleRuns
  page.add(receipt.url)
  const later = window.requestIdleCallback ?? ((run: () => void) => window.setTimeout(run, 200))
  later(() => {
    if (page === idleRuns && page.size <= IDLE_RUNS) fetchAhead(receipt)
  })
}

/** Another page counts its own runs. */
export const forgetIdleRuns = (): void => {
  idleRuns = new Set()
}
