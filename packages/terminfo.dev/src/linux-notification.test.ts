/**
 * @failure An empty notification record counts as "this terminal sends none" although it is another recorder's, was
 *   replaced during the run, or no longer takes anything down (#34529).
 * @level l1
 * @consumer the notification rows of Linux runs
 * @testonly none
 */
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { command } from "./capture-core.ts"
import { createNotificationObserver, sendTerminalSideControl } from "./linux-notification.ts"
import { NOTIFICATIONS_NAME, NOTIFY_RECEIPT_SCHEMA } from "./linux-notify-recorder.ts"

vi.mock("./capture-core.ts", () => ({ command: vi.fn() }))

const ADDRESS = "unix:path=/run/terminfo/bus"
const ENVIRONMENT = { DBUS_SESSION_BUS_ADDRESS: ADDRESS, TERM_PROGRAM: "terminal" }
const STAMP = { monotonicMs: 1, wallTime: "2026-12-30T19:00:00.000Z" }
let folder = ""
let recordPath = ""
let receiptPath = ""

const receipt = (change: object = {}) =>
  writeFileSync(
    receiptPath,
    JSON.stringify({
      schema: NOTIFY_RECEIPT_SCHEMA,
      name: NOTIFICATIONS_NAME,
      owned: true,
      address: ADDRESS,
      pid: 4711,
      uniqueName: ":1.2",
      recordPath,
      startedAt: STAMP.wallTime,
      ...change,
    }),
  )
const notification = (text: string, id: number) => ({
  ...STAMP,
  kind: "notify",
  sender: ":1.7",
  appName: "terminal",
  replacesId: 0,
  appIcon: "",
  summary: text,
  body: text,
  actions: [],
  hintKeys: [],
  expireTimeout: -1,
  id,
})
const record = (row: object) => appendFileSync(recordPath, `${JSON.stringify(row)}\n`)

/** The bus answers each control with an id; the recorder writes it down, unless the test says what goes wrong. */
function bus(fault?: "nothing recorded" | "another id" | "another text" | "no id" | "refused") {
  let id = 0
  vi.mocked(command).mockImplementation(async (_file, args) => {
    if (fault === "refused") throw new Error("ServiceUnknown")
    id += 1
    const text = args.findLast((arg) => arg.startsWith("string:terminfo-notify"))!.slice("string:".length)
    if (fault !== "nothing recorded") {
      record(notification(fault === "another text" ? "foreign" : text, fault === "another id" ? id + 40 : id))
    }
    return Buffer.from(fault === "no id" ? "method return\n" : `method return\n   uint32 ${id}\n`)
  })
}
const observer = () => createNotificationObserver({ receiptPath, address: ADDRESS })
const control = (deadlineMs = 60) =>
  sendTerminalSideControl({ address: ADDRESS, recordPath, environment: ENVIRONMENT, deadlineMs })

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "notification-"))
  recordPath = join(folder, "record.jsonl")
  receiptPath = join(folder, "receipt.json")
  writeFileSync(recordPath, "")
  receipt()
})
afterEach(() => {
  rmSync(folder, { recursive: true })
  vi.resetAllMocks()
})

test("only notifications that came after the cursor are read", async () => {
  bus()
  record(notification("before the run", 90))
  const run = await observer()
  const cursor = run.cursor()
  expect(run.readSince(cursor)).toEqual({ entries: [], problems: [] })
  record(notification("from the terminal", 91))
  expect(run.readSince(cursor)).toMatchObject({ entries: [{ body: "from the terminal" }], problems: [] })
})

test.each([
  ["another kind of file", { schema: "another/1" }],
  ["another name on the bus", { name: "org.example.Other" }],
  ["a name it does not own", { owned: false }],
  ["another bus", { address: "unix:path=/run/other" }],
  ["no process", { pid: 1 }],
  ["no connection", { uniqueName: "recorder" }],
  ["no record", { recordPath: "" }],
  ["no start", { startedAt: "never" }],
])("a recorder with %s is refused", async (_, change) => {
  bus()
  receipt(change)
  await expect(observer()).rejects.toThrow("does not identify the owned recorder")
})

test.each(["nothing recorded", "another id", "another text", "no id"] as const)(
  "%s for the first control: the recorder is refused",
  async (fault) => {
    bus(fault)
    await expect(observer()).rejects.toThrow("was not recorded with its returned id")
  },
)

test("a record or recorder that was replaced during the run is refused", async () => {
  bus()
  const run = await observer()
  const kept = readFileSync(recordPath, "utf8")
  writeFileSync(recordPath, "")
  expect(() => run.readSince(0)).toThrow("replaced or truncated")
  writeFileSync(recordPath, kept)
  expect(run.readSince(0).entries).toHaveLength(1)
  receipt({ pid: 4712 })
  expect(() => run.readSince(0)).toThrow("receipt changed")
})

test("a line the recorder could not read, and its own end, are named as problems", async () => {
  bus()
  const run = await observer()
  const cursor = run.cursor()
  record({ ...STAMP, kind: "unparsed", reason: "an unknown type", rawHex: "00", length: 1 })
  record({ ...STAMP, kind: "fatal", reason: "the bus went away" })
  expect(run.readSince(cursor)).toEqual({ entries: [], problems: ["an unknown type", "the bus went away"] })
})

test("the terminal's control goes out with exactly the terminal's own environment and bus", async () => {
  bus()
  expect(await control()).toMatchObject({ id: 1, nonce: expect.stringContaining("terminfo-notify-terminal-control-") })
  const [file, args, , , , environment] = vi.mocked(command).mock.lastCall!
  expect([file, args[0], environment]).toEqual(["dbus-send", `--bus=${ADDRESS}`, ENVIRONMENT])
})

test.each([
  ["nothing recorded", "was not recorded within"],
  ["another id", "was not recorded within"],
  ["another text", "was not recorded within"],
  ["no id", "returned no message id"],
  ["refused", "could not be sent"],
] as const)("%s for the terminal's control: it is refused", async (fault, text) => {
  bus(fault)
  await expect(control()).rejects.toThrow(text)
})
