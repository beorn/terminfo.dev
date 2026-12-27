/**
 * OSC 5522 clipboard protocol helpers, read from Kitty v0.51.1 docs/clipboard.rst.
 *
 * Every frame is `ESC ] 5522 ; metadata ; payload ST` with ST = `ESC \`; metadata is a
 * colon-separated list of `key=value` pairs and payloads are canonical padded base64
 * (RFC 4648 section 4). A BEL-terminated 5522 frame is not this protocol and is refused by name.
 */

export const OSC5522_ST = "\x1b\\"
export const OSC5522_PREFIX = "\x1b]5522;"
export const OSC5522_TEXT_MIME = "text/plain"
export const OSC5522_MAX_CHUNK_BYTES = 4096

export const OSC5522_WRITE_ERRORS = ["EIO", "EINVAL", "ENOSYS", "EPERM", "EBUSY", "EFBIG"] as const
export const OSC5522_READ_ERRORS = ["ENOSYS", "EPERM", "EBUSY"] as const

export type Osc5522WriteError = (typeof OSC5522_WRITE_ERRORS)[number]
export type Osc5522ReadError = (typeof OSC5522_READ_ERRORS)[number]

export interface Osc5522Frame {
  readonly raw: string
  readonly metadata: ReadonlyMap<string, string>
  readonly payload: string | undefined
}

export interface Osc5522InvalidFrame {
  readonly raw: string
  readonly reason: string
}

export interface Osc5522Scan {
  readonly frames: readonly Osc5522Frame[]
  readonly invalid: readonly Osc5522InvalidFrame[]
  readonly incomplete: boolean
}

function parseOsc5522Metadata(text: string): ReadonlyMap<string, string> | null {
  if (text.length === 0) return null
  const metadata = new Map<string, string>()
  for (const entry of text.split(":")) {
    const separator = entry.indexOf("=")
    if (separator <= 0 || separator === entry.length - 1) return null
    const key = entry.slice(0, separator)
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(key)) return null
    if (metadata.has(key)) return null
    metadata.set(key, entry.slice(separator + 1))
  }
  return metadata
}

/** Every complete 5522 frame in a byte stream: ST-terminated frames, BEL-terminated refused, malformed named. */
export function scanOsc5522(raw: string): Osc5522Scan {
  const frames: Osc5522Frame[] = []
  const invalid: Osc5522InvalidFrame[] = []
  let index = 0
  let incomplete = false
  for (;;) {
    const start = raw.indexOf(OSC5522_PREFIX, index)
    if (start < 0) break
    const bodyStart = start + OSC5522_PREFIX.length
    const st = raw.indexOf(OSC5522_ST, bodyStart)
    const bel = raw.indexOf("\x07", bodyStart)
    if (st < 0 && bel < 0) {
      incomplete = true
      break
    }
    if (bel >= 0 && (st < 0 || bel < st)) {
      invalid.push({ raw: raw.slice(start, bel + 1), reason: "BEL-terminated 5522 frame" })
      index = bel + 1
      continue
    }
    const body = raw.slice(bodyStart, st)
    const rawFrame = raw.slice(start, st + OSC5522_ST.length)
    index = st + OSC5522_ST.length
    const separator = body.indexOf(";")
    const metadata = parseOsc5522Metadata(separator < 0 ? body : body.slice(0, separator))
    if (!metadata) {
      invalid.push({ raw: rawFrame, reason: "malformed 5522 metadata" })
      continue
    }
    frames.push({ raw: rawFrame, metadata, payload: separator < 0 ? undefined : body.slice(separator + 1) })
  }
  return { frames, invalid, incomplete }
}

/** Canonical padded base64 bytes (RFC 4648 section 4); undefined for anything else, whitespace included. */
export function decodeOsc5522Base64(encoded: string): Uint8Array | undefined {
  if (encoded.length % 4 !== 0) return undefined
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return undefined
  const binary = atob(encoded)
  if (btoa(binary) !== encoded) return undefined
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

/** Padded base64 of UTF-8 text, the encoding every 5522 payload and MIME value uses. */
export function encodeOsc5522Base64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64")
}

