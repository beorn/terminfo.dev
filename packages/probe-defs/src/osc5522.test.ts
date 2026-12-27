import { describe, expect, test } from "vitest"
import {
  OSC5522_MAX_CHUNK_BYTES,
  OSC5522_READ_REPLY_PATTERN,
  OSC5522_WRITE_REPLY_PATTERN,
  decodeOsc5522Base64,
  decodeOsc5522ReadReply,
  decodeOsc5522Utf8,
  decodeOsc5522WriteReply,
  encodeOsc5522Base64,
  osc5522ReadRequest,
  osc5522WriteFrames,
  scanOsc5522,
} from "./osc5522.ts"

const ST = "\x1b\\"
const frame = (body: string) => `\x1b]5522;${body}${ST}`
const b64 = encodeOsc5522Base64

describe("OSC 5522 frame scanning", () => {
  test("reads ST-terminated frames and ignores other output", () => {
    const raw = `\x1b[?62;1c${frame("type=write")}noise${frame("type=write:status=DONE")}`
    const scan = scanOsc5522(raw)
    expect(scan.invalid).toEqual([])
    expect(scan.incomplete).toBe(false)
    expect(scan.frames.map((entry) => entry.metadata.get("type"))).toEqual(["write", "write"])
    expect(scan.frames[1]?.metadata.get("status")).toBe("DONE")
  })

  test("refuses a BEL-terminated 5522 frame, which is not this protocol", () => {
    const scan = scanOsc5522("\x1b]5522;type=write;dGVybWluZm8=\x07")
    expect(scan.frames).toEqual([])
    expect(scan.invalid).toEqual([
      { raw: "\x1b]5522;type=write;dGVybWluZm8=\x07", reason: "BEL-terminated 5522 frame" },
    ])
  })

  test("names an unterminated frame incomplete", () => {
    const scan = scanOsc5522("\x1b]5522;type=write:status=DONE")
    expect(scan.frames).toEqual([])
    expect(scan.incomplete).toBe(true)
  })

  test("splits metadata from the payload on the first semicolon", () => {
    const scan = scanOsc5522(frame("type=wdata:mime=dGV4dC9wbGFpbg==;dGVzdA=="))
    expect(scan.frames[0]?.metadata.get("mime")).toBe("dGV4dC9wbGFpbg==")
    expect(scan.frames[0]?.payload).toBe("dGVzdA==")
  })

  test("refuses malformed metadata", () => {
    expect(scanOsc5522(frame("type=write:status")).invalid[0]?.reason).toBe("malformed 5522 metadata")
    expect(scanOsc5522(frame("type=write::status=DONE")).invalid[0]?.reason).toBe("malformed 5522 metadata")
    expect(scanOsc5522(frame("type=write:type=read")).invalid[0]?.reason).toBe("malformed 5522 metadata")
  })
})

describe("OSC 5522 base64 and UTF-8", () => {
  test("accepts canonical padded base64 only", () => {
    expect(decodeOsc5522Base64("dGVzdA==")).toEqual(Uint8Array.from(Buffer.from("test")))
    expect(decodeOsc5522Base64("")).toEqual(new Uint8Array(0))
    expect(decodeOsc5522Base64("dGVzdA")).toBeUndefined()
    expect(decodeOsc5522Base64("dGVz dA==")).toBeUndefined()
    expect(decodeOsc5522Base64("dGVzdA==\n")).toBeUndefined()
    expect(decodeOsc5522Base64("dGVzdB==")).toBeUndefined()
  })

  test("strict UTF-8 decode refuses invalid bytes", () => {
    expect(decodeOsc5522Utf8(Uint8Array.from([0x61, 0x62]))).toBe("ab")
    expect(decodeOsc5522Utf8(Uint8Array.from([0xff, 0xfe]))).toBeUndefined()
  })
})

describe("OSC 5522 write frames", () => {
  test("one text is write, one wdata chunk, and the end packet, all ST-terminated", () => {
    expect(osc5522WriteFrames("abc")).toBe(
      `\x1b]5522;type=write${ST}` +
        `\x1b]5522;type=wdata:mime=${b64("text/plain")};${b64("abc")}${ST}` +
        `\x1b]5522;type=wdata${ST}`,
    )
  })

  test("a text past the chunk size splits at 4096 bytes and parses back whole", () => {
    const text = "0123456789".repeat(900)
    const frames = osc5522WriteFrames(text)
    const scan = scanOsc5522(frames)
    expect(scan.invalid).toEqual([])
    expect(scan.frames.map((entry) => entry.metadata.get("type"))).toEqual([
      "write",
      "wdata",
      "wdata",
      "wdata",
      "wdata",
    ])
    const chunks = scan.frames
      .filter((entry) => entry.metadata.get("mime") !== undefined)
      .map((entry) => decodeOsc5522Base64(entry.payload ?? ""))
    expect(Math.max(...chunks.map((chunk) => chunk?.length ?? 0))).toBe(OSC5522_MAX_CHUNK_BYTES)
    expect(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk ?? []))).toString()).toBe(text)
  })

  test("read request carries the base64 MIME list", () => {
    expect(osc5522ReadRequest()).toBe(`\x1b]5522;type=read;${b64("text/plain")}${ST}`)
    expect(osc5522ReadRequest("text/plain image/png", "primary")).toBe(
      `\x1b]5522;type=read:loc=primary;${b64("text/plain image/png")}${ST}`,
    )
  })
})

