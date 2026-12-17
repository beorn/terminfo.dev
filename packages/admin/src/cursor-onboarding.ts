/**
 * Cursor's first-run onboarding and two notification toasts cover the probe terminal, and only part of
 * that is reachable through documented settings:
 *
 * - Onboarding: Cursor 3.25.9 ships a hidden argv flag, `--skip-onboarding`, and its onboarding
 *   contribution returns before rendering when it is set.
 * - "New update available": the upstream `update.mode` setting; Cursor's own update service resolves
 *   it and is Disabled under "none" before any check, so the toast's "ready" state never arrives.
 * - "Want to launch Cursor from the command line?": no setting. The prompt reads `cmdLineHookState`
 *   from Cursor's application storage, and its "Never show again" button records `ignored`. The launch
 *   seeds that record before Cursor starts.
 *
 * Each of these is a Cursor implementation detail, so every launch first proves the installed bundle
 * still carries it.
 */

import { mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

/** Each launch proves the installed bundle still ships every quirk below before Cursor runs; a
 * `byVersion` pin names one substring per measured Cursor version and refuses any version it does
 * not list. Paths are relative to the app bundle; `because` names what the launch relies on. */
type CursorBundlePin =
  | { readonly file: string; readonly substring: string; readonly because: string }
  | { readonly file: string; readonly byVersion: Readonly<Record<string, string>>; readonly because: string }

export const CURSOR_BUNDLE_PINS: readonly CursorBundlePin[] = [
  // The main process argv schema accepts the flag, so it reaches the window's environment.
  {
    file: "Contents/Resources/app/out/main.js",
    substring: '"skip-onboarding":{type:"boolean"}',
    because: "--skip-onboarding may not skip onboarding",
  },
  // The workbench environment service exposes it as `skipOnboarding`.
  {
    file: "Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js",
    substring: 'get skipOnboarding(){return!!this.args["skip-onboarding"]}',
    because: "--skip-onboarding may not skip onboarding",
  },
  // maybeOnboard() returns before renderPopupBar() when it is set.
  {
    file: "Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js",
    substring: "this._nativeWorkbenchEnvironmentService.isGlass||this.environmentService.skipOnboarding||",
    because: "--skip-onboarding may not skip onboarding",
  },
  // The update service's initialize() sets Disabled when this returns no quality, before any check;
  // the update toast is shown only from the "ready" state.
  {
    file: "Contents/Resources/app/out/main.js",
    substring: 'getProductQualityForUpdateMode(e){return e==="none"?void 0:this.productService.quality}',
    because: 'update.mode "none" may not stop the update toast',
  },
  // Cursor's own reader of application storage names <user-data-dir>/User/globalStorage/state.vscdb.
  {
    file: "Contents/Resources/app/out/main.js",
    byVersion: {
      "Cursor 3.32.4":
        'getGlobalStoragePath(){return he(this.environmentMainService.userDataPath,"User","globalStorage","state.vscdb")}',
      "Cursor 3.34.23":
        'getGlobalStoragePath(){return ue(this.environmentMainService.userDataPath,"User","globalStorage","state.vscdb")}',
      "Cursor 3.35.4":
        'getGlobalStoragePath(){return ge(this.environmentMainService.userDataPath,"User","globalStorage","state.vscdb")}',
    },
    because: "the seeded application storage may not reach the command-line toast",
  },
  // The application-user record is stored under this key...
  {
    file: "Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js",
    byVersion: {
      "Cursor 3.32.4":
        'VF="src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser"',
      "Cursor 3.34.23":
        'TF="src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser"',
      "Cursor 3.35.4":
        'FF="src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser"',
    },
    because: "the seeded application storage may not reach the command-line toast",
  },
  // ...in application scope (-1)...
  {
    file: "Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js",
    byVersion: {
      "Cursor 3.32.4":
        "[this.applicationUserPersistentStorage,this._setApplicationUserPersistentStorage]=this.loadPersistentStorage(-1,0,VF,",
      "Cursor 3.34.23":
        "[this.applicationUserPersistentStorage,this._setApplicationUserPersistentStorage]=this.loadPersistentStorage(-1,0,TF,",
      "Cursor 3.35.4":
        "[this.applicationUserPersistentStorage,this._setApplicationUserPersistentStorage]=this.loadPersistentStorage(-1,0,FF,",
    },
    because: "the seeded application storage may not reach the command-line toast",
  },
  // ...and the command-line prompt reads cmdLineHookState from it and is skipped when it is ignored.
  // 3.35.4 renames this local from g (3.32.4/3.34.23) to f; measured directly from Grok Build
  // 3.35.4's workbench.desktop.main.js (pkg sha256 15e38dc1…, commit 0f20f0917e) after the first
  // hosted run refused the stale `g` at 3.35.4 (run 50121678314).
  {
    file: "Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js",
    byVersion: {
      "Cursor 3.32.4": "g=this.reactiveStorageService.applicationUserPersistentStorage.cmdLineHookState",
      "Cursor 3.34.23": "g=this.reactiveStorageService.applicationUserPersistentStorage.cmdLineHookState",
      "Cursor 3.35.4": "f=this.reactiveStorageService.applicationUserPersistentStorage.cmdLineHookState",
    },
    because: "the seeded cmdLineHookState may not stop the command-line toast",
  },
  {
    file: "Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js",
    byVersion: {
      "Cursor 3.32.4": "!this.nativeWorkbenchEnvironmentService.isGlass&&!g.ignored&&g.timesShown<2",
      "Cursor 3.34.23": "!this.nativeWorkbenchEnvironmentService.isGlass&&!g.ignored&&g.timesShown<2",
      "Cursor 3.35.4": "!this.nativeWorkbenchEnvironmentService.isGlass&&!f.ignored&&f.timesShown<2",
    },
    because: "the seeded cmdLineHookState may not stop the command-line toast",
  },
] as const

/** Cursor's application-scope storage key for its application-user reactive storage record. */
export const CURSOR_APPLICATION_USER_STORAGE_KEY =
  "src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser"

function cursorVersion(appPath: string): string {
  const plist = join(appPath, "Contents", "Info.plist")
  let text: string
  try {
    text = readFileSync(plist, "utf8")
  } catch (cause) {
    return `Cursor version unreadable from ${plist} (${cause instanceof Error ? cause.message : String(cause)})`
  }
  const version = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(text)?.[1]
  return version === undefined
    ? `Cursor version unreadable from ${plist} (no XML CFBundleShortVersionString)`
    : `Cursor ${version}`
}

/** Throw unless the Cursor app at `appPath` still ships every pinned launch quirk. */
export function assertCursorBundlePinsShipped(appPath: string): void {
  const version = cursorVersion(appPath)
  const contents = new Map<string, string>()
  for (const pin of CURSOR_BUNDLE_PINS) {
    const substring = "byVersion" in pin ? pin.byVersion[version] : pin.substring
    if (substring === undefined) {
      throw new Error(`${version} is not measured: no pin for ${pin.file}`)
    }
    const path = join(appPath, pin.file)
    let text = contents.get(path)
    if (text === undefined) {
      try {
        text = readFileSync(path, "utf8")
      } catch (cause) {
        throw new Error(
          `${version}: cannot read ${path} to confirm the expected substring ${substring}, without which ${pin.because}; refusing to launch Cursor into a covered terminal`,
          { cause },
        )
      }
      contents.set(path, text)
    }
    if (!text.includes(substring)) {
      throw new Error(
        `${version}: ${path} no longer contains ${substring}, so ${pin.because}; re-measure the bundle and update CURSOR_BUNDLE_PINS before launching Cursor`,
      )
    }
  }
}

/** Record Cursor's command-line prompt as dismissed ("Never show again") in a fresh user-data-dir's
 * application storage. `<userDataDir>/User` must exist; `User/globalStorage` must not. */
export function dismissCursorCommandLinePrompt(userDataDir: string): void {
  const directory = join(userDataDir, "User", "globalStorage")
  mkdirSync(directory, { mode: 0o700 })
  const database = new DatabaseSync(join(directory, "state.vscdb"))
  try {
    // Cursor's own schema; its CREATE TABLE IF NOT EXISTS leaves this table in place.
    database.exec("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)")
    // Cursor fills every other application-user field from its defaults when it loads this record.
    database
      .prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)")
      .run(CURSOR_APPLICATION_USER_STORAGE_KEY, JSON.stringify({ cmdLineHookState: { ignored: true, timesShown: 0 } }))
  } finally {
    database.close()
  }
}