const fatalUtf8 = new TextDecoder("utf-8", { fatal: true })

/** Strict UTF-8 decode; undefined when the bytes are not valid UTF-8. */
export function decodeOsc5522Utf8(bytes: Uint8Array): string | undefined {
  try {
    return fatalUtf8.decode(bytes)
  } catch {
    return undefined
  }
}

function validMime(mime: string): boolean {
  return mime.length > 0 && mime.length <= 255 && mime.includes("/") && !/[\s\x00-\x1f\x7f]/.test(mime)
}

/** The write frames for one text payload: type=write, wdata chunk(s), and the empty end packet. */
export function osc5522WriteFrames(text: string, mime: string = OSC5522_TEXT_MIME): string {
  const bytes = Buffer.from(text, "utf8")
  const mimeEncoded = encodeOsc5522Base64(mime)
  let frames = `${OSC5522_PREFIX}type=write${OSC5522_ST}`
  for (let offset = 0; offset < bytes.length; offset += OSC5522_MAX_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, offset + OSC5522_MAX_CHUNK_BYTES).toString("base64")
    frames += `${OSC5522_PREFIX}type=wdata:mime=${mimeEncoded};${chunk}${OSC5522_ST}`
  }
  return `${frames}${OSC5522_PREFIX}type=wdata${OSC5522_ST}`
}

/** The read request for a base64-encoded space-separated MIME list, text/plain by default. */
export function osc5522ReadRequest(mimeList: string = OSC5522_TEXT_MIME, location?: "primary"): string {
  const metadata = location === undefined ? "type=read" : `type=read:loc=${location}`
  return `${OSC5522_PREFIX}${metadata};${encodeOsc5522Base64(mimeList)}${OSC5522_ST}`
}

/** Wait patterns: the frame that closes a write, and the frame that closes a read. */
export const OSC5522_WRITE_REPLY_PATTERN =
  /\x1b\]5522;type=write:status=(?:DONE|EIO|EINVAL|ENOSYS|EPERM|EBUSY|EFBIG)\x1b\\/
export const OSC5522_READ_REPLY_PATTERN = /\x1b\]5522;type=read:status=(?:DONE|ENOSYS|EPERM|EBUSY)\x1b\\/

export interface Osc5522WriteReply {
  readonly kind: "done" | "error" | "incomplete" | "invalid"
  readonly error?: Osc5522WriteError
  readonly reason?: string
  readonly frames: number
}

/** Read the terminal's reply to one OSC 5522 write: DONE, one error code, or nothing usable. */
export function decodeOsc5522WriteReply(raw: string): Osc5522WriteReply {
  const scan = scanOsc5522(raw)
  const base = { frames: scan.frames.length }
  if (scan.invalid.length > 0) {
    return { ...base, kind: "invalid", reason: scan.invalid[0]?.reason ?? "invalid 5522 frame" }
  }
  let reply: Osc5522WriteReply | undefined
  for (const frame of scan.frames) {
    if (frame.metadata.get("type") !== "write") {
      return { ...base, kind: "invalid", reason: "non-write 5522 frame in a write reply" }
    }
    const status = frame.metadata.get("status")
    if (status === undefined) return { ...base, kind: "invalid", reason: "write reply without a status" }
    if (frame.payload !== undefined) return { ...base, kind: "invalid", reason: "write reply carrying a payload" }
    if (status === "DONE") {
      if (reply) return { ...base, kind: "invalid", reason: "write reply after its status" }
      reply = { ...base, kind: "done" }
      continue
    }
    if ((OSC5522_WRITE_ERRORS as readonly string[]).includes(status)) {
      if (reply) return { ...base, kind: "invalid", reason: "write reply after its status" }
      reply = { ...base, kind: "error", error: status as Osc5522WriteError }
      continue
    }
    return { ...base, kind: "invalid", reason: "unknown 5522 write status" }
  }
  return reply ?? { ...base, kind: "incomplete" }
}

