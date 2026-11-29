/**
 * @failure Tabby's isolated Windows qualification opens the wrong shell or loses the marker palette.
 * @level l1
 * @consumer The hosted Windows application qualification's private Tabby profile.
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { tabbyQualificationProfile } from "./windows-tabby-profile.ts"

describe("Tabby Windows qualification profile", () => {
  it("opens one private PowerShell stimulus with the Windows marker palette", () => {
    const directory = "C:\\runner temp\\private fixture"
    const powerShell = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
    const scriptPath = `${directory}\\terminal-marker.ps1`
    const runId = "7113e58c35bb66cba958ce1612ae9634"
    const config = tabbyQualificationProfile({ directory, id: runId, scriptPath }, powerShell)

    expect(config).toMatchObject({ enableWelcomeTab: false, recoverTabs: false, enableAutomaticUpdates: false })
    expect(config.terminal.autoOpen).toBe(false)
    expect(config.profiles).toEqual([
      {
        id: config.terminal.profile,
        name: "Terminfo qualification",
        type: "local",
        options: {
          command: powerShell,
          args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
          cwd: directory,
          env: { TERMINFO_RUN_ID: runId, TERMINFO_EDITOR_RUN_DIRECTORY: directory },
        },
      },
    ])
    expect(config.terminal.colorScheme.colors).toHaveLength(16)
    expect(config.terminal.colorScheme.colors[2]).toBe("#188847")
    expect(config.terminal.colorScheme.colors[5]).toBe("#a32354")
  })
})
