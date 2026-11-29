export function tabbyQualificationProfile(
  run: { directory: string; id: string; scriptPath: string },
  powerShell: string,
) {
  const profileId = "local:custom:terminfo-qualification"
  return {
    version: 8,
    enableWelcomeTab: false,
    enableAnalytics: false,
    enableAutomaticUpdates: false,
    recoverTabs: false,
    terminal: {
      autoOpen: false,
      windowsRefreshEnvironment: false,
      profile: profileId,
      frontend: "xterm",
      colorScheme: {
        name: "Terminfo qualification",
        foreground: "#cacaca",
        background: "#171717",
        cursor: "#bbbbbb",
        colors: [
          "#000000",
          "#ff615a",
          "#188847",
          "#ebd99c",
          "#5da9f6",
          "#a32354",
          "#82fff7",
          "#dedacf",
          "#313131",
          "#f58c80",
          "#ddf88f",
          "#eee5b2",
          "#a5c7ff",
          "#ddaaff",
          "#b7fff9",
          "#ffffff",
        ],
      },
    },
    profiles: [
      {
        id: profileId,
        name: "Terminfo qualification",
        type: "local",
        options: {
          command: powerShell,
          args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", run.scriptPath],
          cwd: run.directory,
          env: { TERMINFO_RUN_ID: run.id, TERMINFO_EDITOR_RUN_DIRECTORY: run.directory },
        },
      },
    ],
  }
}