describe("OSC 5522 write replies", () => {
  test("DONE and every error code are read", () => {
    expect(decodeOsc5522WriteReply(frame("type=write:status=DONE")).kind).toBe("done")
    for (const error of ["EIO", "EINVAL", "ENOSYS", "EPERM", "EBUSY", "EFBIG"] as const) {
      const reply = decodeOsc5522WriteReply(frame(`type=write:status=${error}`))
      expect(reply.kind).toBe("error")
      expect(reply.error).toBe(error)
    }
  })

  test("nothing, an unknown status, or a stray payload is not a reply", () => {
    expect(decodeOsc5522WriteReply("").kind).toBe("incomplete")
    expect(decodeOsc5522WriteReply(frame("type=write")).kind).toBe("invalid")
    expect(decodeOsc5522WriteReply(frame("type=write:status=OK")).kind).toBe("invalid")
    expect(decodeOsc5522WriteReply(frame("type=write:status=DONE;abc")).kind).toBe("invalid")
    expect(decodeOsc5522WriteReply(frame("type=read:status=DONE")).kind).toBe("invalid")
    expect(decodeOsc5522WriteReply(frame("type=write:status=DONE") + frame("type=write:status=DONE")).kind).toBe(
      "invalid",
    )
  })
})

describe("OSC 5522 read replies", () => {
  const okData = (text: string) =>
    frame("type=read:status=OK") +
    frame(`type=read:status=DATA:mime=${b64("text/plain")};${b64(text)}`) +
    frame("type=read:status=DONE")

  test("OK, DATA and DONE give the text back", () => {
    const reply = decodeOsc5522ReadReply(okData("terminfo-nonce"))
    expect(reply.kind).toBe("ok")
    expect(reply.text).toBe("terminfo-nonce")
    expect(reply.dataChunks).toBe(1)
  })

  test("DATA chunks concatenate before UTF-8 decoding", () => {
    const bytes = Buffer.from("héllo wörld")
    const split = bytes.length - 1
    const reply = decodeOsc5522ReadReply(
      frame("type=read:status=OK") +
        frame(`type=read:status=DATA:mime=${b64("text/plain")};${bytes.subarray(0, split).toString("base64")}`) +
        frame(`type=read:status=DATA:mime=${b64("text/plain")};${bytes.subarray(split).toString("base64")}`) +
        frame("type=read:status=DONE"),
    )
    expect(reply.kind).toBe("ok")
    expect(reply.text).toBe("héllo wörld")
    expect(reply.dataChunks).toBe(2)
  })

  test("each read error code is reported as itself", () => {
    for (const error of ["ENOSYS", "EPERM", "EBUSY"] as const) {
      const reply = decodeOsc5522ReadReply(frame(`type=read:status=${error}`))
      expect(reply.kind).toBe("error")
      expect(reply.error).toBe(error)
    }
  })

  test("an interrupted read, a bad order, or a bad chunk is not a result", () => {
    expect(decodeOsc5522ReadReply(frame("type=read:status=OK")).kind).toBe("incomplete")
    expect(decodeOsc5522ReadReply(frame("type=read:status=DONE")).kind).toBe("invalid")
    expect(decodeOsc5522ReadReply(frame("type=read:status=DATA:mime=" + b64("text/plain") + ";YQ==")).kind).toBe(
      "invalid",
    )
    expect(decodeOsc5522ReadReply(okData("x") + frame("type=read:status=OK")).kind).toBe("invalid")
    expect(
      decodeOsc5522ReadReply(
        frame("type=read:status=OK") +
          frame(`type=read:status=DATA:mime=${b64("text/plain")};a b`) +
          frame("type=read:status=DONE"),
      ).kind,
    ).toBe("invalid")
  })

  test("another MIME type is counted but not decoded as text", () => {
    const reply = decodeOsc5522ReadReply(
      frame("type=read:status=OK") +
        frame(`type=read:status=DATA:mime=${b64("text/html")};${b64("<b>x</b>")}`) +
        frame("type=read:status=DONE"),
    )
    expect(reply.kind).toBe("ok")
    expect(reply.text).toBeUndefined()
    expect(reply.bytes).toBe(8)
  })
})

describe("OSC 5522 wait patterns", () => {
  test("write and read wait for their closing status", () => {
    expect(OSC5522_WRITE_REPLY_PATTERN.test(frame("type=write:status=DONE"))).toBe(true)
    expect(OSC5522_WRITE_REPLY_PATTERN.test(frame("type=write:status=EINVAL"))).toBe(true)
    expect(OSC5522_WRITE_REPLY_PATTERN.test(frame("type=write"))).toBe(false)
    expect(OSC5522_READ_REPLY_PATTERN.test(frame("type=read:status=DONE"))).toBe(true)
    expect(OSC5522_READ_REPLY_PATTERN.test(frame("type=read:status=EPERM"))).toBe(true)
    expect(OSC5522_READ_REPLY_PATTERN.test(frame("type=read:status=OK"))).toBe(false)
    expect(OSC5522_READ_REPLY_PATTERN.test(frame("type=read:status=DATA:mime=dGV4dC9wbGFpbg==;YQ=="))).toBe(false)
  })
})
