import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import protobuf from "protobufjs"
import { afterEach, expect, it, vi } from "vitest"
import { WebSocketServer } from "ws"
import { readITermTabTitleState } from "./iterm2-protocol.ts"

const host = vi.hoisted(() => ({ home: "" }))
vi.mock("node:os", async (original) => ({ ...(await original<object>()), homedir: () => host.home }))
vi.mock("node:child_process", async (original) => ({
  ...(await original<object>()),
  spawnSync: () => ({ status: 0, signal: null, stdout: "cookie key\n", stderr: "" }),
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

/** A stand-in for iTerm2's API: one window, one tab, one session, answering over the real Unix socket. */
async function serveApi(variables: Record<string, string>): Promise<string[]> {
  host.home = mkdtempSync(join(tmpdir(), "it2-"))
  const folder = join(host.home, "Library/Application Support/iTerm2/private")
  mkdirSync(folder, { recursive: true })
  const { root } = protobuf.parse(readFileSync(new URL("./iterm2-api.proto", import.meta.url), "utf8"), {
    keepCase: true,
  })
  const client = root.lookupType("iterm2.ClientOriginatedMessage")
  const server = root.lookupType("iterm2.ServerOriginatedMessage")
  const asked: string[] = []
  const http = createServer()
  const sockets = new WebSocketServer({ server: http })
  sockets.on("connection", (socket) => {
    socket.on("message", (data: Buffer) => {
      const request = client.toObject(client.decode(data), { longs: String }) as {
        id: string
        variable_request?: { get: string[] }
      }
      const name = request.variable_request?.get[0]
      if (name !== undefined) asked.push(name)
      const reply =
        name === undefined
          ? {
              list_sessions_response: {
                windows: [{ tabs: [{ root: { links: [{ session: { unique_identifier: "s1" } }] } }] }],
              },
            }
          : { variable_response: { status: 0, values: [variables[name] ?? "null"] } }
      socket.send(server.encode(server.fromObject({ id: request.id, ...reply })).finish())
    })
  })
  await new Promise<void>((resolve) => http.listen(join(folder, "socket"), resolve))
  cleanups.push(() => {
    for (const socket of sockets.clients) socket.terminate()
    http.close()
    rmSync(host.home, { recursive: true, force: true })
  })
  return asked
}

// The reader asked for five variables at once on a connection that keeps one open question, so four replies were
// lost, their failures hidden, and the whole read ran into its deadline (iTerm2 3.7.10, run 52937566249).
it("reads every title variable of the owned tab over the real connection", async () => {
  const asked = await serveApi({
    tty: '"/dev/ttys001"',
    "tab.title": '"title-A"',
    presentationName: '"title-A"',
    autoName: '"bun"',
    terminalWindowName: '"title-A"',
  })
  await expect(readITermTabTitleState({ tty: "/dev/ttys001", deadlineMs: 2_000 })).resolves.toEqual({
    windowCount: 1,
    tabCount: 1,
    tabTitle: "title-A",
    presentationName: "title-A",
    autoName: "bun",
    terminalIconName: null,
    terminalWindowName: "title-A",
  })
  expect(asked).toEqual([
    "tty",
    "tab.title",
    "presentationName",
    "autoName",
    "terminalIconName",
    "terminalWindowName",
    "tty",
  ])
})

it("names a variable iTerm2 can't give instead of reading it as absent", async () => {
  await serveApi({ tty: '"/dev/ttys001"', "tab.title": "not json" })
  await expect(readITermTabTitleState({ tty: "/dev/ttys001", deadlineMs: 2_000 })).rejects.toThrow(/JSON/)
})
