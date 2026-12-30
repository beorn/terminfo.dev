/**
 * @failure Silence counts as "sends no notifications" although the run had changed a notification setting, or the
 *   terminal around a multiplexer never showed one itself (#33333, #34529).
 * @level l0
 * @consumer the notification rows of Linux runs
 * @testonly none
 */
import { expect, test } from "vitest"
import {
  qualifyNotificationDefaults,
  qualifyOuterTerminalRecord,
  readMuxAllowPassthrough,
} from "./notification-defaults.ts"

const ROW = "extensions.notifications"

test.each([
  ["its plain start", { launchLine: "kitty --config NONE" }, "default"],
  ["no start line", {}, "unknown"],
  ["an empty start line", { launchLine: " " }, "unknown"],
  ["a notification setting", { launchLine: "kitty -o notify_on_cmd_finish=always" }, "non-default"],
  ["a bell setting", { launchLine: "xterm -xrm bellIsUrgent:true" }, "non-default"],
  ["tmux as delivered", { launchLine: "tmux", passthrough: { value: "off\n" } }, "default"],
  ["tmux passing commands on", { launchLine: "tmux", passthrough: { value: "on" } }, "non-default"],
  ["tmux that gave no answer", { launchLine: "tmux", passthrough: { reason: "no server" } }, "unknown"],
])("%s", (_, input, state) => {
  expect(qualifyNotificationDefaults(input).state).toBe(state)
})

test("tmux is asked for the window setting first and then for the older one", async () => {
  const asked: string[] = []
  const answers = (window: string, session: string) => async (args: readonly string[]) => {
    asked.push(args.join(" "))
    return args.includes("-w") ? window : session
  }
  expect(await readMuxAllowPassthrough({ run: answers("on\n", "off") })).toEqual({ value: "on" })
  expect(await readMuxAllowPassthrough({ run: answers("", "off\n") })).toEqual({ value: "off" })
  expect(asked).toHaveLength(3)
  const none = await readMuxAllowPassthrough({ run: answers("", "") })
  expect(none).toEqual({ reason: expect.stringContaining("-w -v allow-passthrough returned nothing; ") })
})

const outer = (status?: "supported" | "unsupported") => ({
  record: { id: "kitty", version: "0.51.1", recordRunId: "9b85b93a", statuses: status ? { [ROW]: status } : {} },
})

test("a multiplexer's silence counts only when the terminal around it shows this notification itself", () => {
  const read = (record: unknown) => qualifyOuterTerminalRecord({ record: record as never, probeId: ROW })
  expect(read(outer("supported"))).toEqual({ record: expect.stringContaining("kitty 0.51.1 measures") })
  expect(read(outer("unsupported"))).toEqual({ refusal: expect.stringContaining("reads unsupported") })
  expect(read(outer())).toEqual({ refusal: expect.stringContaining("reads no result") })
  expect(read({ missing: "no file" })).toEqual({ refusal: expect.stringContaining("no file") })
  expect(read(undefined)).toEqual({ refusal: expect.stringContaining("no outer-terminal record") })
})