export interface Osc5522ReadReply {
  readonly kind: "ok" | "error" | "incomplete" | "invalid"
  readonly error?: Osc5522ReadError
  readonly reason?: string
  readonly text?: string
  readonly dataChunks: number
  readonly bytes: number
  readonly frames: number
}

/** Read the terminal's reply to one OSC 5522 read: OK, DATA chunks, DONE; or one error code. */
export function decodeOsc5522ReadReply(raw: string): Osc5522ReadReply {
  const scan = scanOsc5522(raw)
  const base = { frames: scan.frames.length, dataChunks: 0, bytes: 0 }
  if (scan.invalid.length > 0) {
    return { ...base, kind: "invalid", reason: scan.invalid[0]?.reason ?? "invalid 5522 frame" }
  }
  let sawOk = false
  let sawDone = false
  let dataChunks = 0
  let bytes = 0
  const chunks = new Map<string, Uint8Array[]>()
  for (const frame of scan.frames) {
    if (frame.metadata.get("type") !== "read") {
      return { ...base, kind: "invalid", reason: "non-read 5522 frame in a read reply" }
    }
    if (sawDone) return { ...base, kind: "invalid", reason: "read reply after DONE" }
    const status = frame.metadata.get("status")
    if (status === undefined) return { ...base, kind: "invalid", reason: "read reply without a status" }
    if (status === "OK") {
      if (sawOk) return { ...base, kind: "invalid", reason: "second OK in a read reply" }
      if (frame.payload !== undefined) return { ...base, kind: "invalid", reason: "OK carrying a payload" }
      sawOk = true
      continue
    }
    if ((OSC5522_READ_ERRORS as readonly string[]).includes(status)) {
      if (sawOk || dataChunks > 0) return { ...base, kind: "invalid", reason: "error status after data" }
      if (frame.payload !== undefined) return { ...base, kind: "invalid", reason: "error status carrying a payload" }
      return { ...base, kind: "error", error: status as Osc5522ReadError }
    }
    if (status === "DATA") {
      if (!sawOk) return { ...base, kind: "invalid", reason: "DATA before OK" }
      const mimeEncoded = frame.metadata.get("mime")
      if (mimeEncoded === undefined) return { ...base, kind: "invalid", reason: "DATA without a mime" }
      const mimeBytes = decodeOsc5522Base64(mimeEncoded)
      const mime = mimeBytes === undefined ? undefined : decodeOsc5522Utf8(mimeBytes)
      if (mime === undefined || !validMime(mime))
        return { ...base, kind: "invalid", reason: "DATA mime is not valid base64 MIME" }
      if (frame.payload === undefined) return { ...base, kind: "invalid", reason: "DATA without a payload" }
      const chunk = decodeOsc5522Base64(frame.payload)
      if (chunk === undefined) return { ...base, kind: "invalid", reason: "DATA payload is not canonical base64" }
      const list = chunks.get(mime) ?? []
      list.push(chunk)
      chunks.set(mime, list)
      dataChunks += 1
      bytes += chunk.length
      continue
    }
    if (status === "DONE") {
      if (!sawOk) return { ...base, kind: "invalid", reason: "DONE before OK" }
      if (frame.payload !== undefined) return { ...base, kind: "invalid", reason: "DONE carrying a payload" }
      sawDone = true
      continue
    }
    return { ...base, kind: "invalid", reason: "unknown 5522 read status" }
  }
  if (!sawOk) return { ...base, kind: "incomplete" }
  if (!sawDone) return { ...base, dataChunks, bytes, kind: "incomplete" }
  const textChunks = chunks.get(OSC5522_TEXT_MIME)
  if (!textChunks) return { ...base, dataChunks, bytes, kind: "ok" }
  const joined = Buffer.concat(textChunks.map((chunk) => Buffer.from(chunk)))
  const text = decodeOsc5522Utf8(joined)
  if (text === undefined)
    return { ...base, dataChunks, bytes, kind: "invalid", reason: "text/plain DATA is not valid UTF-8" }
  return { ...base, dataChunks, bytes, text, kind: "ok" }
}
