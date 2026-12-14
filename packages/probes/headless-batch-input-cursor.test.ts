/**
 * @failure A missing key-press route or cursor-style readback becomes PROBE INVALID or decides terminal support.
 * @level l1
 * @consumer The library collector's grades and retained state for CSI u and DECSCUSR.
 */
import { createVtermBackend } from "@termless/vterm"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { expect, test } from "vitest"
import { collectBatch } from "./headless-batch.ts"

function definitions(...ids: string[]) {
  return ids.map((id) => {
    const definition = ALL_PROBES.find((entry) => entry.id === id)
    if (!definition) throw new Error(`Missing probe ${id}`)
    return definition
  })
}

test("CSI u retains the library coverage gap without claiming key behavior", async () => {
  const id = "input.csi-u"
  const batch = await collectBatch(async () => createVtermBackend(), "vterm", definitions(id))
  expect(batch.results).toMatchObject([{ featureId: id, status: "probe-todo", rawReplyRef: id }])
  expect(batch.results[0]?.reason).toContain("key press")
  expect(JSON.parse(batch.rawReplies[id]!)).toEqual({ keyEncoderAvailable: expect.any(Boolean) })
})

test.each([
  [null, "probe-todo"],
  ["block", "unsupported"],
  ["beam", "supported"],
] as const)("cursor style %s grades %s and keeps the readback", async (style, status) => {
  const id = "cursor.shape"
  const batch = await collectBatch(
    async () => {
      const backend = createVtermBackend()
      const read = backend.getCursor.bind(backend)
      backend.getCursor = () => ({ ...read(), style })
      return backend
    },
    "vterm",
    definitions(id),
  )
  expect(batch.results).toMatchObject([{ featureId: id, status, rawReplyRef: id }])
  expect(JSON.parse(batch.rawReplies[id]!)).toEqual({ style })
  if (style === null) expect(batch.results[0]?.reason).toContain("Cursor style readback is unavailable")
})

test("a failed cursor read remains Probe Invalid", async () => {
  const id = "cursor.shape"
  const batch = await collectBatch(
    async () => {
      const backend = createVtermBackend()
      const feed = backend.feed.bind(backend)
      const read = backend.getCursor.bind(backend)
      const decoder = new TextDecoder()
      let requested = false
      backend.feed = (bytes) => {
        if (decoder.decode(bytes) === "\x1b[6 q") requested = true
        feed(bytes)
      }
      backend.getCursor = () => {
        if (requested) throw new Error("cursor adapter read failed")
        return read()
      }
      return backend
    },
    "vterm",
    definitions(id),
  )
  expect(batch.results).toMatchObject([{ featureId: id, status: "probe-invalid" }])
  expect(batch.results[0]?.reason).toContain("cursor adapter read failed")
})
