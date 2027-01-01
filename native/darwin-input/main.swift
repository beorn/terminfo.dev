// The macOS input mechanism for terminfo's collector (#33574).
//
// Build (the collector compiles it from this source at run time; nothing is committed as a binary):
//   swiftc -O -o "<the run's capture directory>/darwin-input-helper" native/darwin-input/main.swift
//
// THIS FILE WRITES NO TCC ROW, CALLS NO SUDO, AND INSTALLS NOTHING. The one row written for it anywhere is written
// by the collector itself, in packages/terminfo.dev/src/darwin-input.ts (grantHostedAccessibility), and only on a
// GitHub-hosted Mac: a single kTCCServiceAccessibility row naming this binary by its path and its designated
// requirement -- the ad-hoc signature's cdhash, under identifier dev.terminfo.owned-input-helper -- into that
// runner's system TCC database and then its user one, by the collector that compiled it, in the job's own process,
// gone when the runner is discarded (@cto 54644834, #30723). Accessibility is a system-domain
// service, so the system database is the one tccd answers from; the user copy is written too and neither outlives
// the job. The other macOS arms read AXIsProcessTrusted=true from rows the runner image seeds for the hosted agent,
// whose matched identity is UNKNOWN. This helper only reports what it observes (`access` prints Accessibility,
// event posting and event listening as three separate readings) and refuses by name when the grant is missing.
// NEVER run a TCC write from this file, and never write such a row on a Codimac or on any machine we keep.
//
// Keys are posted to the measured app's pid only (CGEvent.postToPid), never to the HID or session
// tap. What each key post proves, in the same call and immediately before the post: the process (the
// app is frontmost), the window (the run's own window is the app's front layer-0 window AND its key
// window) and, when a tab tty is given, the selected tab (Terminal's selected tab of that window has
// the run's own tty, read by Apple events to Terminal). A key can still reach whatever that tab runs;
// nothing here proves more than those three facts at post time (@cto 75732b9d,
// 60e39dfc, 33587: an owned Mac's console has other people's apps open). Mouse and wheel events go through
// the HID tap, which lands by screen position, so every mouse verb now NAMES the pid and window and
// proves that window is still this pid's, that the point is inside its re-read frame, AND that the
// topmost window at that point is that same window — every other app's window, menu, banner and the
// Dock included — in the same call as the post (@cto cbc34e67, 1ca329e6). Every posting verb also
// holds one exclusive lock for the length of its own
// invocation, so two runs cannot interleave a proof with someone else's focus change. A posting the app
// ignores is not detectable here: the collector installs this helper only after one injected key comes
// back through the app's own TTY.

import AppKit
import CoreAudio
import CoreGraphics
import CoreMedia
import CoreText
import CoreVideo
import CryptoKit
import Darwin
import ApplicationServices
import Foundation
import ScreenCaptureKit
import Security

var onFailCleanup: (() -> Void)? = nil

func fail(_ message: String) -> Never {
    onFailCleanup?()
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(2)
}

func out(_ text: String) {
    print(text)
}

func processId(_ raw: String) -> pid_t {
    guard let value = Int32(raw), value > 1 else {
        fail("not a process id: \(raw)")
    }
    return pid_t(value)
}

func trusted() -> Bool {
    return AXIsProcessTrusted()
}

func requireTrust() {
    if !trusted() {
        fail("accessibility grant absent: AXIsProcessTrusted=false for this helper (\(CommandLine.arguments[0])); " +
            "the measurement job writes one kTCCServiceAccessibility row for this binary on the runner it rents, " +
            "and this helper never writes one (#30723)")
    }
}

struct Keysym {
    let keyCode: CGKeyCode
    let flags: CGEventFlags
    let unicode: [UniChar]
}

/// The device-independent mask and the left-key side bit each modifier posts with. macOS names the side in
/// the device-dependent bits of the event flags and every real keyboard sets one; an event carrying only the
/// device-independent mask reads as a modifier held on no key at all. iTerm2 takes control for its CSI u
/// report from .leftControl/.rightControl and inserts nothing when neither is set (iTermModernKeyMapper.swift,
/// CookedModifierFlags.from), while its modifyOtherKeys path reads the device-independent .control - which is
/// why #30723's run L saw Ctrl in modifyOtherKeys and no Ctrl in the Kitty protocol from one posted event.
/// The side bits are NX_DEVICELCTLKEYMASK, NX_DEVICELSHIFTKEYMASK, NX_DEVICELALTKEYMASK and
/// NX_DEVICELCMDKEYMASK, spelled as values because the headers that name them are not in Swift's AppKit.
let modifierMasks: [String: (mask: CGEventFlags, leftSide: UInt64)] = [
    "ctrl": (.maskControl, 0x0001), "control": (.maskControl, 0x0001),
    "shift": (.maskShift, 0x0002),
    "alt": (.maskAlternate, 0x0020), "meta": (.maskAlternate, 0x0020),
    "super": (.maskCommand, 0x0008), "cmd": (.maskCommand, 0x0008),
]

let namedKeys: [String: CGKeyCode] = [
    "Return": 36, "Tab": 48, "Space": 49, "Escape": 53, "BackSpace": 51, "Delete": 117,
    "Up": 126, "Down": 125, "Left": 123, "Right": 124,
    "Home": 115, "End": 119, "Page_Up": 116, "Page_Down": 121, "Prior": 116, "Next": 121,
    "KP_Add": 69, "KP_Subtract": 78, "KP_Multiply": 67, "KP_Divide": 75, "KP_Enter": 76,
]

/// X keysym names for printable characters that the probes post by name (tmux copy mode sends
/// bracketleft); each posts its character through the printable route below.
let namedCharacters: [String: String] = ["bracketleft": "[", "bracketright": "]"]

/// The ANSI virtual keycode each printable character is posted with, so a key that names a letter
/// reaches an app that reads keycodes as that letter rather than as the A key (#44175: keycode 0
/// carried every character, and Warp and Alacritty read 97 for Ctrl+I and for its release).
let characterKeyCodes: [Character: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26,
    "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
    "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45,
    "m": 46, ".": 47, "`": 50,
]
// CGEventPostToPid queues the event on the helper's own connection; exiting at once drops it (#30723).
// Measured on an owned Mac 2026-12-12, reader on the tab's own tty with the helper proofs green: a bare post
// delivered 0 of 8, the same helper with only this settle delivered 2 of 2, and the hosted observe path
// (which waits for its tap) 4 of 4. A settle that is ever too short surfaces as the self-test's refusal,
// never as silence.
let postSettleSeconds: TimeInterval = 0.3

func keysym(_ text: String) -> Keysym {
    var flags: CGEventFlags = []
    var name = text
    var modifiers: [String] = []
    while let plus = name.firstIndex(of: "+"), plus != name.startIndex {
        modifiers.append(String(name[name.startIndex..<plus]).lowercased())
        name = String(name[name.index(after: plus)...])
    }
    for modifier in modifiers {
        guard let named = modifierMasks[modifier] else { fail("unknown modifier in keysym \(text): \(modifier)") }
        flags.insert(named.mask)
        flags.insert(CGEventFlags(rawValue: named.leftSide))
    }
    if let keyCode = namedKeys[name] {
        let numericPad: CGEventFlags = name.hasPrefix("KP_") ? .maskNumericPad : []
        return Keysym(keyCode: keyCode, flags: flags.union(numericPad), unicode: [])
    }
    if let character = namedCharacters[name] { name = character }
    // "code:<n>" posts virtual keycode n with NO unicode payload. The plain-character form below
    // posts virtual keycode 0 WITH one, so the two routes are separable: an app that takes the
    // keycode route and drops the unicode one is a different defect from an app that takes neither.
    if name.hasPrefix("code:") {
        guard let keyCode = UInt16(name.dropFirst("code:".count)), keyCode > 0 else {
            fail("code: takes a positive virtual keycode, as in code:6 for the ANSI z key; got \(text)")
        }
        return Keysym(keyCode: CGKeyCode(keyCode), flags: flags, unicode: [])
    }
    let scalars = Array(name.unicodeScalars)
    guard scalars.count == 1, let scalar = scalars.first else {
        fail("unknown keysym \(text): expected one printable character, a named key, or ctrl+/shift+ modifiers")
    }
    // A printable character carries its own unicode payload, so the posting does not depend on the
    // runner's keyboard layout, and its own keycode, so the keycode route carries the character too.
    let lowered = String(scalar).lowercased()
    let mapped = lowered.count == 1 ? characterKeyCodes[Character(lowered)] : nil
    // A modifier changes what the key means, so the plain character must not ride along with it: a real
    // Ctrl+E is keycode e with control held and no "e" text, and an app that posts the text it is given
    // then sends "e" instead of 0x05. Alacritty 0.17 and Kitty, measured 2026-12-24: the modified presses
    // move to what the same press gives with the key code only, and the plain ones do not (#44175). Only a
    // character that has a keycode of its own can drop its text; one the map does not name has only the
    // text route and keeps it.
    let unicode = mapped != nil && !flags.isEmpty ? [] : Array(String(scalar).utf16)
    return Keysym(keyCode: mapped ?? 0, flags: flags, unicode: unicode)
}

func currentPointer() -> CGPoint {
    guard let event = CGEvent(source: nil) else {
        fail("the WindowServer returned no event source for the pointer location")
    }
    return event.location
}

/// The element behind an accessibility attribute, or nil when the attribute is not an element.
func axElement(_ raw: CFTypeRef?) -> AXUIElement? {
    guard let raw, CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
    return unsafeBitCast(raw, to: AXUIElement.self)
}

func axValue(_ raw: CFTypeRef?) -> AXValue? {
    guard let raw, CFGetTypeID(raw) == AXValueGetTypeID() else { return nil }
    return unsafeBitCast(raw, to: AXValue.self)
}

/// The window the accessibility layer says holds keyboard focus for this pid. The WindowServer's
/// frontmost application is NOT this: an app can be frontmost with a different window focused, and a
/// posting then lands in a window the run never launched (#33574, run 43106790420).
func focusedWindowFrame(_ pid: pid_t) -> CGRect? {
    let application = AXUIElementCreateApplication(pid)
    var raw: CFTypeRef?
    guard AXUIElementCopyAttributeValue(application, kAXFocusedWindowAttribute as CFString, &raw) == .success,
          let window = axElement(raw) else { return nil }
    return elementFrame(window)
}

func elementFrame(_ window: AXUIElement) -> CGRect? {
    var positionRaw: CFTypeRef?
    var sizeRaw: CFTypeRef?
    guard AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &positionRaw) == .success,
          AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &sizeRaw) == .success,
          let position = axValue(positionRaw), let size = axValue(sizeRaw) else { return nil }
    var point = CGPoint.zero
    var extent = CGSize.zero
    guard AXValueGetValue(position, .cgPoint, &point), AXValueGetValue(size, .cgSize, &extent) else { return nil }
    return CGRect(origin: point, size: extent)
}

/// The window the accessibility layer finds at `point`, in screen coordinates: its owner and its frame.
func accessibleWindow(at point: CGPoint) -> (pid: pid_t, frame: CGRect)? {
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(
            AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &found) == .success,
          let found else { return nil }
    var owner: pid_t = 0
    guard AXUIElementGetPid(found, &owner) == .success else { return nil }
    var raw: CFTypeRef?
    let named = AXUIElementCopyAttributeValue(found, kAXWindowAttribute as CFString, &raw) == .success
    guard let frame = elementFrame((named ? axElement(raw) : nil) ?? found) else { return nil }
    return (owner, frame)
}

func describe(_ rect: CGRect) -> String {
    return "\(Int(rect.origin.x)),\(Int(rect.origin.y)) \(Int(rect.width))x\(Int(rect.height))"
}

/// Make the run's own window the app's key window: raise the accessibility window whose frame is
/// the owned window's frame and make it main. `activate` alone leaves whichever window the app
/// last raised in front — a witness window launched after the owned one stays key, and every post
/// then refuses (runs a3880434, 68aea634). The caller proves the raise with requireKeyWindow.
func raiseOwnedWindow(_ pid: pid_t, _ target: Int) {
    let window = ownedElement(pid, target)
    AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
    AXUIElementPerformAction(window, kAXRaiseAction as CFString)
}

/// The run's own window in the accessibility layer, found by its frame.
func ownedElement(_ pid: pid_t, _ target: Int) -> AXUIElement {
    let targetFrame = requireOwnedWindow(pid, target).frame
    let application = AXUIElementCreateApplication(pid)
    var raw: CFTypeRef?
    guard AXUIElementCopyAttributeValue(application, kAXWindowsAttribute as CFString, &raw) == .success,
          let windows = raw as? [AXUIElement] else {
        fail("the accessibility layer named no windows for pid \(pid), so the run's own window \(target) cannot be raised or resized")
    }
    for window in windows {
        if let frame = elementFrame(window), sameWindow(frame, targetFrame) { return window }
    }
    fail("no accessibility window of pid \(pid) matches the run's own window \(target) at \(describe(targetFrame)), so it cannot be raised or resized")
}

/// Same window, by geometry: one point of slack absorbs rounding between the two APIs, and a
/// different window the app placed on the same rectangle is accepted, which the front-window check
/// above has already excluded for the launch window.
func sameWindow(_ left: CGRect, _ right: CGRect) -> Bool {
    let tolerance = 1.0
    return abs(left.origin.x - right.origin.x) <= tolerance && abs(left.origin.y - right.origin.y) <= tolerance &&
        abs(left.width - right.width) <= tolerance && abs(left.height - right.height) <= tolerance
}

func postKey(_ keysym: Keysym, to pid: pid_t, token: Int64? = nil) {
    guard let source = CGEventSource(stateID: .hidSystemState) else {
        fail("the WindowServer returned no HID event source")
    }
    for downState in [true, false] {
        guard let event = CGEvent(keyboardEventSource: source, virtualKey: keysym.keyCode, keyDown: downState) else {
            fail("CGEventCreateKeyboardEvent returned nil")
        }
        event.flags = keysym.flags
        if let token { event.setIntegerValueField(.eventSourceUserData, value: token) }
        if !keysym.unicode.isEmpty {
            keysym.unicode.withUnsafeBufferPointer { buffer in
                event.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress!)
            }
        }
        event.postToPid(pid)
    }
}

/// A per-call passive observer, not an input route. Never retains unrelated keyboard data.
/// A receipt at one PID cannot qualify a different PID's silent tap (#30723, CTO round 2).
final class PassiveKeyTap {
    let token: Int64
    let code: CGKeyCode
    var down = false
    var up = false
    var disabled = false
    var tap: CFMachPort?
    var source: CFRunLoopSource?

    init(pid: pid_t, code: CGKeyCode) {
        self.token = Int64.random(in: 1...Int64.max)
        self.code = code
        guard CGPreflightListenEventAccess() else { return }
        let mask = (CGEventMask(1) << CGEventType.keyDown.rawValue) |
            (CGEventMask(1) << CGEventType.keyUp.rawValue)
        tap = CGEvent.tapCreateForPid(pid: pid, place: .headInsertEventTap, options: .listenOnly,
            eventsOfInterest: mask, callback: { _, type, event, context in
                if let context {
                    let observer = Unmanaged<PassiveKeyTap>.fromOpaque(context).takeUnretainedValue()
                    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                        observer.disabled = true // No re-enable or retry inside a collection.
                    } else if event.getIntegerValueField(.eventSourceUserData) == observer.token &&
                        event.getIntegerValueField(.keyboardEventKeycode) == Int64(observer.code) {
                        if type == .keyDown { observer.down = true }
                        if type == .keyUp { observer.up = true }
                    }
                }
                return Unmanaged.passUnretained(event)
            }, userInfo: Unmanaged.passUnretained(self).toOpaque())
        guard let tap else { return }
        guard let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0) else {
            CFMachPortInvalidate(tap)
            self.tap = nil
            return
        }
        self.source = source
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .defaultMode)
        CGEvent.tapEnable(tap: tap, enable: true)
    }

    var result: String {
        guard let tap else { return "unavailable" }
        if disabled || !CGEvent.tapIsEnabled(tap: tap) { return "disabled" }
        return down && up ? "observed" : "unqualified"
    }

    deinit {
        if let source { CFRunLoopRemoveSource(CFRunLoopGetCurrent(), source, .defaultMode) }
        if let tap { CFMachPortInvalidate(tap) }
    }
}

/// Independent receiving evidence in the helper's own temporary window, never the terminal's TTY.
@MainActor final class InputControlView: NSView {
    let token: Int64
    let code: CGKeyCode
    var down = false
    var up = false
    init(token: Int64, code: CGKeyCode) {
        self.token = token
        self.code = code
        super.init(frame: NSRect(x: 0, y: 0, width: 160, height: 80))
    }
    required init?(coder: NSCoder) { fatalError("InputControlView is created programmatically") }
    override var acceptsFirstResponder: Bool { true }
    override func keyDown(with event: NSEvent) {
        if event.cgEvent?.getIntegerValueField(.eventSourceUserData) == token && event.keyCode == code { down = true }
    }
    override func keyUp(with event: NSEvent) {
        if event.cgEvent?.getIntegerValueField(.eventSourceUserData) == token && event.keyCode == code { up = true }
    }
}

/// Both observers have finite lifetimes. AppKit dispatch is only for our receiver, not a second capture system.
@MainActor
func observeUntil(_ complete: @MainActor () -> Bool, receiver: NSApplication? = nil) {
    let deadline = ProcessInfo.processInfo.systemUptime + 0.3
    while !complete() && ProcessInfo.processInfo.systemUptime < deadline {
        CFRunLoopRunInMode(.defaultMode, 0.01, true)
        if let receiver, let event = receiver.nextEvent(matching: .any, until: .distantPast,
            inMode: .default, dequeue: true) {
            receiver.sendEvent(event)
        }
    }
}

@MainActor
func receiverControl(returnTo pid: pid_t) -> [String: Any] {
    let application = NSApplication.shared
    application.setActivationPolicy(.accessory)
    application.finishLaunching()
    let controlKey = keysym("z")
    let observer = PassiveKeyTap(pid: getpid(), code: controlKey.keyCode)
    let view = InputControlView(token: observer.token, code: controlKey.keyCode)
    let window = NSWindow(contentRect: view.frame, styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.title = "terminfo input control"
    window.contentView = view
    defer {
        window.close()
        activate(pid) // The target's window/tab proof is re-read AFTER this focus change.
    }
    window.makeKeyAndOrderFront(nil)
    application.activate(ignoringOtherApps: true)
    let responder = window.makeFirstResponder(view)
    observeUntil({ application.isActive && window.isKeyWindow }, receiver: application)
    if responder && application.isActive && window.isKeyWindow {
        postKey(controlKey, to: getpid(), token: observer.token)
        observeUntil({ observer.down && observer.up && view.down && view.up }, receiver: application)
    }
    return ["tap": observer.result, "received": view.down && view.up]
}

func mouseEvent(_ type: CGEventType, at point: CGPoint) -> CGEvent {
    guard let source = CGEventSource(stateID: .hidSystemState) else {
        fail("the WindowServer returned no HID event source")
    }
    guard let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left) else {
        fail("CGEventCreateMouseEvent returned nil")
    }
    return event
}

func postMouse(_ type: CGEventType, at point: CGPoint) {
    mouseEvent(type, at: point).post(tap: .cghidEventTap)
}

/// Device-independent Command mask plus the left-Command side bit (NX_DEVICELCMDKEYMASK = 0x0008).
let cmdClickFlags: CGEventFlags = [.maskCommand, CGEventFlags(rawValue: 0x0008)]

/// Read one newline-terminated control line from stdin within `timeoutMs` (used by `cmd-click --hold-for-shot`).
func readControlLine(timeoutMs: Int32) -> String? {
    var buffer: [UInt8] = []
    let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000.0)
    while true {
        let remainingMs = Int32(max(0, Int(deadline.timeIntervalSinceNow * 1000.0)))
        if remainingMs <= 0 { return nil }
        var pfd = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
        let ready = Darwin.poll(&pfd, 1, remainingMs)
        if ready < 0 {
            if errno == EINTR { continue }
            return nil
        }
        if ready == 0 { return nil }
        var byte: UInt8 = 0
        let count = Darwin.read(STDIN_FILENO, &byte, 1)
        if count < 0 {
            if errno == EINTR { continue }
            return nil
        }
        if count == 0 {
            return buffer.isEmpty ? nil : String(bytes: buffer, encoding: .utf8)
        }
        if byte == 0x0a {
            return String(bytes: buffer, encoding: .utf8)
        }
        if byte != 0x0d {
            buffer.append(byte)
        }
    }
}

/// Post a Cmd+click (clickCount=1) or Cmd+double-click (clickCount=2, Apple Terminal User Guide) at `point`,
/// holding Left Command across a human-paced hover (Cmd down, 80 ms, a move onto the word from two rows away, 200 ms)
/// and optional pre-press hover capture handshake, always releasing Command on exit or failure (#34529 Piece 28).
func postCmdClick(
    at point: CGPoint,
    from hoverFrom: CGPoint,
    clickCount: Int,
    beforePress: (() -> Bool)? = nil
) -> Bool {
    guard let source = CGEventSource(stateID: .hidSystemState) else {
        fail("the WindowServer returned no HID event source")
    }
    let leftCommandKeyCode: CGKeyCode = 55
    let postFlags = { (flags: CGEventFlags) in
        guard let ev = CGEvent(keyboardEventSource: source, virtualKey: leftCommandKeyCode, keyDown: !flags.isEmpty) else {
            fail("CGEventCreateKeyboardEvent returned nil for Command modifier")
        }
        ev.type = .flagsChanged
        ev.flags = flags
        ev.post(tap: .cghidEventTap)
    }
    // The pointer waits two rows away before Command goes down, so the hover move comes onto the word from another row.
    postMouse(.mouseMoved, at: hoverFrom)
    Thread.sleep(forTimeInterval: 0.02)

    var cmdHeld = false
    let releaseCmd = {
        if cmdHeld {
            cmdHeld = false
            onFailCleanup = nil
            postFlags([])
        }
    }
    postFlags(cmdClickFlags)
    cmdHeld = true
    onFailCleanup = releaseCmd
    defer { releaseCmd() }

    // Cmd down -> 80 ms -> smooth move from two rows away onto the word -> 200 ms hover settle (#34529 Piece 28).
    Thread.sleep(forTimeInterval: 0.08)
    let hoverSteps = 4
    for step in 1...hoverSteps {
        let fraction = Double(step) / Double(hoverSteps)
        let pos = CGPoint(
            x: hoverFrom.x + (point.x - hoverFrom.x) * fraction,
            y: hoverFrom.y + (point.y - hoverFrom.y) * fraction
        )
        let move = mouseEvent(.mouseMoved, at: pos)
        move.flags = cmdClickFlags
        move.post(tap: .cghidEventTap)
        if step < hoverSteps { Thread.sleep(forTimeInterval: 0.005) }
    }
    Thread.sleep(forTimeInterval: 0.20)

    if let beforePress, !beforePress() {
        return false
    }

    for clickState in 1...clickCount {
        let down = mouseEvent(.leftMouseDown, at: point)
        down.flags = cmdClickFlags
        down.setIntegerValueField(.mouseEventClickState, value: Int64(clickState))
        let up = mouseEvent(.leftMouseUp, at: point)
        up.flags = cmdClickFlags
        up.setIntegerValueField(.mouseEventClickState, value: Int64(clickState))
        down.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.02)
        up.post(tap: .cghidEventTap)
        if clickState < clickCount { Thread.sleep(forTimeInterval: 0.05) }
    }
    return true
}

/// Post a plain left triple-click (no modifiers) at `point` with explicit click-state 1, 2, 3 so AppKit delivers
/// `clickCount == 3` and Ghostty/cmux's `SelectionGesture` runs `.line` selection (#34529 Piece 18).
func postTripleClick(at point: CGPoint) {
    for clickState in 1...3 {
        let down = mouseEvent(.leftMouseDown, at: point)
        down.flags = []
        down.setIntegerValueField(.mouseEventClickState, value: Int64(clickState))
        let up = mouseEvent(.leftMouseUp, at: point)
        up.flags = []
        up.setIntegerValueField(.mouseEventClickState, value: Int64(clickState))
        down.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.02)
        up.post(tap: .cghidEventTap)
        if clickState < 3 { Thread.sleep(forTimeInterval: 0.05) }
    }
}

/// Read-only Accessibility inspection of minimized window Dock tiles (com.apple.dock).
/// NEVER presses or invokes any action on the Dock (#34529 Piece 14 Condition 1).
func readDockMinimizedTitles() -> (readable: Bool, titles: [String]) {
    guard let dockApp = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first else {
        return (false, [])
    }
    let dock = AXUIElementCreateApplication(dockApp.processIdentifier)
    var childrenRaw: CFTypeRef?
    guard AXUIElementCopyAttributeValue(dock, kAXChildrenAttribute as CFString, &childrenRaw) == .success,
          let lists = childrenRaw as? [AXUIElement] else {
        return (false, [])
    }
    var titles: [String] = []
    for list in lists {
        var itemsRaw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(list, kAXChildrenAttribute as CFString, &itemsRaw) == .success,
              let items = itemsRaw as? [AXUIElement] else { continue }
        for item in items {
            var roleRaw: CFTypeRef?
            var subroleRaw: CFTypeRef?
            let role = AXUIElementCopyAttributeValue(item, kAXRoleAttribute as CFString, &roleRaw) == .success
                ? (roleRaw as? String ?? "") : ""
            let subrole = AXUIElementCopyAttributeValue(item, kAXSubroleAttribute as CFString, &subroleRaw) == .success
                ? (subroleRaw as? String ?? "") : ""
            if role == "AXDockItem" && subrole == "AXMinimizedWindowDockItem" {
                var titleRaw: CFTypeRef?
                if AXUIElementCopyAttributeValue(item, kAXTitleAttribute as CFString, &titleRaw) == .success,
                   let title = titleRaw as? String {
                    titles.append(title)
                }
            }
        }
    }
    return (true, titles)
}

func axBool(_ element: AXUIElement, _ attribute: String) -> Bool? {
    var raw: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &raw) == .success else { return nil }
    if let number = raw as? NSNumber { return number.boolValue }
    return nil
}

func axString(_ element: AXUIElement, _ attribute: String) -> String? {
    var raw: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &raw) == .success else { return nil }
    return raw as? String
}

/// Look up a window across ALL windows (including minimized/offscreen) by pid and CG window id.
func windowInfoAll(_ pid: pid_t, _ target: Int) -> (frame: CGRect, name: String?)? {
    let options: CGWindowListOption = [.optionAll]
    guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else { return nil }
    for row in list {
        guard let owner = row[kCGWindowOwnerPID as String] as? Int, owner == Int(pid),
              let number = row[kCGWindowNumber as String] as? Int, number == target,
              let bounds = row[kCGWindowBounds as String] as? [String: Any],
              let x = bounds["X"] as? Double, let y = bounds["Y"] as? Double,
              let width = bounds["Width"] as? Double, let height = bounds["Height"] as? Double else { continue }
        let name = row[kCGWindowName as String] as? String
        return (CGRect(x: x, y: y, width: width, height: height), name)
    }
    return nil
}

func multisetDifference(_ after: [String], minus before: [String]) -> [String] {
    var remaining: [String: Int] = [:]
    for item in before { remaining[item, default: 0] += 1 }
    var added: [String] = []
    for item in after {
        if let count = remaining[item], count > 0 {
            remaining[item] = count - 1
        } else {
            added.append(item)
        }
    }
    return added
}

/// Read-only Accessibility + WindowServer snapshot of window count, tab group/tabs, minimized flag, and (unless
/// ownOnly is set) Dock minimized tiles. Progress rows pass --own-only so other windows' titles are never collected.
func inspectWindowState(_ pid: pid_t, _ target: Int, includeDockMinimized: Bool = true) -> [String: Any] {
    let rows = windowRows(pid)
    let dock = includeDockMinimized ? readDockMinimizedTitles() : (readable: false, titles: [] as [String])
    let app = AXUIElementCreateApplication(pid)
    var axTitle: Any = NSNull()
    var minimized: Any = NSNull()
    var tabGroupCount = 0
    var tabs: [[String: Any]] = []
    var windowReadable = false
    var windowUnreadableReason: String? = nil
    var windowsRaw: CFTypeRef?
    if AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windowsRaw) == .success,
       let axWindows = windowsRaw as? [AXUIElement] {
        let ownedFrame = ownedWindowFrame(pid, target) ?? windowInfoAll(pid, target)?.frame
        var matched: AXUIElement?
        if let ownedFrame {
            matched = axWindows.first { elementFrame($0).map { sameWindow($0, ownedFrame) } ?? false }
        } else {
            windowUnreadableReason = "owned window frame not found"
        }
        if let win = matched {
            var titleRaw: CFTypeRef?
            let titleStatus = AXUIElementCopyAttributeValue(win, kAXTitleAttribute as CFString, &titleRaw)
            if titleStatus == .success, let t = titleRaw as? String { axTitle = t }
            if let m = axBool(win, kAXMinimizedAttribute) { minimized = m }
            var rootChildrenRaw: CFTypeRef?
            let childrenStatus = AXUIElementCopyAttributeValue(win, kAXChildrenAttribute as CFString, &rootChildrenRaw)
            if titleStatus == .success && childrenStatus == .success {
                windowReadable = true
            } else if titleStatus != .success {
                windowUnreadableReason = "AXTitle unreadable (AXError \(titleStatus.rawValue))"
            } else {
                windowUnreadableReason = "AXChildren unreadable (AXError \(childrenStatus.rawValue))"
            }
            var budget = 256
            var tabsUnreadableReason: String? = nil
            func walkTabs(_ node: AXUIElement, insideTabGroup: Bool) {
                if tabsUnreadableReason != nil { return }
                if budget <= 0 {
                    tabsUnreadableReason = "AX tab tree walk exceeded node budget"
                    return
                }
                budget -= 1
                var roleRaw: CFTypeRef?
                let roleStatus = AXUIElementCopyAttributeValue(node, kAXRoleAttribute as CFString, &roleRaw)
                guard roleStatus == .success, let role = roleRaw as? String else {
                    tabsUnreadableReason = "AX child role unreadable (AXError \(roleStatus.rawValue))"
                    return
                }
                var subroleRaw: CFTypeRef?
                let subroleStatus = AXUIElementCopyAttributeValue(node, kAXSubroleAttribute as CFString, &subroleRaw)
                let subrole: String
                if subroleStatus == .success, let s = subroleRaw as? String {
                    subrole = s
                } else if subroleStatus == .attributeUnsupported || subroleStatus == .noValue {
                    subrole = ""
                } else {
                    tabsUnreadableReason = "AX child subrole unreadable (AXError \(subroleStatus.rawValue))"
                    return
                }
                let isGroup = role == "AXTabGroup"
                if isGroup { tabGroupCount += 1 }
                if insideTabGroup && (role == "AXTab" || role == "AXRadioButton" || subrole == "AXTabButton") {
                    var entry: [String: Any] = ["role": role, "subrole": subrole]
                    for (attr, key) in [
                        (kAXTitleAttribute, "title"),
                        (kAXValueAttribute, "value"),
                        (kAXDescriptionAttribute, "description"),
                    ] {
                        var valRaw: CFTypeRef?
                        let attrStatus = AXUIElementCopyAttributeValue(node, attr as CFString, &valRaw)
                        if attrStatus == .success, let text = valRaw as? String {
                            entry[key] = text
                        } else if attrStatus != .attributeUnsupported && attrStatus != .noValue {
                            tabsUnreadableReason = "AX tab \(key) unreadable (AXError \(attrStatus.rawValue))"
                            return
                        }
                    }
                    tabs.append(entry)
                }
                var childrenRaw: CFTypeRef?
                let childStatus = AXUIElementCopyAttributeValue(node, kAXChildrenAttribute as CFString, &childrenRaw)
                if childStatus == .success {
                    guard let children = childrenRaw as? [AXUIElement] else {
                        tabsUnreadableReason = "AX child AXChildren returned non-element list"
                        return
                    }
                    for child in children {
                        walkTabs(child, insideTabGroup: insideTabGroup || isGroup)
                        if tabsUnreadableReason != nil { return }
                    }
                } else if childStatus != .attributeUnsupported && childStatus != .noValue {
                    tabsUnreadableReason = "AX child AXChildren unreadable (AXError \(childStatus.rawValue))"
                    return
                }
            }
            walkTabs(win, insideTabGroup: false)
            if let reason = tabsUnreadableReason {
                windowReadable = false
                if windowUnreadableReason == nil {
                    windowUnreadableReason = reason
                }
            }
        } else if windowUnreadableReason == nil {
            windowUnreadableReason = "owned window not matched in AXWindows"
        }
    } else {
        windowUnreadableReason = "AXWindows unreadable"
    }
    var result: [String: Any] = [
        "windowCount": rows.count,
        "windowReadable": windowReadable,
        "axTitle": axTitle,
        "minimized": minimized,
        "tabGroupCount": tabGroupCount,
        "tabs": windowReadable ? tabs : NSNull(),
    ]
    if let windowUnreadableReason {
        result["windowUnreadableReason"] = windowUnreadableReason
    }
    if includeDockMinimized {
        result["dockReadable"] = dock.readable
        result["dockMinimizedCount"] = dock.titles.count
    }
    return result
}

/// Check whether any non-Dock on-screen window lies in front of the Dock icon rectangle.
/// Records ONLY window number and layer — NEVER window names, titles, or owner names (#34529 @dev/43 repair 2).
func dockIconOcclusion(dockPid: pid_t, iconRect: CGRect) -> (checked: Bool, occluded: Bool, windows: [[String: Any]], reason: String?) {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else {
        return (false, true, [], "on-screen window list unreadable")
    }
    var occluding: [[String: Any]] = []
    var sawDock = false
    for row in list {
        guard let bounds = row[kCGWindowBounds as String] as? [String: Any],
              let x = bounds["X"] as? Double,
              let y = bounds["Y"] as? Double,
              let w = bounds["Width"] as? Double,
              let h = bounds["Height"] as? Double,
              w > 0, h > 0 else { continue }
        let rect = CGRect(x: x, y: y, width: w, height: h)
        if !rect.intersects(iconRect) { continue }
        let ownerPid = (row[kCGWindowOwnerPID as String] as? Int) ?? -1
        if ownerPid == Int(dockPid) {
            sawDock = true
            break
        }
        let alpha = (row[kCGWindowAlpha as String] as? Double) ?? 1.0
        if alpha <= 0 { continue }
        let number = (row[kCGWindowNumber as String] as? Int) ?? -1
        let layer = (row[kCGWindowLayer as String] as? Int) ?? 0
        occluding.append(["number": number, "layer": layer])
    }
    if !sawDock {
        return (false, true, occluding, "Dock window not found at icon rectangle in on-screen window list")
    }
    if !occluding.isEmpty {
        return (true, true, occluding, "non-Dock window(s) overlap the Dock icon rectangle")
    }
    return (true, false, [], nil)
}

/// Read-only Accessibility inspection of ONLY this app's Dock icon (`AXApplicationDockItem`) in `com.apple.dock`.
/// Returns found, frame, status-label presence + sha256 digest (never raw text or titles), progressValues, and
/// number/layer-only occlusion facts. NEVER presses any Dock action (#34529 Piece 45 point 6 & @dev/43 repair 2).
func readDockAppIcon(_ pid: pid_t) -> [String: Any] {
    guard let dockApp = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first else {
        return ["readable": false, "found": false, "reason": "Dock process not running"]
    }
    let targetApp = NSRunningApplication(processIdentifier: pid)
    let targetUrl = targetApp?.bundleURL?.standardizedFileURL.path
    let targetName = targetApp?.localizedName
    let dock = AXUIElementCreateApplication(dockApp.processIdentifier)
    var childrenRaw: CFTypeRef?
    guard AXUIElementCopyAttributeValue(dock, kAXChildrenAttribute as CFString, &childrenRaw) == .success,
          let lists = childrenRaw as? [AXUIElement] else {
        return ["readable": false, "found": false, "reason": "Dock AXChildren unreadable"]
    }
    for list in lists {
        var itemsRaw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(list, kAXChildrenAttribute as CFString, &itemsRaw) == .success,
              let items = itemsRaw as? [AXUIElement] else { continue }
        for item in items {
            let role = axString(item, kAXRoleAttribute) ?? ""
            let subrole = axString(item, kAXSubroleAttribute) ?? ""
            guard role == "AXDockItem" && subrole == "AXApplicationDockItem" else { continue }
            var urlRaw: CFTypeRef?
            let itemUrl = (AXUIElementCopyAttributeValue(item, kAXURLAttribute as CFString, &urlRaw) == .success
                ? (urlRaw as? URL)?.standardizedFileURL.path : nil)
            let itemTitle = axString(item, kAXTitleAttribute)
            let matchedByUrl = targetUrl != nil && itemUrl == targetUrl
            let matchedByName = targetUrl == nil && targetName != nil && itemTitle == targetName
            guard matchedByUrl || matchedByName else { continue }
            let statusLabel = axString(item, "AXStatusLabel")
            let statusLabelPresent = statusLabel != nil && !(statusLabel?.isEmpty ?? true)
            let statusLabelSha256: Any = statusLabelPresent && statusLabel != nil
                ? SHA256.hash(data: Data(statusLabel!.utf8)).map { String(format: "%02x", $0) }.joined()
                : NSNull()
            var frameObj: Any = NSNull()
            var occlusionChecked = false
            var occluded = true
            var occludingWindows: [[String: Any]] = []
            var occlusionReason: Any = "Dock icon frame unavailable"
            if let rect = elementFrame(item), rect.width > 0 && rect.height > 0 {
                frameObj = [
                    "x": Int(rect.origin.x.rounded()),
                    "y": Int(rect.origin.y.rounded()),
                    "width": Int(rect.size.width.rounded()),
                    "height": Int(rect.size.height.rounded()),
                ]
                let occ = dockIconOcclusion(dockPid: dockApp.processIdentifier, iconRect: rect)
                occlusionChecked = occ.checked
                occluded = occ.occluded
                occludingWindows = occ.windows
                occlusionReason = occ.reason ?? NSNull()
            }
            var progressValues: [String] = []
            var subRaw: CFTypeRef?
            if AXUIElementCopyAttributeValue(item, kAXChildrenAttribute as CFString, &subRaw) == .success,
               let subChildren = subRaw as? [AXUIElement] {
                for child in subChildren {
                    if axString(child, kAXRoleAttribute) == kAXProgressIndicatorRole {
                        var valRaw: CFTypeRef?
                        if AXUIElementCopyAttributeValue(child, kAXValueAttribute as CFString, &valRaw) == .success,
                           let val = valRaw {
                            progressValues.append(String(describing: val))
                        } else {
                            progressValues.append("present")
                        }
                    }
                }
            }
            return [
                "readable": true,
                "found": true,
                "statusLabelPresent": statusLabelPresent,
                "statusLabelSha256": statusLabelSha256,
                "frame": frameObj,
                "progressValues": progressValues,
                "occlusionChecked": occlusionChecked,
                "occluded": occluded,
                "occludingWindows": occludingWindows,
                "occlusionReason": occlusionReason,
            ]
        }
    }
    return ["readable": true, "found": false, "reason": "No matching AXApplicationDockItem found in Dock"]
}

/// Read-only CoreAudio HAL inspection of output devices and whether any audio output is running (#34529 Piece 45 point 5).
/// Uses kAudioDevicePropertyDeviceIsRunningSomewhere and (macOS 14.2+) kAudioHardwarePropertyProcessObjectList /
/// kAudioProcessPropertyBundleID / kAudioProcessPropertyIsRunningOutput: pure metadata reads, ZERO TCC permission,
/// ZERO recording, ZERO devices created, ZERO volume changes.
func coreAudioOutputSnapshot() -> [String: Any] {
    var defaultOutputId = AudioDeviceID(kAudioObjectUnknown)
    var defaultAddr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultOutputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var defaultSize = UInt32(MemoryLayout<AudioDeviceID>.size)
    _ = AudioObjectGetPropertyData(
        AudioObjectID(kAudioObjectSystemObject),
        &defaultAddr,
        0,
        nil,
        &defaultSize,
        &defaultOutputId
    )

    var devicesAddr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDevices,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var devicesSize: UInt32 = 0
    var deviceIds: [AudioDeviceID] = []
    if AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &devicesAddr, 0, nil, &devicesSize) == noErr,
       devicesSize > 0 {
        let count = Int(devicesSize) / MemoryLayout<AudioDeviceID>.size
        deviceIds = Array(repeating: AudioDeviceID(kAudioObjectUnknown), count: count)
        if AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &devicesAddr, 0, nil, &devicesSize, &deviceIds) != noErr {
            deviceIds = []
        }
    }

    var outputDevices: [[String: Any]] = []
    var anyDeviceRunning = false
    var defaultRunningSomewhere = false

    for devId in deviceIds {
        var streamAddr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyStreamConfiguration,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )
        var streamSize: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(devId, &streamAddr, 0, nil, &streamSize) == noErr,
              streamSize >= UInt32(MemoryLayout<AudioBufferList>.size) else { continue }
        let rawBuf = UnsafeMutableRawPointer.allocate(byteCount: Int(streamSize), alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { rawBuf.deallocate() }
        guard AudioObjectGetPropertyData(devId, &streamAddr, 0, nil, &streamSize, rawBuf) == noErr else { continue }
        let abl = UnsafeMutableAudioBufferListPointer(rawBuf.assumingMemoryBound(to: AudioBufferList.self))
        let outChannels = abl.reduce(0) { $0 + Int($1.mNumberChannels) }
        guard outChannels > 0 else { continue }

        var nameAddr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyDeviceNameCFString,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var nameRef: Unmanaged<CFString>?
        var nameSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        var name = "(unnamed)"
        if AudioObjectGetPropertyData(devId, &nameAddr, 0, nil, &nameSize, &nameRef) == noErr,
           let str = nameRef?.takeRetainedValue() as String? {
            name = str
        }

        var runAddr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyDeviceIsRunningSomewhere,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var runningVal: UInt32 = 0
        var runSize = UInt32(MemoryLayout<UInt32>.size)
        let running = AudioObjectGetPropertyData(devId, &runAddr, 0, nil, &runSize, &runningVal) == noErr && runningVal != 0
        let isDefault = devId == defaultOutputId
        if running { anyDeviceRunning = true }
        if isDefault && running { defaultRunningSomewhere = true }

        outputDevices.append([
            "id": Int(devId),
            "name": name,
            "channels": outChannels,
            "isDefault": isDefault,
            "runningSomewhere": running,
        ])
    }

    var runningBundles: [String] = []
    if #available(macOS 14.2, *) {
        var procListAddr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyProcessObjectList,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var procSize: UInt32 = 0
        if AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &procListAddr, 0, nil, &procSize) == noErr,
           procSize > 0 {
            let procCount = Int(procSize) / MemoryLayout<AudioObjectID>.size
            var procIds = Array(repeating: AudioObjectID(kAudioObjectUnknown), count: procCount)
            if AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &procListAddr, 0, nil, &procSize, &procIds) == noErr {
                for procObj in procIds {
                    var outAddr = AudioObjectPropertyAddress(
                        mSelector: kAudioProcessPropertyIsRunningOutput,
                        mScope: kAudioObjectPropertyScopeGlobal,
                        mElement: kAudioObjectPropertyElementMain
                    )
                    var isOut: UInt32 = 0
                    var outSize = UInt32(MemoryLayout<UInt32>.size)
                    guard AudioObjectGetPropertyData(procObj, &outAddr, 0, nil, &outSize, &isOut) == noErr, isOut != 0 else { continue }
                    var bundleAddr = AudioObjectPropertyAddress(
                        mSelector: kAudioProcessPropertyBundleID,
                        mScope: kAudioObjectPropertyScopeGlobal,
                        mElement: kAudioObjectPropertyElementMain
                    )
                    var bundleRef: Unmanaged<CFString>?
                    var bundleSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
                    let bundle = (AudioObjectGetPropertyData(procObj, &bundleAddr, 0, nil, &bundleSize, &bundleRef) == noErr
                        ? (bundleRef?.takeRetainedValue() as String? ?? "")
                        : "")
                    runningBundles.append(bundle.isEmpty ? "(unknown)" : bundle)
                }
            }
        }
    }

    return [
        "outputDeviceCount": outputDevices.count,
        "outputDevices": outputDevices,
        "defaultOutputId": defaultOutputId == AudioDeviceID(kAudioObjectUnknown) ? NSNull() : Int(defaultOutputId),
        "defaultRunningSomewhere": defaultRunningSomewhere,
        "anyRunningSomewhere": anyDeviceRunning || !runningBundles.isEmpty,
        "runningOutputBundles": runningBundles,
    ]
}

func pollCoreAudioOutput(intervalMs: Int, durationMs: Int) -> [String: Any] {
    let clampedInterval = max(5, min(intervalMs, 250))
    let clampedDuration = max(clampedInterval, min(durationMs, 10_000))
    let start = DispatchTime.now().uptimeNanoseconds
    let end = start + UInt64(clampedDuration) * 1_000_000
    var sampleCount = 0
    var runningSampleCount = 0
    var firstRunningOffsetMs: Int? = nil
    var seenBundles = Set<String>()
    var lastSnap: [String: Any] = [:]

    while true {
        let now = DispatchTime.now().uptimeNanoseconds
        let snap = coreAudioOutputSnapshot()
        lastSnap = snap
        sampleCount += 1
        let running = (snap["anyRunningSomewhere"] as? Bool) ?? false
        if running {
            runningSampleCount += 1
            if firstRunningOffsetMs == nil {
                firstRunningOffsetMs = Int((now - start) / 1_000_000)
            }
        }
        if let bundles = snap["runningOutputBundles"] as? [String] {
            for b in bundles { seenBundles.insert(b) }
        }
        if now >= end { break }
        usleep(useconds_t(clampedInterval * 1000))
    }

    return [
        "outputDeviceCount": lastSnap["outputDeviceCount"] ?? 0,
        "outputDevices": lastSnap["outputDevices"] ?? [],
        "sampleCount": sampleCount,
        "anyRunningSomewhere": runningSampleCount > 0,
        "runningSampleCount": runningSampleCount,
        "runningOutputBundles": Array(seenBundles).sorted(),
        "firstRunningOffsetMs": firstRunningOffsetMs ?? NSNull(),
    ]
}

/// Wait until CoreAudio reports no output running (up to maxWaitMs) so a previous bell tail never bleeds into the next step.
func waitCoreAudioSilent(intervalMs: Int, maxWaitMs: Int) -> [String: Any] {
    let clampedInterval = max(5, min(intervalMs, 250))
    let clampedMaxWait = max(clampedInterval, min(maxWaitMs, 15_000))
    let start = DispatchTime.now().uptimeNanoseconds
    let end = start + UInt64(clampedMaxWait) * 1_000_000
    var sampleCount = 0
    var lastBundles: [String] = []

    while true {
        let now = DispatchTime.now().uptimeNanoseconds
        let snap = coreAudioOutputSnapshot()
        sampleCount += 1
        let running = (snap["anyRunningSomewhere"] as? Bool) ?? false
        lastBundles = (snap["runningOutputBundles"] as? [String]) ?? []
        let waitedMs = Int((now - start) / 1_000_000)
        if !running {
            return [
                "silent": true,
                "waitedMs": waitedMs,
                "sampleCount": sampleCount,
                "runningOutputBundles": [],
            ]
        }
        if now >= end {
            return [
                "silent": false,
                "waitedMs": waitedMs,
                "sampleCount": sampleCount,
                "runningOutputBundles": lastBundles.sorted(),
            ]
        }
        usleep(useconds_t(clampedInterval * 1000))
    }
}

/// Render an `NSCursor` image to 8-bit sRGB RGBA pixels and SHA-256 `(width, height, hotSpot, rgba)`.
@MainActor
func rasterizeCursor(_ cursor: NSCursor) -> (width: Int, height: Int, hotSpotX: Double, hotSpotY: Double, digest: String)? {
    let image = cursor.image
    var proposed = NSRect(origin: .zero, size: image.size)
    guard let cgImage = image.cgImage(forProposedRect: &proposed, context: nil, hints: nil) else {
        return nil
    }
    let width = cgImage.width
    let height = cgImage.height
    guard width > 0, height > 0 else { return nil }
    var rgba = [UInt8](repeating: 0, count: width * height * 4)
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
    let drawn: Bool = rgba.withUnsafeMutableBytes { rawBuf in
        guard let base = rawBuf.baseAddress,
              let ctx = CGContext(
                  data: base,
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bytesPerRow: width * 4,
                  space: colorSpace,
                  bitmapInfo: bitmapInfo
              ) else {
            return false
        }
        ctx.clear(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
    guard drawn else { return nil }
    let hotSpotX = Double(cursor.hotSpot.x)
    let hotSpotY = Double(cursor.hotSpot.y)
    var hasher = SHA256()
    let header = "v1:\(width)x\(height)@\(String(format: "%.2f", hotSpotX)),\(String(format: "%.2f", hotSpotY)):"
    hasher.update(data: Data(header.utf8))
    hasher.update(data: Data(rgba))
    let digest = "sha256:" + hasher.finalize().map { String(format: "%02x", $0) }.joined()
    return (width, height, hotSpotX, hotSpotY, digest)
}

/// Read-only `NSCursor.currentSystem` shape snapshot for `extensions.osc22-pointer` (#34529 Piece 46 Step 4).
/// Runs ONLY on a disposable GitHub-hosted Mac (`rentedMac`), never steals focus (`.prohibited`), saves zero PNGs,
/// collects zero other-window data, and returns `readable: false, imageDigest: null` on any unreadable fact.
@MainActor
func readPointerShape(_ pid: pid_t, _ target: Int) -> [String: Any] {
    guard rentedMac else {
        fail("pointer-shape is only permitted on a GitHub-hosted Mac (#34529)")
    }
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)

    let frontmostOwnedApp = (frontmostPid() == pid)
    var ownedWindowInFront = false
    if let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] {
        for row in list {
            let layer = (row[kCGWindowLayer as String] as? Int) ?? 0
            if layer != 0 { continue }
            let alpha = (row[kCGWindowAlpha as String] as? Double) ?? 1.0
            if alpha <= 0 { continue }
            let owner = (row[kCGWindowOwnerPID as String] as? Int) ?? -1
            let number = (row[kCGWindowNumber as String] as? Int) ?? -1
            ownedWindowInFront = (owner == Int(pid) && number == target)
            break
        }
    }

    let ownedFrame = ownedWindowFrame(pid, target)
    let windowFrameObj: Any = ownedFrame.map {
        [
            "x": Double($0.origin.x),
            "y": Double($0.origin.y),
            "width": Double($0.width),
            "height": Double($0.height),
        ]
    } ?? NSNull()

    let pointerLocation = CGEvent(source: nil)?.location
    let pointerInsideOwnedWindow: Bool = {
        guard let ownedFrame, let pointerLocation else { return false }
        return insideWindow(pointerLocation, ownedFrame)
    }()
    let pointerObj: Any = {
        guard let ownedFrame, let pointerLocation else { return NSNull() }
        return [
            "x": Double(pointerLocation.x - ownedFrame.minX),
            "y": Double(pointerLocation.y - ownedFrame.minY),
        ]
    }()

    func unreadable(_ reason: String) -> [String: Any] {
        return [
            "readable": false,
            "reason": reason,
            "frontmostOwnedApp": frontmostOwnedApp,
            "ownedWindowInFront": ownedWindowInFront,
            "pointerInsideOwnedWindow": pointerInsideOwnedWindow,
            "width": NSNull(),
            "height": NSNull(),
            "hotSpot": NSNull(),
            "imageDigest": NSNull(),
            "matchedStandard": NSNull(),
            "windowFrame": windowFrameObj,
            "pointer": pointerObj,
        ]
    }

    guard ownedFrame != nil else {
        return unreadable("owned window frame unreadable")
    }
    guard pointerLocation != nil else {
        return unreadable("WindowServer returned no pointer location")
    }
    guard let cursor = NSCursor.currentSystem else {
        return unreadable("NSCursor.currentSystem returned nil")
    }
    guard let rendered = rasterizeCursor(cursor) else {
        return unreadable("NSCursor.currentSystem image could not be rasterized to RGBA8")
    }

    let standards: [(String, NSCursor)] = [
        ("arrow", NSCursor.arrow),
        ("iBeam", NSCursor.iBeam),
        ("crosshair", NSCursor.crosshair),
        ("pointingHand", NSCursor.pointingHand),
        ("openHand", NSCursor.openHand),
        ("closedHand", NSCursor.closedHand),
        ("resizeLeftRight", NSCursor.resizeLeftRight),
        ("resizeUpDown", NSCursor.resizeUpDown),
        ("operationNotAllowed", NSCursor.operationNotAllowed),
    ]
    var matchedStandard: Any = NSNull()
    for (name, standard) in standards {
        if let standardRendered = rasterizeCursor(standard), standardRendered.digest == rendered.digest {
            matchedStandard = name
            break
        }
    }

    return [
        "readable": true,
        "frontmostOwnedApp": frontmostOwnedApp,
        "ownedWindowInFront": ownedWindowInFront,
        "pointerInsideOwnedWindow": pointerInsideOwnedWindow,
        "width": rendered.width,
        "height": rendered.height,
        "hotSpot": ["x": rendered.hotSpotX, "y": rendered.hotSpotY],
        "imageDigest": rendered.digest,
        "matchedStandard": matchedStandard,
        "windowFrame": windowFrameObj,
        "pointer": pointerObj,
    ]
}

/// Minimize our own window via kAXMinimizedAttribute (rentedMac only) and compare our single newly minimized
/// Dock item against our expected text in memory. NEVER outputs raw titles of other minimized windows or any
/// window we cannot prove is ours (#34529 Piece 53b, @dev/43): returns only `ours` ("yes"|"no") and `ourText`
/// ("whole"|"part"|"none").
func minimizeOwnedWindow(_ pid: pid_t, _ target: Int, expectText: String?) -> [String: Any] {
    guard rentedMac else { fail("window minimize is only permitted on a GitHub-hosted Mac (#34529)") }
    let dockBefore = readDockMinimizedTitles()
    let window = ownedElement(pid, target)
    let setRes = AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanTrue)
    if setRes != .success {
        fail("the run's own window \(target) refused kAXMinimizedAttribute=true (AXError \(setRes.rawValue))")
    }
    var settledMinimized = false
    var dockAfter = readDockMinimizedTitles()
    var newDockItems = multisetDifference(dockAfter.titles, minus: dockBefore.titles)
    for _ in 0..<40 {
        Thread.sleep(forTimeInterval: 0.05)
        settledMinimized = axBool(window, kAXMinimizedAttribute) == true
        dockAfter = readDockMinimizedTitles()
        newDockItems = multisetDifference(dockAfter.titles, minus: dockBefore.titles)
        if settledMinimized && (!dockAfter.readable || !newDockItems.isEmpty) {
            Thread.sleep(forTimeInterval: 0.25)
            dockAfter = readDockMinimizedTitles()
            newDockItems = multisetDifference(dockAfter.titles, minus: dockBefore.titles)
            break
        }
    }
    if !settledMinimized {
        fail("the run's own window \(target) did not report kAXMinimizedAttribute=true within 2 s")
    }
    let dockReadable = dockBefore.readable && dockAfter.readable
    let isOurs = dockReadable && newDockItems.count == 1
    let ourText: String = {
        guard isOurs, let expected = expectText, !expected.isEmpty, let title = newDockItems.first else {
            return "none"
        }
        if title == expected { return "whole" }
        if title.contains(expected) { return "part" }
        return "none"
    }()
    return [
        "minimized": true,
        "dockReadable": dockReadable,
        "ours": isOurs ? "yes" : "no",
        "ourText": ourText,
        "newDockItemCount": newDockItems.count,
    ]
}

/// Restore our own minimized window via kAXMinimizedAttribute=false (never clicking the Dock) and prove it returned.
func unminimizeOwnedWindow(_ pid: pid_t, _ target: Int) -> [String: Any] {
    guard rentedMac else { fail("window unminimize is only permitted on a GitHub-hosted Mac (#34529)") }
    let app = AXUIElementCreateApplication(pid)
    var windowsRaw: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windowsRaw) == .success,
          let axWindows = windowsRaw as? [AXUIElement] else {
        fail("the accessibility layer named no windows for pid \(pid) while restoring minimized window \(target)")
    }
    let allInfo = windowInfoAll(pid, target)
    let minimizedWindows = axWindows.filter { axBool($0, kAXMinimizedAttribute) == true }
    let candidate: AXUIElement? =
        (allInfo.flatMap { info in minimizedWindows.first { elementFrame($0).map { sameWindow($0, info.frame) } ?? false } })
        ?? (minimizedWindows.count == 1 ? minimizedWindows.first : nil)
        ?? (allInfo.flatMap { info in axWindows.first { elementFrame($0).map { sameWindow($0, info.frame) } ?? false } })
    guard let window = candidate else {
        fail("could not find minimized accessibility window \(target) of pid \(pid) to restore")
    }
    let setRes = AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
    if setRes != .success {
        fail("the run's own window \(target) refused kAXMinimizedAttribute=false (AXError \(setRes.rawValue))")
    }
    activate(pid)
    AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
    AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    var cameBack = false
    for _ in 0..<30 {
        Thread.sleep(forTimeInterval: 0.1)
        let isMin = axBool(window, kAXMinimizedAttribute) ?? true
        if !isMin, ownedWindowFrame(pid, target) != nil {
            cameBack = true
            break
        }
        activate(pid)
        AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
        AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    }
    if !cameBack {
        fail("the run's own window \(target) did not come back onscreen after kAXMinimizedAttribute=false")
    }
    raiseOwnedWindow(pid, target)
    RunLoop.current.run(until: Date().addingTimeInterval(0.3))
    let keyProof = requireKeyWindow(pid, target)
    return ["restored": true, "keyProof": keyProof]
}

/// Read-only Accessibility + WindowServer inspection for sheets or confirmation dialogs belonging to `pid`
/// without pressing anything (#34529, Piece 57).
/// Another window of the same app is excluded from `otherWindowsCount` and `hasQuestion` ONLY when ALL hold:
/// (a) its CG window number is in `initialOtherWindowIds` (stored once when the run took over its own window),
/// (b) its `AXSubrole` reads as `"AXStandardWindow"`,
/// (c) its children are readable and it has zero `AXSheet` children,
/// (d) our owned window is in front and has focus (`frontmostOwnedApp && focusedOwnedWindow && ownedWindowInFront`).
func inspectAppDialogs(
    _ pid: pid_t,
    _ target: Int,
    countsOnly: Bool = false,
    initialOtherWindowIds: Set<Int> = []
) -> [String: Any] {
    let appWindowRows = windowRows(pid)
    let otherWindows = appWindowRows.filter { $0["id"] != target }
    let ownedWindowExists = appWindowRows.contains { $0["id"] == target }
    let frontPid = frontmostPid()
    let frontmostOwnedApp = (frontPid == pid)
    var sheetCount: Int? = nil
    var texts: [String] = []
    var seen = Set<String>()
    func collectText(from root: AXUIElement, budget: inout Int) {
        if budget <= 0 { return }
        budget -= 1
        var roleRaw: CFTypeRef?
        let role = AXUIElementCopyAttributeValue(root, kAXRoleAttribute as CFString, &roleRaw) == .success
            ? (roleRaw as? String ?? "") : ""
        if ["AXStaticText", "AXHeading", "AXWindow", "AXSheet"].contains(role) {
            for attr in [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute] {
                var raw: CFTypeRef?
                if AXUIElementCopyAttributeValue(root, attr as CFString, &raw) == .success,
                   let str = raw as? String {
                    let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty && seen.insert(trimmed).inserted {
                        texts.append(trimmed)
                    }
                }
            }
        }
        var childrenRaw: CFTypeRef?
        if AXUIElementCopyAttributeValue(root, kAXChildrenAttribute as CFString, &childrenRaw) == .success,
           let children = childrenRaw as? [AXUIElement] {
            for child in children {
                if budget <= 0 { break }
                collectText(from: child, budget: &budget)
            }
        }
    }
    let app = AXUIElementCreateApplication(pid)
    var budget = 64
    var focusedOwnedWindow = false
    var focusedOwnedElement: AXUIElement? = nil
    let ownedFrame = ownedWindowFrame(pid, target)
    if let ownedFrame {
        var focusedRaw: CFTypeRef?
        if AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &focusedRaw) == .success,
           let focusedWin = focusedRaw {
            let focusedElement = unsafeBitCast(focusedWin, to: AXUIElement.self)
            if let focusedFrame = elementFrame(focusedElement), sameWindow(focusedFrame, ownedFrame) {
                focusedOwnedWindow = true
                focusedOwnedElement = focusedElement
            }
        }
    }
    var ownedWindowInFront = false
    if let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] {
        for row in list {
            let layer = (row[kCGWindowLayer as String] as? Int) ?? 0
            if layer != 0 { continue }
            let alpha = (row[kCGWindowAlpha as String] as? Double) ?? 1.0
            if alpha <= 0 { continue }
            let owner = (row[kCGWindowOwnerPID as String] as? Int) ?? -1
            let number = (row[kCGWindowNumber as String] as? Int) ?? -1
            ownedWindowInFront = (owner == Int(pid) && number == target)
            break
        }
    }
    let ownedReadyForExclusion = frontmostOwnedApp && focusedOwnedWindow && ownedWindowInFront
    var excludedIds = Set<Int>()
    var matchedOwnedByFrame = false
    // macOS AXWindow has no "AXSheets" attribute (querying it always returns -25205 kAXErrorAttributeUnsupported);
    // modal sheets appear as direct window children in kAXChildrenAttribute with kAXRoleAttribute == "AXSheet".
    var windowsRaw: CFTypeRef?
    if AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windowsRaw) == .success,
       let axWindows = windowsRaw as? [AXUIElement],
       (!axWindows.isEmpty || !(ownedWindowExists || ownedFrame != nil)) {
        var totalSheets = 0
        var allChildrenReadable = true
        // The list can leave our own window out; then nobody looked for its sheets, and the count is unknown.
        var ownedWindowSeen = false
        for win in axWindows {
            var winSheets = 0
            var winChildrenReadable = true
            var childrenRaw: CFTypeRef?
            if AXUIElementCopyAttributeValue(win, kAXChildrenAttribute as CFString, &childrenRaw) == .success,
               let children = childrenRaw as? [AXUIElement] {
                for child in children {
                    var roleRaw: CFTypeRef?
                    if AXUIElementCopyAttributeValue(child, kAXRoleAttribute as CFString, &roleRaw) == .success,
                       let role = roleRaw as? String {
                        if role == "AXSheet" {
                            winSheets += 1
                            totalSheets += 1
                            collectText(from: child, budget: &budget)
                        }
                    } else {
                        winChildrenReadable = false
                        allChildrenReadable = false
                    }
                }
            } else {
                winChildrenReadable = false
                allChildrenReadable = false
            }
            let frame = elementFrame(win)
            let isOwnedAxWindow: Bool = {
                if let focusedOwnedElement {
                    return CFEqual(win, focusedOwnedElement)
                }
                if !matchedOwnedByFrame, let ownedFrame, let frame, sameWindow(frame, ownedFrame) {
                    matchedOwnedByFrame = true
                    return true
                }
                return false
            }()
            if isOwnedAxWindow {
                ownedWindowSeen = true
                continue
            }
            var excludedStartWindow = false
            if ownedReadyForExclusion && !initialOtherWindowIds.isEmpty && winChildrenReadable && winSheets == 0,
               let frame,
               axString(win, kAXSubroleAttribute) == "AXStandardWindow" {
                let matchingOther = otherWindows.filter { row in
                    guard let x = row["x"], let y = row["y"], let w = row["width"], let h = row["height"] else {
                        return false
                    }
                    return sameWindow(frame, CGRect(x: x, y: y, width: w, height: h))
                }
                if matchingOther.count == 1,
                   let matchId = matchingOther[0]["id"],
                   initialOtherWindowIds.contains(matchId),
                   !excludedIds.contains(matchId) {
                    excludedIds.insert(matchId)
                    excludedStartWindow = true
                }
            }
            if !excludedStartWindow {
                collectText(from: win, budget: &budget)
            }
        }
        if allChildrenReadable && ownedWindowSeen {
            sheetCount = totalSheets
        }
    }
    let remainingOtherWindows = otherWindows.filter { row in
        guard let id = row["id"] else { return true }
        return !excludedIds.contains(id)
    }
    let joined = texts.joined(separator: " | ")
    let sheetsValue: Any = sheetCount ?? NSNull()
    if countsOnly {
        // #34529 @dev/43 repair 3 + unknown-vs-0 + Piece 57: counts and booleans ONLY — never emit question text or
        // window titles, and never report 0 when AXWindows/AXChildren/AXRole could not be read (emit null instead).
        let hasQuestionValue: Any = (sheetCount == nil && joined.isEmpty) ? NSNull() : !joined.isEmpty
        return [
            "frontmostOwnedApp": frontmostOwnedApp,
            "focusedOwnedWindow": focusedOwnedWindow,
            "ownedWindowInFront": ownedWindowInFront,
            "otherWindowsCount": remainingOtherWindows.count,
            "excludedOtherWindowsCount": excludedIds.count,
            "sheets": sheetsValue,
            "hasQuestion": hasQuestionValue,
        ]
    }
    let question: Any = joined.isEmpty ? NSNull() : String(joined.prefix(400))
    return [
        "frontmostPid": Int(frontPid),
        "frontmostOwnedApp": frontmostOwnedApp,
        "focusedOwnedWindow": focusedOwnedWindow,
        "ownedWindowInFront": ownedWindowInFront,
        "otherWindows": remainingOtherWindows,
        "excludedOtherWindowsCount": excludedIds.count,
        "sheets": sheetsValue,
        "question": question,
    ]
}

/// A whole drag in one call: press, five steps, release. Every event exists before the press, and nothing between the
/// press and the release can refuse, so no press is left without its release (@cto 1fefd874).
func postDrag(along path: [CGPoint]) {
    guard let start = path.first, let end = path.last else { fail("a drag needs its points") }
    var events = [mouseEvent(.leftMouseDown, at: start)]
    for point in path.dropFirst() { events.append(mouseEvent(.leftMouseDragged, at: point)) }
    events.append(mouseEvent(.leftMouseUp, at: end))
    for event in events {
        event.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.03)
    }
}

/// Take the front away from the run's window with a small window of this helper's own, and give it back when stdin
/// ends (@cto 1fefd874). Each line read from stdin is answered with the window that is really in front. The caller's
/// death ends stdin too, so the window never outlives the run.
@MainActor
func holdAway(from pid: pid_t, _ target: Int) {
    let application = NSApplication.shared
    application.setActivationPolicy(.accessory)
    application.finishLaunching()
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 160, height: 80), styleMask: [.titled],
        backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.title = "terminfo focus control"
    window.makeKeyAndOrderFront(nil)
    application.activate(ignoringOtherApps: true)
    @MainActor func isAway() -> Bool { application.isActive && window.isKeyWindow && frontmostPid() != pid }
    @MainActor func pump() {
        CFRunLoopRunInMode(.defaultMode, 0.02, true)
        if let event = application.nextEvent(matching: .any, until: .distantPast, inMode: .default, dequeue: true) {
            application.sendEvent(event)
        }
    }
    @MainActor func say() {
        let front = isAway() ? window.windowNumber : (windowRows(frontmostPid()).first?["id"] ?? 0)
        out("front=\(front) helper=\(window.windowNumber)")
        fflush(nil)
    }
    let settled = ProcessInfo.processInfo.systemUptime + 2
    while !isAway() && ProcessInfo.processInfo.systemUptime < settled { pump() }
    say()
    let deadline = ProcessInfo.processInfo.systemUptime + 20
    _ = fcntl(STDIN_FILENO, F_SETFL, O_NONBLOCK)
    var bytes = [UInt8](repeating: 0, count: 64)
    while ProcessInfo.processInfo.systemUptime < deadline {
        pump()
        let count = read(STDIN_FILENO, &bytes, bytes.count)
        if count == 0 { break }
        if count < 0 { continue }
        for byte in bytes.prefix(count) where byte == 10 { say() }
    }
    window.close()
    activate(pid)
}

func postWheel(_ notches: Int32, at point: CGPoint) {
    guard let source = CGEventSource(stateID: .hidSystemState) else {
        fail("the WindowServer returned no HID event source")
    }
    guard let event = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 1, wheel1: notches, wheel2: 0, wheel3: 0) else {
        fail("CGEventCreateScrollWheelEvent returned nil")
    }
    event.location = point
    event.post(tap: .cghidEventTap)
}

func windowRows(_ pid: pid_t) -> [[String: Int]] {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else {
        fail("CGWindowListCopyWindowInfo returned no list")
    }
    var rows: [[String: Int]] = []
    for entry in list {
        guard let owner = entry[kCGWindowOwnerPID as String] as? Int, owner == Int(pid) else { continue }
        guard let layer = entry[kCGWindowLayer as String] as? Int, layer == 0 else { continue }
        guard let id = entry[kCGWindowNumber as String] as? Int else { continue }
        guard let bounds = entry[kCGWindowBounds as String] as? [String: Any] else { continue }
        func coordinate(_ key: String) -> Int {
            if let value = bounds[key] as? Int { return value }
            if let value = bounds[key] as? Double { return Int(value.rounded()) }
            return 0
        }
        rows.append([
            "id": id,
            "x": coordinate("X"),
            "y": coordinate("Y"),
            "width": coordinate("Width"),
            "height": coordinate("Height"),
        ])
    }
    return rows
}

func frontmostPid() -> pid_t {
    return NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
}

func activate(_ pid: pid_t) {
    guard let app = NSRunningApplication(processIdentifier: pid) else {
        fail("no running application has pid \(pid)")
    }
    let name = app.bundleIdentifier ?? app.localizedName ?? "pid \(pid)"
    if frontmostPid() == pid { return }
    if !app.activate(options: [.activateAllWindows, .activateIgnoringOtherApps]) {
        fail("\(name) refused activation through NSRunningApplication.activate")
    }
    let deadline = Date().addingTimeInterval(2)
    while Date() < deadline {
        if frontmostPid() == pid { return }
        RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    }
    let front = NSWorkspace.shared.frontmostApplication
    let frontName = front?.bundleIdentifier ?? front?.localizedName ?? "pid \(front?.processIdentifier ?? 0)"
    fail("\(name) is not the frontmost application after activation; frontmost is \(frontName), so a posting " +
        "would land in the wrong window")
}

func serialize(_ value: Any) -> String {
    do {
        let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        return String(decoding: data, as: UTF8.self)
    } catch {
        fail("macOS input helper could not serialize its evidence: \(error)")
    }
}

/// The run's own window must be this pid's front layer-0 window and its accessibility key window;
/// otherwise a posting lands in another window and its silence would be read as terminal behaviour.
/// Returns the proof line; refuses by name otherwise.
func requireKeyWindow(_ pid: pid_t, _ target: Int) -> String {
    if frontmostPid() != pid {
        let front = NSWorkspace.shared.frontmostApplication
        let frontName = front?.bundleIdentifier ?? front?.localizedName ?? "pid \(front?.processIdentifier ?? 0)"
        fail("pid \(pid) is not the frontmost application at post time; frontmost is \(frontName)")
    }
    // CGWindowListCopyWindowInfo is front-to-back, so the first layer-0 window this pid owns is
    // the one a keystroke reaches. A posting into any other window is silence, not a reading.
    let front = windowRows(pid).first?["id"]
    guard let front else {
        fail("pid \(pid) owns no on-screen layer-0 window; the targeted window \(target) cannot be key")
    }
    if front != target {
        fail("the run's own window \(target) is not the app front window; the app front window is \(front), " +
            "so a posting would land in another window and its silence would be read as terminal behaviour")
    }
    // Front is not key: an app can be frontmost with a different one of its windows focused, and a
    // posting then lands there. Refuse by name rather than let that silence be read as the app's.
    let targetFrame = requireOwnedWindow(pid, target).frame
    guard let keyFrame = focusedWindowFrame(pid) else {
        fail("pid \(pid) reported no focused window through the accessibility layer, so the helper cannot " +
            "prove the run's own window \(target) is the key window; refusing to post into a window it " +
            "cannot verify")
    }
    if !sameWindow(keyFrame, targetFrame) {
        fail("the run's own window \(target) at \(describe(targetFrame)) is not the key window of pid \(pid): " +
            "the accessibility layer reports the key window at \(describe(keyFrame)), so a posting would land " +
            "in another window and its silence would be read as terminal behaviour")
    }
    return "frontmost=true front-window=true key=true pid=\(pid) window=\(target)"
}

/// Terminal's selected tab of the run's window must be the run's own tab: the window proof does not
/// cover tabs, and a key posted while another tab is selected reaches that tab's shell. Read by Apple
/// events to Terminal only (@cto 615cf90b, 75732b9d); refuses by name on any other answer.
func requireSelectedTab(_ target: Int, _ tty: String) -> String {
    let source = "tell application \"Terminal\" to get tty of selected tab of window id \(target)"
    guard let script = NSAppleScript(source: source) else {
        fail("the selected-tab query for window \(target) did not compile")
    }
    var error: NSDictionary?
    let result = script.executeAndReturnError(&error)
    if let error {
        fail("the selected tab of window \(target) could not be read through Apple events to Terminal: \(error)")
    }
    guard let selected = result.stringValue, !selected.isEmpty else {
        fail("Terminal named no tty for the selected tab of window \(target)")
    }
    if selected != tty {
        fail("the selected tab of window \(target) is \(selected), not the run's own tab \(tty), so the key " +
            "would reach another tab's shell")
    }
    return "tab=\(tty)"
}

/// The run's own window as the app reports it NOW: the row must still belong to `pid`. Returns the
/// proof line and the frame from that ONE read, so a coordinate transform and the ownership proof can
/// never be taken from different reads (@cto cbc34e67 condition 2).
/// The run's own window's bounds as the window server reports them: floating, unrounded, layer 0, this pid.
/// Read separately from windowRows because the census row is integer-shaped for its published output and
/// the safety checks must not inherit that rounding (@dev/17 P1.2).
func ownedWindowFrame(_ pid: pid_t, _ target: Int) -> CGRect? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else {
        return nil
    }
    for entry in list {
        guard (entry[kCGWindowOwnerPID as String] as? Int) == Int(pid) else { continue }
        guard (entry[kCGWindowLayer as String] as? Int) == 0 else { continue }
        guard (entry[kCGWindowNumber as String] as? Int) == target else { continue }
        guard let bounds = entry[kCGWindowBounds as String] as? [String: Any] else { continue }
        return CGRect(
            x: number(bounds["X"]), y: number(bounds["Y"]),
            width: number(bounds["Width"]), height: number(bounds["Height"]))
    }
    return nil
}

/// CGWindowBounds are top-left origin with Y down, measured from the main display; AppKit screen points
/// are bottom-left origin with Y up. The conversion is one subtraction about the main display's height,
/// and it is the only one this helper applies — so it is checked by the selftest rather than assumed
/// (@dev/17 P1.1).
func appKitPoint(_ point: CGPoint, mainDisplayHeight: CGFloat) -> CGPoint {
    CGPoint(x: point.x, y: mainDisplayHeight - point.y)
}

/// The window the window server itself says receives a mouse-down at `point`, from the top down. Unlike a
/// rectangle walk it skips transparent pixels and windows that ignore mouse events, which is why it is the
/// decision and the rectangle list is only the naming evidence (@dev/17 P1.1). 0 means no receiver.
func hitTestWindowNumber(_ point: CGPoint) -> Int {
    guard let main = NSScreen.screens.first, main.frame.height > 0 else {
        fail("no main-display geometry is available, so the mouse-down hit test cannot be converted to screen " +
            "coordinates; refusing to post where no receiver can be proved")
    }
    return NSWindow.windowNumber(
        at: appKitPoint(point, mainDisplayHeight: main.frame.height), belowWindowWithWindowNumber: 0)
}

/// A drag is a press in one call and a release in the next; this helper's lock covers one invocation and
/// there is no run-level custody to span the sequence, so a refused middle event would strand an unmatched
/// press (@dev/17 P1.3, @cto 1ca329e6 carry). Refuse by name instead of half-posting, and post no up into
/// a window that was never verified.
func requireDragCustody(_ verb: String) {
    fail("mouse \(verb) is part of a drag, and this helper has no run-level custody spanning press, move and " +
        "release; refusing it rather than leaving an unmatched press, so no drag row can be graded here yet")
}

func requireOwnedWindow(_ pid: pid_t, _ target: Int) -> (proof: String, frame: CGRect) {
    guard windowRows(pid).contains(where: { $0["id"] == target }) else {
        fail("window \(target) does not belong to pid \(pid) any more, so a posting there could not be this " +
            "run's own window")
    }
    guard let frame = ownedWindowFrame(pid, target) else {
        fail("window \(target) of pid \(pid) reports bounds this helper cannot read, so no point could be " +
            "proved inside it; refusing to post")
    }
    guard frame.width >= 1, frame.height >= 1 else {
        fail("window \(target) of pid \(pid) reports no usable size (\(describe(frame)))")
    }
    return ("owned=true pid=\(pid) window=\(target)", frame)
}

/// Screen points and frames are half-open: a point on the far edge is outside the window it borders.
func insideWindow(_ point: CGPoint, _ frame: CGRect) -> Bool {
    point.x >= frame.minX && point.y >= frame.minY && point.x < frame.maxX && point.y < frame.maxY
}

/// One on-screen window as the window server lists it, front to back.
struct ScreenWindow {
    let id: Int
    let ownerPid: Int
    let layer: Int
    let frame: CGRect
}

/// Every on-screen window, front to back, across ALL layers and ALL owners. Vanishing windows are
/// skipped by the caller's size rule; nothing here filters by owner or layer.
func screenWindows() -> [ScreenWindow] {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else {
        fail("CGWindowListCopyWindowInfo returned no list")
    }
    var rows: [ScreenWindow] = []
    for entry in list {
        guard let bounds = entry[kCGWindowBounds as String] as? [String: Any] else { continue }
        let rect = CGRect(
            x: number(bounds["X"]), y: number(bounds["Y"]),
            width: number(bounds["Width"]), height: number(bounds["Height"]))
        rows.append(ScreenWindow(
            id: (entry[kCGWindowNumber as String] as? Int) ?? -1,
            ownerPid: (entry[kCGWindowOwnerPID as String] as? Int) ?? -1,
            layer: (entry[kCGWindowLayer as String] as? Int) ?? -1,
            frame: rect))
    }
    return rows
}

func number(_ value: Any?) -> CGFloat {
    // Authoritative floating bounds, unrounded. Rounding each edge independently can shrink a blocker or
    // expand permission by up to half a point per edge, which is enough to hide a covering window
    // (@dev/17 P1.2, 2026-11-13): a foreign window at x=0.49 width 99.49 contains x=99, its rounded
    // bounds (0...99) do not. Integer consumers round at their own boundary; nothing on the safety path does.
    if let int = value as? Int { return CGFloat(int) }
    if let double = value as? Double { return CGFloat(double) }
    return 0
}

/// The window HID events reach at `point`: the FIRST window, front to back, whose frame contains it.
/// This is the only question that decides where a posted event lands, and it is not the same question
/// as "is the point inside our window" — another app's window, a menu, a banner or the Dock can sit
/// over the point and take the event while our window is still the right owner (@cto 1ca329e6).
func coveringWindow(_ rows: [ScreenWindow], _ point: CGPoint) -> ScreenWindow? {
    for row in rows where row.frame.width >= 1 && row.frame.height >= 1 {
        if insideWindow(point, row.frame) { return row }
    }
    return nil
}

/// GitHub's rented Mac, thrown away after the run. Its Dock keeps an invisible window over the whole screen, and
/// there the window server names no receiver for any point (run 52797559960). Only there the accessibility layer
/// may name the receiver instead; a Mac that people use keeps the refusal.
let rentedMac = ProcessInfo.processInfo.environment["RUNNER_ENVIRONMENT"] == "github-hosted" &&
    ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true"

/// Refuse unless the topmost window at `point` is the run's own. Called in the SAME process call as the
/// post, immediately before it, so nothing separates the proof from the event. The refusal names the
/// covering window's owner pid and layer — never its title, which is the app's text.
func requireTopmost(_ point: CGPoint, _ pid: pid_t, _ target: Int, _ operation: String) {
    let where_ = "point \(point.x),\(point.y)"
    let rows = screenWindows()
    let covering = coveringWindow(rows, point)
    let hit = hitTestWindowNumber(point)
    if hit == 0 {
        let rect = covering.map {
            ", although window \($0.id) owned by pid \($0.ownerPid) at layer \($0.layer) lists it in its bounds"
        } ?? ", and no listed window contains it"
        if rentedMac, let seen = accessibleWindow(at: point) {
            guard seen.pid == pid, sameWindow(seen.frame, requireOwnedWindow(pid, target).frame) else {
                fail("the accessibility layer at \(where_) names window \(describe(seen.frame)) of pid \(seen.pid), " +
                    "not the run's own window \(target) of pid \(pid)\(rect); refusing the mouse \(operation)")
            }
            out("receiver=accessibility window=\(target) pid=\(pid) at \(where_)\(rect)")
            return
        }
        let neither = rentedMac ? ", and the accessibility layer names none either" : ""
        fail("the window server reports no window accepts a mouse event at \(where_)\(rect)\(neither); refusing the mouse " +
            "\(operation) rather than posting where nothing proved a receiver")
    }
    guard let hitRow = rows.first(where: { $0.id == hit }) else {
        fail("the mouse-down hit test at \(where_) names window \(hit), which the on-screen list does not carry, " +
            "so its owner cannot be proved; refusing the mouse \(operation)")
    }
    if hit != target || hitRow.ownerPid != Int(pid) {
        fail("\(where_) hit-tests to window \(hit) owned by pid \(hitRow.ownerPid) at layer \(hitRow.layer), " +
            "not the run's own window \(target) of pid \(pid); refusing the mouse \(operation)")
    }
    if let covering, covering.id != hit {
        fail("the hit test names window \(hit) while the front-to-back rectangle walk names window " +
            "\(covering.id) owned by pid \(covering.ownerPid) at layer \(covering.layer); the two readings " +
            "disagree at \(where_), so the receiver is not proved; refusing the mouse \(operation)")
    }
}

/// The topmost rule's own test, on synthetic rows. No window server read, no event, no app, no trust.
/// Run by the compile-only gate and by anyone who wants to know the rule still holds.
func selftest() {
    let point = CGPoint(x: 50, y: 50)
    let own = ScreenWindow(id: 7, ownerPid: 100, layer: 0, frame: CGRect(x: 0, y: 0, width: 100, height: 100))
    func outcome(_ rows: [ScreenWindow], _ at: CGPoint? = nil) -> String {
        guard let row = coveringWindow(rows, at ?? point) else { return "none" }
        return "window=\(row.id) pid=\(row.ownerPid) layer=\(row.layer)"
    }
    let cases: [(String, String, String)] = [
        ("uncovered", outcome([own]), "window=7 pid=100 layer=0"),
        ("covered-by-other-app", outcome([
            ScreenWindow(id: 9, ownerPid: 200, layer: 0,
                         frame: CGRect(x: 0, y: 0, width: 100, height: 100)),
            own,
        ]), "window=9 pid=200 layer=0"),
        ("covered-by-higher-layer", outcome([
            ScreenWindow(id: 8, ownerPid: 100, layer: 3,
                         frame: CGRect(x: 0, y: 0, width: 100, height: 100)),
            own,
        ]), "window=8 pid=100 layer=3"),
        ("unrelated-window-elsewhere", outcome([
            ScreenWindow(id: 9, ownerPid: 200, layer: 0,
                         frame: CGRect(x: 500, y: 500, width: 10, height: 10)),
            own,
        ]), "window=7 pid=100 layer=0"),
        ("no-window-at-the-point", outcome([
            ScreenWindow(id: 9, ownerPid: 200, layer: 0,
                         frame: CGRect(x: 500, y: 500, width: 10, height: 10)),
        ]), "none"),
    ]
    var failed = 0
    for (name, got, want) in cases {
        if got == want {
            out("selftest=ok case=\(name)")
        } else {
            failed += 1
            out("selftest=FAIL case=\(name) got=\(got) want=\(want)")
        }
    }
    // The arithmetic the hit test stands on, checked here because the platform call itself cannot be
    // exercised without a window server (@dev/17 P1.1, P1.2).
    let conversions: [(String, CGPoint, CGFloat, CGPoint)] = [
        ("appkit-flip-mid", CGPoint(x: 10, y: 90), 100, CGPoint(x: 10, y: 10)),
        ("appkit-flip-origin", CGPoint(x: 0, y: 0), 900, CGPoint(x: 0, y: 900)),
        ("appkit-flip-bottom", CGPoint(x: 5, y: 900), 900, CGPoint(x: 5, y: 0)),
    ]
    for (name, cg, height, want) in conversions {
        let got = appKitPoint(cg, mainDisplayHeight: height)
        if got == want {
            out("selftest=ok case=\(name)")
        } else {
            failed += 1
            out("selftest=FAIL case=\(name) got=\(got.x),\(got.y) want=\(want.x),\(want.y)")
        }
    }
    // Rounding each edge independently hides this blocker: raw bounds contain x=99, rounded (0...99) do not.
    let fractional: [(String, [ScreenWindow], CGPoint, String)] = [
        ("fractional-blocker-not-hidden", [
            ScreenWindow(id: 9, ownerPid: 200, layer: 0,
                         frame: CGRect(x: 0.49, y: 0, width: 99.49, height: 100)),
            ScreenWindow(id: 7, ownerPid: 100, layer: 0, frame: CGRect(x: 0, y: 0, width: 200, height: 200)),
        ], CGPoint(x: 99, y: 50), "window=9 pid=200 layer=0"),
        ("fractional-far-edge-excluded", [
            ScreenWindow(id: 9, ownerPid: 200, layer: 0,
                         frame: CGRect(x: 0, y: 0, width: 99.5, height: 100)),
        ], CGPoint(x: 99.5, y: 50), "none"),
        ("fractional-origin-inside", [
            ScreenWindow(id: 9, ownerPid: 200, layer: 0,
                         frame: CGRect(x: 0.5, y: 0, width: 99.5, height: 100)),
        ], CGPoint(x: 99.9, y: 50), "window=9 pid=200 layer=0"),
        ("fractional-before-origin", [
            ScreenWindow(id: 9, ownerPid: 200, layer: 0,
                         frame: CGRect(x: 0.5, y: 0, width: 99.5, height: 100)),
        ], CGPoint(x: 0.25, y: 50), "none"),
    ]
    for (name, rows, at, want) in fractional {
        let got = outcome(rows, at)
        if got == want {
            out("selftest=ok case=\(name)")
        } else {
            failed += 1
            out("selftest=FAIL case=\(name) got=\(got) want=\(want)")
        }
    }
    // #30723 run L (51667176076): iTerm2's CSI u report drops a Ctrl that carries no side bit, so a modifier
    // posts its left-key side bit beside its device-independent mask. Checked here because the flags are
    // arithmetic on the event, and the platform call that carries them needs a window server.
    func hex(_ flags: CGEventFlags) -> String { String(format: "0x%llx", flags.rawValue) }
    let modifiers: [(String, String, String)] = [
        ("ctrl-side-bit", hex(keysym("ctrl+i").flags), "0x40001"),
        ("shift-side-bit", hex(keysym("shift+Tab").flags), "0x20002"),
        ("alt-side-bit", hex(keysym("alt+x").flags), "0x80020"),
        ("cmd-side-bit", hex(keysym("super+x").flags), "0x100008"),
        ("cmd-click-flags", hex(cmdClickFlags), "0x100008"),
        ("ctrl-shift-side-bits", hex(keysym("ctrl+shift+Tab").flags), "0x60003"),
    ]
    for (name, got, want) in modifiers {
        if got == want {
            out("selftest=ok case=\(name)")
        } else {
            failed += 1
            out("selftest=FAIL case=\(name) got=\(got) want=\(want)")
        }
    }
    let total = cases.count + conversions.count + fractional.count + modifiers.count
    if failed > 0 { fail("\(failed) topmost-window selftest case(s) failed") }
    out("selftest=ok cases=\(total)")
}

/// One posted event at a time across processes. The proof and the post must be atomic, or a second run
/// can move focus between them and the posting lands in another window with its silence read as the
/// app's (@cto cbc34e67 point 4). One fixed file, exclusive, released when this process exits. The
/// run-level "one run at a time" is custody, not this lock, and is not built here.
///
/// This lock covers ONE invocation. A drag is a press in one call and a release in the next, so the
/// lock does not span it: run-level custody has to cover the whole drag before any drag row may be
/// graded (@cto 1ca329e6 carry).
func holdInputLock() {
    let path = "/tmp/darwin-input-helper.input.lock"
    // O_NOFOLLOW: a symlink planted at this fixed path must not redirect the lock (or a later write) to a
    // file someone else chose. The lock is only ever this file, created 0600 by this user.
    let descriptor = open(path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
    if descriptor < 0 {
        fail("the input lock \(path) could not be opened, so no posting may be proved atomic; refusing to post")
    }
    // Owner-checked (@cto aaeb18ac): a lock file this user does not own could be held open by someone
    // else's process, which would turn "one posting at a time" into "whoever opened it first".
    var info = stat()
    if fstat(descriptor, &info) != 0 {
        fail("the input lock \(path) could not be inspected, so no posting may be proved atomic; refusing to post")
    }
    if info.st_uid != getuid() {
        fail("the input lock \(path) is owned by uid \(info.st_uid), not this user (\(getuid())); refusing to post through a lock someone else controls")
    }
    if info.st_mode & mode_t(S_IFMT) != mode_t(S_IFREG) {
        fail("the input lock \(path) is not a regular file; refusing to post through it")
    }
    if flock(descriptor, LOCK_EX) != 0 {
        fail("the input lock \(path) could not be taken, so no posting may be proved atomic; refusing to post")
    }
}

/// Prompt/permission dialog owners that must cause an immediate hard stop without pressing anything.
let captureProbePromptOwners: Set<String> = [
    "UserNotificationCenter",
    "CoreServicesUIAgent",
    "SecurityAgent",
]

struct CaptureProbeCensusResult {
    let ok: Bool
    let promptDetected: Bool
    let refusal: String?
    let frame: CGRect?
    let censusMs: Double
}

func captureProbeCensus(_ pid: pid_t, _ target: Int, expectedFrame: CGRect? = nil) -> CaptureProbeCensusResult {
    let startNs = DispatchTime.now().uptimeNanoseconds
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else {
        let elapsed = Double(DispatchTime.now().uptimeNanoseconds - startNs) / 1_000_000.0
        return CaptureProbeCensusResult(
            ok: false, promptDetected: false,
            refusal: "CGWindowListCopyWindowInfo returned no list", frame: nil, censusMs: elapsed
        )
    }

    var targetIndex: Int? = nil
    var targetFrame: CGRect? = nil
    var foreignAhead: [CGRect] = []

    for (index, entry) in list.enumerated() {
        if let ownerName = entry[kCGWindowOwnerName as String] as? String,
           captureProbePromptOwners.contains(ownerName),
           let bounds = entry[kCGWindowBounds as String] as? [String: Any],
           number(bounds["Width"]) >= 1, number(bounds["Height"]) >= 1 {
            let elapsed = Double(DispatchTime.now().uptimeNanoseconds - startNs) / 1_000_000.0
            return CaptureProbeCensusResult(
                ok: false, promptDetected: true,
                refusal: "macOS prompt window present during capture-probe; stopped without pressing anything",
                frame: nil, censusMs: elapsed
            )
        }
        guard let bounds = entry[kCGWindowBounds as String] as? [String: Any] else { continue }
        let rect = CGRect(
            x: number(bounds["X"]), y: number(bounds["Y"]),
            width: number(bounds["Width"]), height: number(bounds["Height"])
        )
        guard rect.width >= 1, rect.height >= 1 else { continue }
        let ownerPid = (entry[kCGWindowOwnerPID as String] as? Int) ?? -1
        let layer = (entry[kCGWindowLayer as String] as? Int) ?? -1
        let winId = (entry[kCGWindowNumber as String] as? Int) ?? -1

        if winId == target && ownerPid == Int(pid) && layer == 0 && targetIndex == nil {
            targetIndex = index
            targetFrame = rect
        } else if targetIndex == nil && ownerPid != Int(pid) && layer >= 0 && layer < 20 {
            let alpha = (entry[kCGWindowAlpha as String] as? Double) ?? 1.0
            if alpha > 0 {
                foreignAhead.append(rect)
            }
        }
    }

    let elapsed = Double(DispatchTime.now().uptimeNanoseconds - startNs) / 1_000_000.0
    guard let frame = targetFrame else {
        return CaptureProbeCensusResult(
            ok: false, promptDetected: false,
            refusal: "target window not owned, on-screen, and layer 0", frame: nil, censusMs: elapsed
        )
    }
    for foreignRect in foreignAhead where foreignRect.intersects(frame) {
        return CaptureProbeCensusResult(
            ok: false, promptDetected: false,
            refusal: "foreign window overlaps target window", frame: frame, censusMs: elapsed
        )
    }
    if let expected = expectedFrame, !sameWindow(frame, expected) {
        return CaptureProbeCensusResult(
            ok: false, promptDetected: false,
            refusal: "target window moved or resized during capture-probe", frame: frame, censusMs: elapsed
        )
    }
    return CaptureProbeCensusResult(ok: true, promptDetected: false, refusal: nil, frame: frame, censusMs: elapsed)
}

func roundTwo(_ value: Double) -> Double {
    (value * 100.0).rounded() / 100.0
}

func percentileSorted(_ sorted: [Double], _ p: Double) -> Double {
    guard !sorted.isEmpty else { return 0.0 }
    let idx = min(sorted.count - 1, max(0, Int((Double(sorted.count - 1) * p).rounded())))
    return roundTwo(sorted[idx])
}

func emitCaptureProbeRefusal(
    targetWindowId: Int,
    durationMs: Int,
    requestedFps: Int,
    permission: Bool,
    promptDetected: Bool = false,
    errorCode: Int? = nil,
    preCensusMs: Double? = nil,
    postCensusMs: Double? = nil,
    frameCount: Int = 0,
    refusal: String
) -> Never {
    var payload: [String: Any] = [
        "permission": permission,
        "promptDetected": promptDetected,
        "errorCode": errorCode.map { $0 as Any } ?? NSNull(),
        "refusal": refusal,
        "hostedOnly": true,
        "targetWindowId": targetWindowId,
        "durationMs": durationMs,
        "requestedFps": requestedFps,
        "elapsedMs": 0.0,
        "preCensusMs": preCensusMs.map { roundTwo($0) as Any } ?? NSNull(),
        "postCensusMs": postCensusMs.map { roundTwo($0) as Any } ?? NSNull(),
        "frameCount": frameCount,
        "achievedFps": 0.0,
        "gapsMs": NSNull(),
        "frameTimings": [],
    ]
    // Ensure numeric-only summary (zero titles, zero paths, zero pixels on disk).
    out(serialize(payload))
    exit(2)
}

@available(macOS 12.3, *)
final class CaptureProbeCollector: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    struct FrameTiming {
        let displayMs: Double?
        let receivedMs: Double
        let sentinelPixels: Int
    }

    private let lock = NSLock()
    private let startNs: UInt64
    private let sentinelRgb: (UInt8, UInt8, UInt8)?
    private let machNumer: UInt64
    private let machDenom: UInt64
    private var frames: [FrameTiming] = []
    private var stoppedErrorCode: Int? = nil
    private var firstFrameSeen = false

    init(startNs: UInt64, sentinelRgb: (UInt8, UInt8, UInt8)?) {
        self.startNs = startNs
        self.sentinelRgb = sentinelRgb
        var info = mach_timebase_info_data_t()
        mach_timebase_info(&info)
        self.machNumer = UInt64(max(1, info.numer))
        self.machDenom = UInt64(max(1, info.denom))
        super.init()
    }

    var errorCode: Int? {
        lock.lock()
        defer { lock.unlock() }
        return stoppedErrorCode
    }

    var hasFirstFrame: Bool {
        lock.lock()
        defer { lock.unlock() }
        return firstFrameSeen
    }

    func snapshotFrames() -> [FrameTiming] {
        lock.lock()
        defer { lock.unlock() }
        return frames
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        let code = (error as NSError).code
        lock.lock()
        stoppedErrorCode = code
        lock.unlock()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, CMSampleBufferIsValid(sampleBuffer) else { return }
        guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let first = attachments.first,
              let statusRaw = first[.status] as? Int,
              let status = SCFrameStatus(rawValue: statusRaw),
              status == .complete else {
            return
        }

        let nowNs = DispatchTime.now().uptimeNanoseconds
        let receivedMs = Double(nowNs >= startNs ? nowNs - startNs : 0) / 1_000_000.0

        // Measure displayMs from the SAME zero (startNs) as receivedMs; never shift to first frame or fall back to receivedMs.
        var displayMs: Double? = nil
        if let rawDisplay = first[.displayTime] as? NSNumber {
            let raw = rawDisplay.uint64Value
            if raw > 0 {
                let ticksAsNs = (raw / machDenom) * machNumer + ((raw % machDenom) * machNumer) / machDenom
                let upperBound = nowNs &+ 5_000_000_000
                if raw >= startNs && raw <= upperBound {
                    displayMs = Double(raw - startNs) / 1_000_000.0
                } else if ticksAsNs >= startNs && ticksAsNs <= upperBound {
                    displayMs = Double(ticksAsNs - startNs) / 1_000_000.0
                }
            }
        }

        // Scan in-memory BGRA pixel buffer for optional sentinel RGB; NEVER write pixels or images to disk.
        var matchedPixels = 0
        if let targetRgb = sentinelRgb, let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) {
            CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
            defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
            if let base = CVPixelBufferGetBaseAddress(pixelBuffer) {
                let width = CVPixelBufferGetWidth(pixelBuffer)
                let height = CVPixelBufferGetHeight(pixelBuffer)
                let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
                let ptr = base.assumingMemoryBound(to: UInt8.self)
                let sr = Int(targetRgb.0)
                let sg = Int(targetRgb.1)
                let sb = Int(targetRgb.2)
                var y = 0
                while y < height {
                    let row = ptr.advanced(by: y * bytesPerRow)
                    var x = 0
                    while x < width {
                        let off = x * 4
                        let b = Int(row[off])
                        let g = Int(row[off + 1])
                        let r = Int(row[off + 2])
                        if abs(r - sr) <= 12 && abs(g - sg) <= 12 && abs(b - sb) <= 12 {
                            matchedPixels += 1
                        }
                        x += 2
                    }
                    y += 2
                }
            }
        }

        lock.lock()
        firstFrameSeen = true
        frames.append(FrameTiming(displayMs: displayMs, receivedMs: receivedMs, sentinelPixels: matchedPixels))
        lock.unlock()
    }
}

/// Cut 0 SCStream diagnostic probe (#34529 Piece 48): hosted throwaway Mac ONLY, hard stop on
/// CGPreflightScreenCaptureAccess() == false / -3801 / any refusal or prompt, pictures kept strictly
/// in memory (zero files written to disk), emits numbers only.
func runCaptureProbe(pid: pid_t, target: Int, durationMs: Int, fps: Int, sentinelRgb: (UInt8, UInt8, UInt8)?) -> Never {
    guard rentedMac else {
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: false,
            refusal: "capture-probe runs only on a GitHub-hosted macOS runner"
        )
    }
    guard #available(macOS 12.3, *) else {
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: false,
            refusal: "ScreenCaptureKit requires macOS 12.3 or later"
        )
    }

    // Hard stop if Screen Recording access is absent — NEVER prompt, NEVER write TCC, NEVER click dialogs.
    let preflight = CGPreflightScreenCaptureAccess()
    if !preflight {
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: false,
            refusal: "CGPreflightScreenCaptureAccess returned false"
        )
    }

    let pre = captureProbeCensus(pid, target)
    if !pre.ok {
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: preflight, promptDetected: pre.promptDetected,
            preCensusMs: pre.censusMs,
            refusal: pre.refusal ?? "pre-census failed"
        )
    }
    guard let preFrame = pre.frame else {
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: preflight, preCensusMs: pre.censusMs,
            refusal: "pre-census returned no window frame"
        )
    }

    final class ContentBox: @unchecked Sendable {
        var content: SCShareableContent?
        var errorCode: Int?
    }
    let contentBox = ContentBox()
    let contentSem = DispatchSemaphore(value: 0)
    SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, error in
        contentBox.content = content
        if let err = error as NSError? {
            contentBox.errorCode = err.code
        }
        contentSem.signal()
    }
    if contentSem.wait(timeout: .now() + .seconds(5)) == .timedOut {
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: preflight, preCensusMs: pre.censusMs,
            refusal: "SCShareableContent timed out"
        )
    }
    if let code = contentBox.errorCode {
        let declined = code == -3801
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: declined ? false : preflight,
            errorCode: code,
            preCensusMs: pre.censusMs,
            refusal: declined ? "SCStreamError -3801 (permission declined)" : "SCShareableContent refused"
        )
    }
    guard let scWindow = contentBox.content?.windows.first(where: {
        Int($0.windowID) == target && $0.owningApplication?.processID == pid
    }) else {
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: preflight, preCensusMs: pre.censusMs,
            refusal: "owned window not listed by SCShareableContent"
        )
    }

    let filter = SCContentFilter(desktopIndependentWindow: scWindow)
    let config = SCStreamConfiguration()
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
    config.showsCursor = false
    config.queueDepth = 4
    config.width = max(1, Int(preFrame.width.rounded()))
    config.height = max(1, Int(preFrame.height.rounded()))

    // Take monotonic startNs and wall-clock startedAtEpochMs at the SAME moment so the caller maps writes onto startNs.
    let startNs = DispatchTime.now().uptimeNanoseconds
    let startedAtEpochMs = Date().timeIntervalSince1970 * 1000.0
    let collector = CaptureProbeCollector(startNs: startNs, sentinelRgb: sentinelRgb)
    let queue = DispatchQueue(label: "dev.terminfo.scstream.cut0", qos: .userInteractive)
    let stream = SCStream(filter: filter, configuration: config, delegate: collector)

    do {
        try stream.addStreamOutput(collector, type: .screen, sampleHandlerQueue: queue)
    } catch {
        let code = (error as NSError).code
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: code == -3801 ? false : preflight,
            errorCode: code, preCensusMs: pre.censusMs,
            refusal: "SCStream addStreamOutput refused"
        )
    }

    final class ErrorBox: @unchecked Sendable {
        var code: Int?
    }
    let startBox = ErrorBox()
    let startSem = DispatchSemaphore(value: 0)
    stream.startCapture { error in
        if let err = error as NSError? {
            startBox.code = err.code
        }
        startSem.signal()
    }
    if startSem.wait(timeout: .now() + .seconds(5)) == .timedOut {
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: preflight, preCensusMs: pre.censusMs,
            refusal: "SCStream startCapture timed out"
        )
    }
    if let code = startBox.code {
        let declined = code == -3801
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: declined ? false : preflight,
            errorCode: code, preCensusMs: pre.censusMs,
            refusal: declined ? "SCStreamError -3801 (permission declined)" : "SCStream startCapture refused"
        )
    }

    func stopCaptureChecked(_ activeStream: SCStream) -> (ok: Bool, errorCode: Int?, reason: String?) {
        final class StopBox: @unchecked Sendable {
            var errorCode: Int?
            var hasError = false
        }
        let box = StopBox()
        let sem = DispatchSemaphore(value: 0)
        activeStream.stopCapture { error in
            if let err = error as NSError? {
                box.hasError = true
                box.errorCode = err.code
            }
            sem.signal()
        }
        if sem.wait(timeout: .now() + .seconds(2)) == .timedOut {
            return (false, nil, "SCStream stopCapture timed out")
        }
        if box.hasError {
            return (false, box.errorCode, "SCStream stopCapture failed (code \(box.errorCode ?? -1))")
        }
        return (true, nil, nil)
    }

    // Wait up to 10s for the first complete frame before signalling ready so the caller never writes ahead of capture.
    // Any failed census check (owner, overlap, geometry, window list, or prompt) stops the stream immediately —
    // even if the first frame arrives at the exact same moment.
    let readyDeadlineNs = DispatchTime.now().uptimeNanoseconds + 10_000_000_000
    var midCensusFailure: (promptDetected: Bool, refusal: String)? = nil
    while !collector.hasFirstFrame && DispatchTime.now().uptimeNanoseconds < readyDeadlineNs {
        if collector.errorCode != nil { break }
        let check = captureProbeCensus(pid, target, expectedFrame: preFrame)
        if !check.ok {
            midCensusFailure = (check.promptDetected, check.refusal ?? "census check failed before first frame")
            break
        }
        Thread.sleep(forTimeInterval: 0.02)
    }
    if midCensusFailure == nil && collector.errorCode == nil && collector.hasFirstFrame {
        let readyCheck = captureProbeCensus(pid, target, expectedFrame: preFrame)
        if !readyCheck.ok {
            midCensusFailure = (readyCheck.promptDetected, readyCheck.refusal ?? "census check failed at first frame")
        }
    }

    if midCensusFailure != nil || collector.errorCode != nil || !collector.hasFirstFrame {
        let stopRes = stopCaptureChecked(stream)
        let stopSuffix = stopRes.ok ? "" : "; \(stopRes.reason ?? "SCStream stopCapture failed")"
        if let failure = midCensusFailure {
            emitCaptureProbeRefusal(
                targetWindowId: target, durationMs: durationMs, requestedFps: fps,
                permission: preflight, promptDetected: failure.promptDetected,
                errorCode: stopRes.errorCode, preCensusMs: pre.censusMs,
                refusal: "\(failure.refusal)\(stopSuffix)"
            )
        }
        if let streamErr = collector.errorCode {
            let declined = streamErr == -3801
            emitCaptureProbeRefusal(
                targetWindowId: target, durationMs: durationMs, requestedFps: fps,
                permission: declined ? false : preflight, errorCode: streamErr, preCensusMs: pre.censusMs,
                refusal: (declined ? "SCStreamError -3801 (permission declined)" : "SCStream stopped before first frame") + stopSuffix
            )
        }
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: preflight, errorCode: stopRes.errorCode, preCensusMs: pre.censusMs,
            refusal: "SCStream delivered no complete frame within 10s\(stopSuffix)"
        )
    }

    // Emit the ready line with the exact wall-clock epoch paired with startNs, then count durationMs from ready.
    out(serialize([
        "ready": true,
        "startedAtEpochMs": roundTwo(startedAtEpochMs),
    ]))
    fflush(stdout)

    let readyNs = DispatchTime.now().uptimeNanoseconds
    let deadlineNs = readyNs + UInt64(durationMs) * 1_000_000
    while DispatchTime.now().uptimeNanoseconds < deadlineNs {
        if collector.errorCode != nil { break }
        let check = captureProbeCensus(pid, target, expectedFrame: preFrame)
        if !check.ok {
            midCensusFailure = (check.promptDetected, check.refusal ?? "mid-run census check failed")
            break
        }
        Thread.sleep(forTimeInterval: 0.05)
    }

    let stopRes = stopCaptureChecked(stream)
    let stopSuffix = stopRes.ok ? "" : "; \(stopRes.reason ?? "SCStream stopCapture failed")"

    let elapsedMs = Double(DispatchTime.now().uptimeNanoseconds - readyNs) / 1_000_000.0
    let frames = collector.snapshotFrames()

    if let failure = midCensusFailure {
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: preflight, promptDetected: failure.promptDetected,
            errorCode: stopRes.errorCode, preCensusMs: pre.censusMs, frameCount: frames.count,
            refusal: "\(failure.refusal)\(stopSuffix)"
        )
    }
    if let streamErr = collector.errorCode {
        let declined = streamErr == -3801
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: declined ? false : preflight,
            errorCode: streamErr, preCensusMs: pre.censusMs, frameCount: frames.count,
            refusal: (declined ? "SCStreamError -3801 (permission declined)" : "SCStream stopped with error") + stopSuffix
        )
    }
    if !stopRes.ok {
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: preflight, errorCode: stopRes.errorCode,
            preCensusMs: pre.censusMs, frameCount: frames.count,
            refusal: stopRes.reason ?? "SCStream stopCapture failed"
        )
    }

    let post = captureProbeCensus(pid, target, expectedFrame: preFrame)
    if !post.ok {
        emitCaptureProbeRefusal(
            targetWindowId: target, durationMs: durationMs, requestedFps: fps,
            permission: preflight, promptDetected: post.promptDetected,
            preCensusMs: pre.censusMs, postCensusMs: post.censusMs, frameCount: frames.count,
            refusal: post.refusal ?? "post-census failed"
        )
    }

    var gaps: [Double] = []
    if frames.count >= 2 {
        for idx in 1..<frames.count {
            let cur = frames[idx].displayMs ?? frames[idx].receivedMs
            let prev = frames[idx - 1].displayMs ?? frames[idx - 1].receivedMs
            let delta = cur - prev
            if delta >= 0 { gaps.append(delta) }
        }
    }
    let sortedGaps = gaps.sorted()
    let gapsPayload: Any = sortedGaps.isEmpty
        ? NSNull()
        : [
            "min": roundTwo(sortedGaps.first ?? 0.0),
            "p50": percentileSorted(sortedGaps, 0.50),
            "p95": percentileSorted(sortedGaps, 0.95),
            "max": roundTwo(sortedGaps.last ?? 0.0),
        ]
    let achievedFps = elapsedMs > 0 ? roundTwo(Double(frames.count) * 1000.0 / elapsedMs) : 0.0
    let frameTimings: [[String: Any]] = frames.map { item in
        [
            "displayMs": item.displayMs.map { roundTwo($0) as Any } ?? NSNull(),
            "receivedMs": roundTwo(item.receivedMs),
            "sentinelPixels": item.sentinelPixels,
        ]
    }
    let payload: [String: Any] = [
        "permission": true,
        "promptDetected": false,
        "errorCode": NSNull(),
        "refusal": NSNull(),
        "hostedOnly": true,
        "targetWindowId": target,
        "durationMs": durationMs,
        "requestedFps": fps,
        "elapsedMs": roundTwo(elapsedMs),
        "preCensusMs": roundTwo(pre.censusMs),
        "postCensusMs": roundTwo(post.censusMs),
        "frameCount": frames.count,
        "achievedFps": achievedFps,
        "gapsMs": gapsPayload,
        "frameTimings": frameTimings,
    ]
    out(serialize(payload))
    fflush(stdout)
    exit(0)
}

func emitCaptureStreamRefusal(
    targetWindowId: Int,
    requestedFps: Int,
    permission: Bool,
    promptDetected: Bool = false,
    streamStopped: Bool = false,
    errorCode: Int? = nil,
    preCensusMs: Double? = nil,
    postCensusMs: Double? = nil,
    frames: [[String: Any]] = [],
    refusal: String
) -> Never {
    let payload: [String: Any] = [
        "permission": permission,
        "promptDetected": promptDetected,
        "streamStopped": streamStopped,
        "errorCode": errorCode.map { $0 as Any } ?? NSNull(),
        "refusal": refusal,
        "hostedOnly": true,
        "targetWindowId": targetWindowId,
        "requestedFps": requestedFps,
        "elapsedMs": 0.0,
        "preCensusMs": preCensusMs.map { roundTwo($0) as Any } ?? NSNull(),
        "postCensusMs": postCensusMs.map { roundTwo($0) as Any } ?? NSNull(),
        "stillSha256": NSNull(),
        "beforeY": NSNull(),
        "afterY": NSNull(),
        "frameCount": frames.count,
        "frames": frames,
        "retained": [:],
    ]
    out(serialize(payload))
    fflush(stdout)
    exit(2)
}

@available(macOS 12.3, *)
final class CaptureStreamCollector: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    struct StreamFrame {
        let index: Int
        let status: String
        let displayMs: Double?
        let receivedMs: Double
        let sha256: String?
        let width: Int?
        let height: Int?
        let markerY: Double?
        let markerPixels: Int?
    }

    struct RetainedImage {
        let frameIndex: Int
        let pixelsSha256: String
        let tMs: Double
        let cgImage: CGImage
    }

    private let lock = NSLock()
    private let startNs: UInt64
    private let markerRgb: (UInt8, UInt8, UInt8)?
    private let machNumer: UInt64
    private let machDenom: UInt64
    private var frames: [StreamFrame] = []
    private var stoppedErrorCode: Int? = nil
    private var firstCompleteSeen = false
    private var phase: String = "init"
    private var stillSha256: String? = nil
    private var beforeY: Double? = nil
    private var afterY: Double? = nil
    private var syncProbeFirstMarkerTMs: Double? = nil
    private var retained: [String: RetainedImage] = [:]
    private var saveFailure: String? = nil

    init(startNs: UInt64, markerRgb: (UInt8, UInt8, UInt8)? = nil) {
        self.startNs = startNs
        self.markerRgb = markerRgb
        var info = mach_timebase_info_data_t()
        mach_timebase_info(&info)
        self.machNumer = UInt64(max(1, info.numer))
        self.machDenom = UInt64(max(1, info.denom))
        super.init()
    }

    var errorCode: Int? {
        lock.lock()
        defer { lock.unlock() }
        return stoppedErrorCode
    }

    var hasFirstComplete: Bool {
        lock.lock()
        defer { lock.unlock() }
        return firstCompleteSeen
    }

    func setPhase(_ next: String) {
        lock.lock()
        phase = next
        if next == "sync-probe" {
            syncProbeFirstMarkerTMs = nil
        }
        lock.unlock()
    }

    func syncProbeMarkerTMs() -> Double? {
        lock.lock()
        defer { lock.unlock() }
        return syncProbeFirstMarkerTMs
    }

    func snapshot() -> (frames: [StreamFrame], stillSha256: String?, beforeY: Double?, afterY: Double?, retained: [String: RetainedImage], saveFailure: String?) {
        lock.lock()
        defer { lock.unlock() }
        return (frames, stillSha256, beforeY, afterY, retained, saveFailure)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        let code = (error as NSError).code
        lock.lock()
        stoppedErrorCode = code
        lock.unlock()
    }

    private func makeCGImageCopy(base: UnsafeRawPointer, width: Int, height: Int, bytesPerRow: Int) -> CGImage? {
        let tightRowBytes = width * 4
        var tightData = Data(count: tightRowBytes * height)
        tightData.withUnsafeMutableBytes { dstBuf in
            guard let dst = dstBuf.baseAddress else { return }
            for y in 0..<height {
                memcpy(dst.advanced(by: y * tightRowBytes), base.advanced(by: y * bytesPerRow), tightRowBytes)
            }
        }
        guard let provider = CGDataProvider(data: tightData as CFData) else { return nil }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue)
        return CGImage(
            width: width,
            height: height,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: tightRowBytes,
            space: colorSpace,
            bitmapInfo: bitmapInfo,
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        )
    }

    private func computeDisplayMs(_ attachments: [SCStreamFrameInfo: Any], nowNs: UInt64) -> Double? {
        guard let rawDisplay = attachments[.displayTime] as? NSNumber else { return nil }
        let raw = rawDisplay.uint64Value
        guard raw > 0 else { return nil }
        let ticksAsNs = (raw / machDenom) * machNumer + ((raw % machDenom) * machNumer) / machDenom
        let upperBound = nowNs &+ 5_000_000_000
        if raw >= startNs && raw <= upperBound {
            return Double(raw - startNs) / 1_000_000.0
        }
        if ticksAsNs >= startNs && ticksAsNs <= upperBound {
            return Double(ticksAsNs - startNs) / 1_000_000.0
        }
        return nil
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        let nowNs = DispatchTime.now().uptimeNanoseconds
        let receivedMs = Double(nowNs >= startNs ? nowNs - startNs : 0) / 1_000_000.0

        guard CMSampleBufferIsValid(sampleBuffer),
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let first = attachments.first,
              let statusRaw = first[.status] as? Int,
              let scStatus = SCFrameStatus(rawValue: statusRaw) else {
            lock.lock()
            let idx = frames.count
            frames.append(StreamFrame(index: idx, status: "unknown", displayMs: nil, receivedMs: receivedMs, sha256: nil, width: nil, height: nil, markerY: nil, markerPixels: nil))
            lock.unlock()
            return
        }

        let displayMs = computeDisplayMs(first, nowNs: nowNs)
        let tMs = displayMs ?? receivedMs

        if scStatus != .complete {
            let statusName: String
            switch scStatus {
            case .idle: statusName = "idle"
            case .blank: statusName = "blank"
            case .suspended: statusName = "suspended"
            case .started: statusName = "started"
            case .stopped: statusName = "stopped"
            @unknown default: statusName = "unknown"
            }
            lock.lock()
            let idx = frames.count
            frames.append(StreamFrame(index: idx, status: statusName, displayMs: displayMs, receivedMs: receivedMs, sha256: nil, width: nil, height: nil, markerY: nil, markerPixels: nil))
            lock.unlock()
            return
        }

        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            lock.lock()
            let idx = frames.count
            frames.append(StreamFrame(index: idx, status: "decode-failed", displayMs: displayMs, receivedMs: receivedMs, sha256: nil, width: nil, height: nil, markerY: nil, markerPixels: nil))
            lock.unlock()
            return
        }

        CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
        guard width > 0, height > 0, bytesPerRow >= width * 4, let base = CVPixelBufferGetBaseAddress(pixelBuffer) else {
            lock.lock()
            let idx = frames.count
            frames.append(StreamFrame(index: idx, status: "decode-failed", displayMs: displayMs, receivedMs: receivedMs, sha256: nil, width: nil, height: nil, markerY: nil, markerPixels: nil))
            lock.unlock()
            return
        }

        let tightRowBytes = width * 4
        var hasher = SHA256()
        for y in 0..<height {
            let rowPtr = base.advanced(by: y * bytesPerRow)
            hasher.update(bufferPointer: UnsafeRawBufferPointer(start: rowPtr, count: tightRowBytes))
        }
        let digestHex = hasher.finalize().map { String(format: "%02x", $0) }.joined()

        var frameMarkerY: Double? = nil
        var frameMarkerPixels: Int? = nil
        if let targetRgb = markerRgb {
            let ptr = base.assumingMemoryBound(to: UInt8.self)
            let sr = Int(targetRgb.0)
            let sg = Int(targetRgb.1)
            let sb = Int(targetRgb.2)
            var matched = 0
            var minY = height
            var maxY = -1
            var y = 0
            while y < height {
                let row = ptr.advanced(by: y * bytesPerRow)
                var x = 0
                while x < width {
                    let off = x * 4
                    let b = Int(row[off])
                    let g = Int(row[off + 1])
                    let r = Int(row[off + 2])
                    if abs(r - sr) <= 65 && abs(g - sg) <= 65 && abs(b - sb) <= 65 {
                        matched += 1
                        if y < minY { minY = y }
                        if y > maxY { maxY = y }
                    }
                    x += 2
                }
                y += 1
            }
            frameMarkerPixels = matched
            if matched >= 16 && minY <= maxY {
                frameMarkerY = roundTwo((Double(minY) + Double(maxY)) / 2.0)
            }
        }

        lock.lock()
        let curPhase = phase
        let curStill = stillSha256
        let curBeforeY = beforeY
        let curAfterY = afterY
        let existingStill = retained["still"]
        let existingBefore = retained["before"]
        let existingAfter = retained["after"]
        let existingSyncBlank = retained["sync-blank"]
        let existingSyncControl = retained["sync-control"]
        let existingSyncHeld = retained["sync-held"]
        let existingSyncReleased = retained["sync-released"]
        let wantStill = (curPhase == "still")
        let needStillCopy = wantStill && (existingStill == nil || existingStill?.pixelsSha256 != digestHex)
        let wantOwnFlash = (curPhase == "own-flash" && retained["own-flash"] == nil && curStill != nil && digestHex != curStill)
        let wantOsc555 = (curPhase == "osc555" && retained["osc555"] == nil && curStill != nil && digestHex != curStill)
        let wantBefore = (curPhase == "before" && frameMarkerY != nil)
        let needBeforeCopy = wantBefore && (existingBefore == nil || existingBefore?.pixelsSha256 != digestHex)
        let wantAfter = (curPhase == "after" && frameMarkerY != nil)
        let needAfterCopy = wantAfter && (existingAfter == nil || existingAfter?.pixelsSha256 != digestHex)
        let wantSyncBlank = (curPhase == "sync-blank")
        let needSyncBlankCopy = wantSyncBlank && (existingSyncBlank == nil || existingSyncBlank?.pixelsSha256 != digestHex)
        let wantSyncControl = (curPhase == "sync-control" && frameMarkerY != nil)
        let needSyncControlCopy = wantSyncControl && (existingSyncControl == nil || existingSyncControl?.pixelsSha256 != digestHex)
        let wantSyncHeld = (curPhase == "sync-held")
        let needSyncHeldCopy = wantSyncHeld && (existingSyncHeld == nil || existingSyncHeld?.pixelsSha256 != digestHex)
        let wantSyncReleased = (curPhase == "sync-released" && frameMarkerY != nil)
        let needSyncReleasedCopy = wantSyncReleased && (existingSyncReleased == nil || existingSyncReleased?.pixelsSha256 != digestHex)
        let isBetween: Bool = {
            guard let my = frameMarkerY, let by = curBeforeY, let ay = curAfterY else { return false }
            let lo = min(by, ay) + 2.0
            let hi = max(by, ay) - 2.0
            return hi > lo && my > lo && my < hi
        }()
        let wantMidOn = (curPhase == "scroll-on" && retained["mid-on"] == nil && isBetween)
        let wantMidOff = (curPhase == "scroll-off" && retained["mid-off"] == nil && isBetween)
        lock.unlock()

        var capturedImage: CGImage? = nil
        if needStillCopy || wantOwnFlash || wantOsc555 || needBeforeCopy || needAfterCopy || needSyncBlankCopy || needSyncControlCopy || needSyncHeldCopy || needSyncReleasedCopy || wantMidOn || wantMidOff {
            capturedImage = makeCGImageCopy(base: base, width: width, height: height, bytesPerRow: bytesPerRow)
        }

        lock.lock()
        let idx = frames.count
        firstCompleteSeen = true
        frames.append(StreamFrame(
            index: idx, status: "complete", displayMs: displayMs, receivedMs: receivedMs,
            sha256: digestHex, width: width, height: height, markerY: frameMarkerY, markerPixels: frameMarkerPixels
        ))
        func storeSlot(_ slot: String) {
            guard retained[slot] == nil else { return }
            if let img = capturedImage {
                retained[slot] = RetainedImage(frameIndex: idx, pixelsSha256: digestHex, tMs: tMs, cgImage: img)
            } else if saveFailure == nil {
                saveFailure = "failed to copy \(slot) frame into CGImage"
            }
        }
        func storeReplaceSlot(_ slot: String) {
            if let img = capturedImage {
                retained[slot] = RetainedImage(frameIndex: idx, pixelsSha256: digestHex, tMs: tMs, cgImage: img)
            } else if let existing = retained[slot], existing.pixelsSha256 == digestHex {
                retained[slot] = RetainedImage(frameIndex: idx, pixelsSha256: digestHex, tMs: tMs, cgImage: existing.cgImage)
            } else if saveFailure == nil {
                saveFailure = "failed to copy \(slot) frame into CGImage"
            }
        }
        if curPhase == "still" {
            storeReplaceSlot("still")
            if retained["still"]?.pixelsSha256 == digestHex {
                stillSha256 = digestHex
            }
        } else if wantOwnFlash {
            storeSlot("own-flash")
        } else if wantOsc555 {
            storeSlot("osc555")
        } else if curPhase == "before" {
            if let my = frameMarkerY {
                storeReplaceSlot("before")
                if retained["before"]?.pixelsSha256 == digestHex {
                    beforeY = my
                }
            } else {
                beforeY = nil
                retained.removeValue(forKey: "before")
            }
        } else if curPhase == "after" {
            if let my = frameMarkerY {
                storeReplaceSlot("after")
                if retained["after"]?.pixelsSha256 == digestHex {
                    afterY = my
                }
            } else {
                afterY = nil
                retained.removeValue(forKey: "after")
            }
        } else if curPhase == "sync-probe" {
            if syncProbeFirstMarkerTMs == nil && frameMarkerY != nil {
                syncProbeFirstMarkerTMs = tMs
            }
        } else if curPhase == "sync-blank" {
            storeReplaceSlot("sync-blank")
        } else if curPhase == "sync-control" {
            if frameMarkerY != nil {
                storeReplaceSlot("sync-control")
            } else {
                retained.removeValue(forKey: "sync-control")
            }
        } else if curPhase == "sync-held" {
            storeReplaceSlot("sync-held")
        } else if curPhase == "sync-released" {
            if frameMarkerY != nil {
                storeReplaceSlot("sync-released")
            } else {
                retained.removeValue(forKey: "sync-released")
            }
        } else if wantMidOn {
            storeSlot("mid-on")
        } else if wantMidOff {
            storeSlot("mid-off")
        }
        lock.unlock()
    }
}

/// Interactive single-window SCStream runner (#34529 Piece 64):
/// Hosted GitHub Mac ONLY, hard stop on !CGPreflightScreenCaptureAccess() / -3801 / prompt / census failure.
/// Hashes every complete frame in memory, records explicit .idle vs unknown/decode-failed frames, and writes
/// ONLY the candidate proof PNGs (still, own-flash, osc555 if seen) into `--out-dir` on clean stop.
func runCaptureStream(pid: pid_t, target: Int, fps: Int, outDir: String, maxDurationMs: Int, markerRgb: (UInt8, UInt8, UInt8)?) -> Never {
    guard rentedMac else {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: false,
            refusal: "capture-stream runs only on a GitHub-hosted macOS runner"
        )
    }
    guard #available(macOS 12.3, *) else {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: false,
            refusal: "ScreenCaptureKit requires macOS 12.3 or later"
        )
    }
    let preflight = CGPreflightScreenCaptureAccess()
    if !preflight {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: false,
            refusal: "CGPreflightScreenCaptureAccess returned false"
        )
    }
    let pre = captureProbeCensus(pid, target)
    if !pre.ok {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: preflight,
            promptDetected: pre.promptDetected, preCensusMs: pre.censusMs,
            refusal: pre.refusal ?? "pre-census failed"
        )
    }
    guard let preFrame = pre.frame else {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: preflight,
            preCensusMs: pre.censusMs, refusal: "pre-census returned no window frame"
        )
    }

    final class ContentBox: @unchecked Sendable {
        var content: SCShareableContent?
        var errorCode: Int?
    }
    let contentBox = ContentBox()
    let contentSem = DispatchSemaphore(value: 0)
    SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, error in
        contentBox.content = content
        if let err = error as NSError? { contentBox.errorCode = err.code }
        contentSem.signal()
    }
    if contentSem.wait(timeout: .now() + .seconds(5)) == .timedOut {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: preflight,
            preCensusMs: pre.censusMs, refusal: "SCShareableContent timed out"
        )
    }
    if let code = contentBox.errorCode {
        let declined = code == -3801
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: declined ? false : preflight,
            errorCode: code, preCensusMs: pre.censusMs,
            refusal: declined ? "SCStreamError -3801 (permission declined)" : "SCShareableContent refused"
        )
    }
    guard let scWindow = contentBox.content?.windows.first(where: {
        Int($0.windowID) == target && $0.owningApplication?.processID == pid
    }) else {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: preflight,
            preCensusMs: pre.censusMs, refusal: "owned window not listed by SCShareableContent"
        )
    }

    let filter = SCContentFilter(desktopIndependentWindow: scWindow)
    let config = SCStreamConfiguration()
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
    config.showsCursor = false
    config.queueDepth = 4
    config.width = max(1, Int(preFrame.width.rounded()))
    config.height = max(1, Int(preFrame.height.rounded()))

    let startNs = DispatchTime.now().uptimeNanoseconds
    let startedAtEpochMs = Date().timeIntervalSince1970 * 1000.0
    let collector = CaptureStreamCollector(startNs: startNs, markerRgb: markerRgb)
    let queue = DispatchQueue(label: "dev.terminfo.scstream.osc555", qos: .userInteractive)
    let stream = SCStream(filter: filter, configuration: config, delegate: collector)

    do {
        try stream.addStreamOutput(collector, type: .screen, sampleHandlerQueue: queue)
    } catch {
        let code = (error as NSError).code
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: code == -3801 ? false : preflight,
            errorCode: code, preCensusMs: pre.censusMs, refusal: "SCStream addStreamOutput refused"
        )
    }

    final class ErrorBox: @unchecked Sendable { var code: Int? }
    let startBox = ErrorBox()
    let startSem = DispatchSemaphore(value: 0)
    stream.startCapture { error in
        if let err = error as NSError? { startBox.code = err.code }
        startSem.signal()
    }
    if startSem.wait(timeout: .now() + .seconds(5)) == .timedOut {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: preflight,
            preCensusMs: pre.censusMs, refusal: "SCStream startCapture timed out"
        )
    }
    if let code = startBox.code {
        let declined = code == -3801
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: declined ? false : preflight,
            errorCode: code, preCensusMs: pre.censusMs,
            refusal: declined ? "SCStreamError -3801 (permission declined)" : "SCStream startCapture refused"
        )
    }

    func stopCaptureChecked(_ activeStream: SCStream) -> (ok: Bool, errorCode: Int?, reason: String?) {
        final class StopBox: @unchecked Sendable {
            var errorCode: Int?
            var hasError = false
        }
        let box = StopBox()
        let sem = DispatchSemaphore(value: 0)
        activeStream.stopCapture { error in
            if let err = error as NSError? {
                box.hasError = true
                box.errorCode = err.code
            }
            sem.signal()
        }
        if sem.wait(timeout: .now() + .seconds(2)) == .timedOut {
            return (false, nil, "SCStream stopCapture timed out")
        }
        if box.hasError {
            return (false, box.errorCode, "SCStream stopCapture failed (code \(box.errorCode ?? -1))")
        }
        return (true, nil, nil)
    }

    let readyDeadlineNs = DispatchTime.now().uptimeNanoseconds + 10_000_000_000
    var midCensusFailure: (promptDetected: Bool, refusal: String)? = nil
    while !collector.hasFirstComplete && DispatchTime.now().uptimeNanoseconds < readyDeadlineNs {
        if collector.errorCode != nil { break }
        let check = captureProbeCensus(pid, target, expectedFrame: preFrame)
        if !check.ok {
            midCensusFailure = (check.promptDetected, check.refusal ?? "census check failed before first frame")
            break
        }
        Thread.sleep(forTimeInterval: 0.02)
    }
    if midCensusFailure == nil && collector.errorCode == nil && collector.hasFirstComplete {
        let readyCheck = captureProbeCensus(pid, target, expectedFrame: preFrame)
        if !readyCheck.ok {
            midCensusFailure = (readyCheck.promptDetected, readyCheck.refusal ?? "census check failed at first frame")
        }
    }
    if midCensusFailure != nil || collector.errorCode != nil || !collector.hasFirstComplete {
        let stopRes = stopCaptureChecked(stream)
        let stopSuffix = stopRes.ok ? "" : "; \(stopRes.reason ?? "SCStream stopCapture failed")"
        if let failure = midCensusFailure {
            emitCaptureStreamRefusal(
                targetWindowId: target, requestedFps: fps, permission: preflight,
                promptDetected: failure.promptDetected, streamStopped: true,
                errorCode: stopRes.errorCode, preCensusMs: pre.censusMs,
                refusal: "\(failure.refusal)\(stopSuffix)"
            )
        }
        if let streamErr = collector.errorCode {
            let declined = streamErr == -3801
            emitCaptureStreamRefusal(
                targetWindowId: target, requestedFps: fps, permission: declined ? false : preflight,
                streamStopped: true, errorCode: streamErr, preCensusMs: pre.censusMs,
                refusal: (declined ? "SCStreamError -3801 (permission declined)" : "SCStream stopped before first frame") + stopSuffix
            )
        }
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: preflight,
            streamStopped: true, errorCode: stopRes.errorCode, preCensusMs: pre.censusMs,
            refusal: "SCStream delivered no complete frame within 10s\(stopSuffix)"
        )
    }

    final class ControlState: @unchecked Sendable {
        private let lock = NSLock()
        private var stopFlag = false
        func requestStop() {
            lock.lock()
            stopFlag = true
            lock.unlock()
        }
        var shouldStop: Bool {
            lock.lock()
            defer { lock.unlock() }
            return stopFlag
        }
    }
    let control = ControlState()
    DispatchQueue.global(qos: .userInteractive).async {
        while let rawLine = readLine(strippingNewline: true) {
            let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed == "stop" {
                control.requestStop()
                return
            }
            if trimmed == "probe-query" {
                let markerT = collector.syncProbeMarkerTMs()
                out(serialize([
                    "probeMarkerTMs": markerT.map { roundTwo($0) as Any } ?? NSNull(),
                ]))
                fflush(stdout)
                continue
            }
            if trimmed.hasPrefix("mark ") {
                let name = String(trimmed.dropFirst(5)).trimmingCharacters(in: .whitespaces)
                collector.setPhase(name)
            }
        }
        control.requestStop()
    }

    out(serialize([
        "ready": true,
        "startedAtEpochMs": roundTwo(startedAtEpochMs),
    ]))
    fflush(stdout)

    let readyNs = DispatchTime.now().uptimeNanoseconds
    let deadlineNs = readyNs + UInt64(maxDurationMs) * 1_000_000
    var timedOut = false
    while !control.shouldStop {
        if DispatchTime.now().uptimeNanoseconds >= deadlineNs {
            timedOut = true
            break
        }
        if collector.errorCode != nil { break }
        let check = captureProbeCensus(pid, target, expectedFrame: preFrame)
        if !check.ok {
            midCensusFailure = (check.promptDetected, check.refusal ?? "mid-run census check failed")
            break
        }
        Thread.sleep(forTimeInterval: 0.025)
    }

    let stopRes = stopCaptureChecked(stream)
    let stopSuffix = stopRes.ok ? "" : "; \(stopRes.reason ?? "SCStream stopCapture failed")"
    let elapsedMs = Double(DispatchTime.now().uptimeNanoseconds - readyNs) / 1_000_000.0
    let snap = collector.snapshot()
    let framePayload: [[String: Any]] = snap.frames.map { item in
        let tMs = item.displayMs ?? item.receivedMs
        var entry: [String: Any] = [
            "index": item.index,
            "status": item.status,
            "tMs": roundTwo(tMs),
            "displayMs": item.displayMs.map { roundTwo($0) as Any } ?? NSNull(),
            "receivedMs": roundTwo(item.receivedMs),
            "sha256": item.sha256.map { $0 as Any } ?? NSNull(),
        ]
        if markerRgb != nil {
            entry["markerY"] = item.markerY.map { roundTwo($0) as Any } ?? NSNull()
            entry["markerPixels"] = item.markerPixels.map { $0 as Any } ?? NSNull()
        }
        return entry
    }

    if let failure = midCensusFailure {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: preflight,
            promptDetected: failure.promptDetected, streamStopped: true,
            errorCode: stopRes.errorCode, preCensusMs: pre.censusMs, frames: framePayload,
            refusal: "\(failure.refusal)\(stopSuffix)"
        )
    }
    if let streamErr = collector.errorCode {
        let declined = streamErr == -3801
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: declined ? false : preflight,
            streamStopped: true, errorCode: streamErr, preCensusMs: pre.censusMs, frames: framePayload,
            refusal: (declined ? "SCStreamError -3801 (permission declined)" : "SCStream stopped with error") + stopSuffix
        )
    }
    if timedOut {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: preflight,
            streamStopped: true, errorCode: stopRes.errorCode, preCensusMs: pre.censusMs, frames: framePayload,
            refusal: "capture-stream hit max-duration-ms \(maxDurationMs) without stop\(stopSuffix)"
        )
    }
    if !stopRes.ok {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: preflight,
            streamStopped: true, errorCode: stopRes.errorCode, preCensusMs: pre.censusMs, frames: framePayload,
            refusal: stopRes.reason ?? "SCStream stopCapture failed"
        )
    }
    let post = captureProbeCensus(pid, target, expectedFrame: preFrame)
    if !post.ok {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: preflight,
            promptDetected: post.promptDetected, streamStopped: true,
            preCensusMs: pre.censusMs, postCensusMs: post.censusMs, frames: framePayload,
            refusal: post.refusal ?? "post-census failed"
        )
    }
    if let saveErr = snap.saveFailure {
        emitCaptureStreamRefusal(
            targetWindowId: target, requestedFps: fps, permission: preflight,
            streamStopped: false, preCensusMs: pre.censusMs, postCensusMs: post.censusMs, frames: framePayload,
            refusal: saveErr
        )
    }

    var retainedPayload: [String: Any] = [:]
    for (slot, img) in snap.retained {
        let rep = NSBitmapImageRep(cgImage: img.cgImage)
        guard let pngData = rep.representation(using: .png, properties: [:]) else {
            emitCaptureStreamRefusal(
                targetWindowId: target, requestedFps: fps, permission: preflight,
                streamStopped: false, preCensusMs: pre.censusMs, postCensusMs: post.censusMs, frames: framePayload,
                refusal: "failed to encode \(slot) PNG"
            )
        }
        let pngPath = (outDir as NSString).appendingPathComponent("\(slot).png")
        do {
            try pngData.write(to: URL(fileURLWithPath: pngPath), options: .atomic)
        } catch {
            let writeErr = error as NSError
            emitCaptureStreamRefusal(
                targetWindowId: target, requestedFps: fps, permission: preflight,
                streamStopped: false, errorCode: writeErr.code,
                preCensusMs: pre.censusMs, postCensusMs: post.censusMs, frames: framePayload,
                refusal: "failed to write \(slot) PNG (code \(writeErr.code))"
            )
        }
        retainedPayload[slot] = [
            "path": pngPath,
            "pixelsSha256": img.pixelsSha256,
            "frameIndex": img.frameIndex,
            "tMs": roundTwo(img.tMs),
        ]
    }

    let payload: [String: Any] = [
        "permission": true,
        "promptDetected": false,
        "streamStopped": false,
        "errorCode": NSNull(),
        "refusal": NSNull(),
        "hostedOnly": true,
        "targetWindowId": target,
        "requestedFps": fps,
        "elapsedMs": roundTwo(elapsedMs),
        "preCensusMs": roundTwo(pre.censusMs),
        "postCensusMs": roundTwo(post.censusMs),
        "stillSha256": snap.stillSha256.map { $0 as Any } ?? NSNull(),
        "beforeY": snap.beforeY.map { roundTwo($0) as Any } ?? NSNull(),
        "afterY": snap.afterY.map { roundTwo($0) as Any } ?? NSNull(),
        "frameCount": snap.frames.count,
        "frames": framePayload,
        "retained": retainedPayload,
    ]
    out(serialize(payload))
    fflush(stdout)
    exit(0)
}

func windowId(_ raw: String, _ verb: String) -> Int {
    guard let target = Int(raw), target > 0 else {
        fail("\(verb) requires a positive window id; got \(raw)")
    }
    return target
}


let arguments = CommandLine.arguments
guard arguments.count >= 2 else {
    fail("usage: darwin-input-helper <signing-keychain-status|trust|front|windows|key|mouse> ...")
}

switch arguments[1] {
case "signing-keychain-status":
    guard arguments.count == 3, (arguments[2] as NSString).isAbsolutePath else {
        fail("usage: darwin-input-helper signing-keychain-status <absolute-keychain-path>")
    }
    let path = arguments[2]
    var keychain: SecKeychain?
    let opened = path.withCString { SecKeychainOpen($0, &keychain) }
    var payload: [String: Any] = [
        "operation": "signing-keychain-status", "keychain": path, "openStatus": Int(opened),
        "statusResult": NSNull(), "rawStatus": NSNull(), "unlocked": NSNull(),
    ]
    var result = opened
    if opened == errSecSuccess, let keychain {
        var status: SecKeychainStatus = 0
        result = SecKeychainGetStatus(keychain, &status)
        payload["statusResult"] = Int(result)
        if result == errSecSuccess {
            payload["rawStatus"] = status
            payload["unlocked"] = (status & SecKeychainStatus(kSecUnlockStateStatus)) != 0
        }
    }
    do {
        let data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data("\n".utf8))
    } catch {
        fail("\(path): signing-keychain-status JSON serialization failed: \(error)")
    }
    if result != errSecSuccess || keychain == nil {
        fail("\(path): signing-keychain-status Security read failed, OSStatus=\(result)")
    }
case "trust":
    out("trusted=\(trusted())")
case "access":
    // Three separate readings, none inferred from another (@cto 30723 r2 correction 2): Accessibility,
    // whether this process may post events, and whether it may listen to them. A preflight names no
    // responsible process and no TCC database row, so none of these is a permission identity.
    out("accessibility=\(trusted()) post=\(CGPreflightPostEventAccess()) listen=\(CGPreflightListenEventAccess())")
case "selftest":
    // Pure: synthetic rows only. No window server read, no event, no app, no trust.
    selftest()
case "front":
    guard arguments.count == 3 || arguments.count == 4 else {
        fail("usage: darwin-input-helper front <pid> [window-id]")
    }
    requireTrust()
    let pid = processId(arguments[2])
    activate(pid)
    if arguments.count == 4 {
        let target = windowId(arguments[3], "front")
        raiseOwnedWindow(pid, target)
        RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        out(requireKeyWindow(pid, target))
    } else {
        out("frontmost=true pid=\(pid)")
    }
case "windows":
    guard arguments.count == 3 else { fail("usage: darwin-input-helper windows <pid>") }
    let pid = processId(arguments[2])
    out(serialize(windowRows(pid)))
case "dialogs":
    guard arguments.count >= 4 else {
        fail("usage: darwin-input-helper dialogs <pid> <window-id> [--counts-only] [--initial-other-windows <id1,id2,...>]")
    }
    var countsOnly = false
    var initialOtherWindowIds = Set<Int>()
    var argIdx = 4
    while argIdx < arguments.count {
        let flag = arguments[argIdx]
        if flag == "--counts-only" {
            countsOnly = true
            argIdx += 1
        } else if flag == "--initial-other-windows" {
            guard argIdx + 1 < arguments.count else {
                fail("dialogs --initial-other-windows requires a comma-separated list of positive window IDs")
            }
            for part in arguments[argIdx + 1].split(separator: ",") {
                guard let id = Int(part), id > 0 else {
                    fail("dialogs --initial-other-windows contains invalid window ID: \(part)")
                }
                initialOtherWindowIds.insert(id)
            }
            argIdx += 2
        } else {
            fail("usage: darwin-input-helper dialogs <pid> <window-id> [--counts-only] [--initial-other-windows <id1,id2,...>]")
        }
    }
    requireTrust()
    let pid = processId(arguments[2])
    let target = windowId(arguments[3], "dialogs")
    initialOtherWindowIds.remove(target)
    out(serialize(inspectAppDialogs(pid, target, countsOnly: countsOnly, initialOtherWindowIds: initialOtherWindowIds)))
case "window-state":
    let ownOnly = arguments.count == 5 && arguments[4] == "--own-only"
    guard arguments.count == 4 || ownOnly else {
        fail("usage: darwin-input-helper window-state <pid> <window-id> [--own-only]")
    }
    requireTrust()
    let pid = processId(arguments[2])
    let target = windowId(arguments[3], "window-state")
    out(serialize(inspectWindowState(pid, target, includeDockMinimized: !ownOnly)))
case "dock-icon":
    guard arguments.count == 3 else { fail("usage: darwin-input-helper dock-icon <pid>") }
    requireTrust()
    let pid = processId(arguments[2])
    out(serialize(readDockAppIcon(pid)))
case "pointer-shape":
    guard arguments.count == 4 else { fail("usage: darwin-input-helper pointer-shape <pid> <window-id>") }
    guard rentedMac else { fail("pointer-shape is only permitted on a GitHub-hosted Mac (#34529)") }
    let pid = processId(arguments[2])
    let target = windowId(arguments[3], "pointer-shape")
    let payload: [String: Any] = MainActor.assumeIsolated { readPointerShape(pid, target) }
    out(serialize(payload))
case "audio-output-devices":
    guard arguments.count == 2 else { fail("usage: darwin-input-helper audio-output-devices") }
    out(serialize(coreAudioOutputSnapshot()))
case "audio-output-poll":
    guard arguments.count == 4,
          let intervalMs = Int(arguments[2]),
          let durationMs = Int(arguments[3]) else {
        fail("usage: darwin-input-helper audio-output-poll <interval-ms> <duration-ms>")
    }
    out(serialize(pollCoreAudioOutput(intervalMs: intervalMs, durationMs: durationMs)))
case "audio-output-wait-silent":
    guard arguments.count == 4,
          let intervalMs = Int(arguments[2]),
          let maxWaitMs = Int(arguments[3]) else {
        fail("usage: darwin-input-helper audio-output-wait-silent <interval-ms> <max-wait-ms>")
    }
    out(serialize(waitCoreAudioSilent(intervalMs: intervalMs, maxWaitMs: maxWaitMs)))
case "capture-probe":
    guard arguments.count >= 4 else {
        fail("usage: darwin-input-helper capture-probe <pid> <window-id> [--duration-ms <ms>] [--fps <fps>] [--sentinel-rgb <r,g,b>]")
    }
    let pid = processId(arguments[2])
    let target = windowId(arguments[3], "capture-probe")
    var durationMs = 1200
    var fps = 60
    var sentinelRgb: (UInt8, UInt8, UInt8)? = nil
    var argIndex = 4
    while argIndex < arguments.count {
        let flag = arguments[argIndex]
        guard argIndex + 1 < arguments.count else {
            fail("capture-probe flag \(flag) requires a value")
        }
        let val = arguments[argIndex + 1]
        if flag == "--duration-ms" {
            guard let parsed = Int(val), parsed >= 100, parsed <= 10_000 else {
                fail("capture-probe --duration-ms must be 100..10000; got \(val)")
            }
            durationMs = parsed
        } else if flag == "--fps" {
            guard let parsed = Int(val), parsed >= 1, parsed <= 120 else {
                fail("capture-probe --fps must be 1..120; got \(val)")
            }
            fps = parsed
        } else if flag == "--sentinel-rgb" {
            let parts = val.split(separator: ",").compactMap { UInt8($0) }
            guard parts.count == 3 else {
                fail("capture-probe --sentinel-rgb must be R,G,B (0..255); got \(val)")
            }
            sentinelRgb = (parts[0], parts[1], parts[2])
        } else {
            fail("unknown capture-probe option: \(flag)")
        }
        argIndex += 2
    }
    runCaptureProbe(pid: pid, target: target, durationMs: durationMs, fps: fps, sentinelRgb: sentinelRgb)
case "capture-stream":
    guard arguments.count >= 6 else {
        fail("usage: darwin-input-helper capture-stream <pid> <window-id> --out-dir <abs-dir> [--fps <fps>] [--max-duration-ms <ms>] [--marker-rgb <r,g,b>]")
    }
    let pid = processId(arguments[2])
    let target = windowId(arguments[3], "capture-stream")
    var fps = 60
    var maxDurationMs = 20_000
    var outDir: String? = nil
    var markerRgb: (UInt8, UInt8, UInt8)? = nil
    var argIndex = 4
    while argIndex < arguments.count {
        let flag = arguments[argIndex]
        guard argIndex + 1 < arguments.count else {
            fail("capture-stream flag \(flag) requires a value")
        }
        let val = arguments[argIndex + 1]
        if flag == "--out-dir" {
            guard (val as NSString).isAbsolutePath else {
                fail("capture-stream --out-dir must be an absolute path")
            }
            outDir = val
        } else if flag == "--fps" {
            guard let parsed = Int(val), parsed >= 1, parsed <= 120 else {
                fail("capture-stream --fps must be 1..120; got \(val)")
            }
            fps = parsed
        } else if flag == "--max-duration-ms" {
            guard let parsed = Int(val), parsed >= 500, parsed <= 60_000 else {
                fail("capture-stream --max-duration-ms must be 500..60000; got \(val)")
            }
            maxDurationMs = parsed
        } else if flag == "--marker-rgb" {
            let parts = val.split(separator: ",").compactMap { UInt8($0) }
            guard parts.count == 3 else {
                fail("capture-stream --marker-rgb must be R,G,B (0..255); got \(val)")
            }
            markerRgb = (parts[0], parts[1], parts[2])
        } else {
            fail("unknown capture-stream option: \(flag)")
        }
        argIndex += 2
    }
    guard let resolvedOutDir = outDir else {
        fail("capture-stream requires --out-dir <abs-dir>")
    }
    runCaptureStream(pid: pid, target: target, fps: fps, outDir: resolvedOutDir, maxDurationMs: maxDurationMs, markerRgb: markerRgb)
case "minimize":
    guard arguments.count == 4 || (arguments.count == 6 && arguments[4] == "--expect") else {
        fail("usage: darwin-input-helper minimize <pid> <window-id> [--expect <text>]")
    }
    requireTrust()
    let pid = processId(arguments[2])
    let target = windowId(arguments[3], "minimize")
    let expectText = arguments.count == 6 ? arguments[5] : nil
    holdInputLock()
    out(serialize(minimizeOwnedWindow(pid, target, expectText: expectText)))
case "unminimize":
    guard arguments.count == 4 else { fail("usage: darwin-input-helper unminimize <pid> <window-id>") }
    requireTrust()
    let pid = processId(arguments[2])
    let target = windowId(arguments[3], "unminimize")
    holdInputLock()
    out(serialize(unminimizeOwnedWindow(pid, target)))
case "key":
    let observe = arguments.last == "--observe"
    let keyArguments = observe ? Array(arguments.dropLast()) : arguments
    guard keyArguments.count == 5 || keyArguments.count == 6 else {
        fail("usage: darwin-input-helper key <pid> <window-id> <keysym> [tab-tty] [--observe]")
    }
    requireTrust()
    let pid = processId(arguments[2])
    let target = windowId(arguments[3], "key")
    let posted = keysym(arguments[4])
    holdInputLock()
    // Only the hosted install's fixed self-tests may create a receiver. An owned-host tab never does.
    if observe && (keyArguments.count != 5 || !["z", "code:7"].contains(arguments[4])) {
        fail("key --observe requires a hosted fixed self-test (z or code:7), without an owned-host tab tty")
    }
    // #30723: main.swift top-level code runs on the main thread but is nonisolated (it never awaits), so a call into
    // the @MainActor receiver is entered with assumeIsolated, checked at run time, never with an await that could
    // reorder it against the post. Swift 6.3 (an owned Mac, 2026-12-09) refused the bare calls as ActorIsolatedCall.
    var control: [String: Any]? = nil
    if observe { MainActor.assumeIsolated { control = receiverControl(returnTo: pid) } }
    let observer = observe ? PassiveKeyTap(pid: pid, code: posted.keyCode) : nil
    // The process, window and tab proofs and the post share one process call, so nothing can take
    // focus between a separate check and the post.
    let proof = requireKeyWindow(pid, target)
    let tab = keyArguments.count == 6 ? " \(requireSelectedTab(target, arguments[5]))" : ""
    postKey(posted, to: pid, token: observer?.token)
    // Every owned-host key posts through a fresh helper that would exit at once; the hosted observe
    // path instead stays alive until its tap sees the key. See postSettleSeconds (#30723).
    if observer == nil { Thread.sleep(forTimeInterval: postSettleSeconds) }
    if let observer, let control {
        MainActor.assumeIsolated { observeUntil({ observer.down && observer.up }) }
        // Silence remains unqualified even if the different receiver tap passed its control.
        let receipt: [String: Any] = ["pid": Int(pid), "key": arguments[4], "control": control, "target": observer.result]
        out("input-observer=\(serialize(receipt))")
    }
    out("posted=key route=pid \(proof)\(tab) code=\(posted.keyCode) unicode=\(posted.unicode.count)")
case "resize":
    guard arguments.count == 6, let width = Double(arguments[4]), let height = Double(arguments[5]),
          width.isFinite, height.isFinite, width >= 1, height >= 1 else {
        fail("usage: darwin-input-helper resize <pid> <window-id> <width> <height>")
    }
    requireTrust()
    let pid = processId(arguments[2])
    let target = windowId(arguments[3], "resize")
    holdInputLock()
    let before = requireOwnedWindow(pid, target).frame
    let element = ownedElement(pid, target)
    var wanted = CGSize(width: width, height: height)
    guard let size = AXValueCreate(.cgSize, &wanted) else { fail("AXValueCreate returned nil for a window size") }
    let changed = AXUIElementSetAttributeValue(element, kAXSizeAttribute as CFString, size)
    if changed != .success {
        fail("the run's own window \(target) refused the size \(width)x\(height) (AXError \(changed.rawValue))")
    }
    // A terminal snaps to whole cells, so the size it settles on is the answer, not the one asked for.
    var after = requireOwnedWindow(pid, target).frame
    var unchanged = 0
    for _ in 0..<20 where unchanged < 3 {
        Thread.sleep(forTimeInterval: 0.1)
        let next = requireOwnedWindow(pid, target).frame
        unchanged = next == after ? unchanged + 1 : 0
        after = next
    }
    if unchanged < 3 { fail("the run's own window \(target) kept changing its size for two seconds") }
    out(serialize(["before": ["width": before.width, "height": before.height],
                   "after": ["width": after.width, "height": after.height]]))
case "away":
    guard arguments.count == 4 else { fail("usage: darwin-input-helper away <pid> <window-id>") }
    requireTrust()
    let pid = processId(arguments[2])
    let target = windowId(arguments[3], "away")
    holdInputLock()
    _ = requireKeyWindow(pid, target)
    MainActor.assumeIsolated { holdAway(from: pid, target) }
    raiseOwnedWindow(pid, target)
    RunLoop.current.run(until: Date().addingTimeInterval(0.3))
    out("back \(requireKeyWindow(pid, target))")
case "mouse":
    guard arguments.count >= 6 else {
        fail("usage: darwin-input-helper mouse <move|press|release|click|drag> <pid> <window-id> ...")
    }
    requireTrust()
    let operation = arguments[2]
    let pid = processId(arguments[3])
    let target = windowId(arguments[4], operation)
    holdInputLock()
    switch operation {
    case "move":
        guard arguments.count == 8 else {
            fail("usage: darwin-input-helper mouse move <pid> <window-id> <plain|dragged> <x> <y>")
        }
        let dragged = arguments[5] == "dragged"
        if dragged { requireDragCustody("move dragged") }
        guard let x = Double(arguments[6]), let y = Double(arguments[7]) else {
            fail("mouse move requires finite window-relative coordinates; got \(arguments[6]),\(arguments[7])")
        }
        // Window-relative in, screen point out, from the frame proved in this same call.
        let owned = requireOwnedWindow(pid, target)
        let point = CGPoint(x: owned.frame.minX + x, y: owned.frame.minY + y)
        guard insideWindow(point, owned.frame) else {
            fail("mouse move \(x),\(y) is outside the run's own window \(target) at \(describe(owned.frame)); " +
                "refusing the move")
        }
        // iTerm2 watches for moves only from a moment after a program has asked for them, so one jump is lost
        // (run 52802384540). On the rented Mac a plain move therefore ends in small steps, as a hand's does.
        // Check bounds and requireTopmost on EVERY actual step point BEFORE each post (#34529 Piece 53, @dev/43):
        // a covered intermediate point can have a different receiver, so never post to an unchecked spot.
        let aside: CGFloat = point.x > owned.frame.midX ? -1 : 1
        let steps: [CGFloat] = dragged || !rentedMac ? [0] : [12, 8, 4, 0]
        for step in steps {
            let stepOwned = requireOwnedWindow(pid, target)
            let stepX = x + Double(aside * step)
            let stepPoint = CGPoint(x: stepOwned.frame.minX + stepX, y: stepOwned.frame.minY + y)
            guard insideWindow(stepPoint, stepOwned.frame) else {
                fail("mouse move step \(stepX),\(y) is outside the run's own window \(target) at " +
                    "\(describe(stepOwned.frame)); refusing the move")
            }
            requireTopmost(stepPoint, pid, target, "move")
            postMouse(dragged ? .leftMouseDragged : .mouseMoved, at: stepPoint)
            Thread.sleep(forTimeInterval: step == 0 ? postSettleSeconds : 0.1)
        }
        // A move an app doesn't report counts only if the pointer really stands there, over a window still in front.
        var arrived = ""
        if rentedMac && !dragged {
            let finalOwned = requireOwnedWindow(pid, target)
            let finalPoint = CGPoint(x: finalOwned.frame.minX + x, y: finalOwned.frame.minY + y)
            let stands = currentPointer()
            guard abs(stands.x - finalPoint.x) <= 1, abs(stands.y - finalPoint.y) <= 1 else {
                fail("the pointer stands at \(stands.x),\(stands.y) after a move to \(finalPoint.x),\(finalPoint.y); " +
                    "refusing the move")
            }
            requireTopmost(finalPoint, pid, target, "move")
            arrived = " stands=\(stands.x - finalOwned.frame.minX),\(stands.y - finalOwned.frame.minY) " +
                "front=\(requireKeyWindow(pid, target))"
        }
        out("posted=\(dragged ? "dragged" : "move") \(owned.proof) point=\(x),\(y)\(arrived)")
    case "drag":
        let numbers = arguments.dropFirst(5).compactMap { Double($0) }
        guard arguments.count == 9, numbers.count == 4, numbers.allSatisfy({ $0.isFinite }) else {
            fail("usage: darwin-input-helper mouse drag <pid> <window-id> <from-x> <from-y> <to-x> <to-y>")
        }
        let owned = requireOwnedWindow(pid, target)
        var path: [CGPoint] = []
        for step in 0...5 {
            let part = Double(step) / 5
            path.append(CGPoint(
                x: owned.frame.minX + numbers[0] + (numbers[2] - numbers[0]) * part,
                y: owned.frame.minY + numbers[1] + (numbers[3] - numbers[1]) * part))
        }
        for point in path {
            guard insideWindow(point, owned.frame) else {
                fail("a drag through \(point.x),\(point.y) leaves the run's own window \(target) at " +
                    "\(describe(owned.frame)); refusing the drag")
            }
            requireTopmost(point, pid, target, "drag")
        }
        _ = requireKeyWindow(pid, target)
        postDrag(along: path)
        Thread.sleep(forTimeInterval: postSettleSeconds)
        // Read after the release: a window that lost the front on the way makes this drag no evidence.
        out("posted=drag \(owned.proof) \(requireKeyWindow(pid, target))")
    case "cmd-click":
        guard arguments.count == 6 || arguments.count == 8 || (arguments.count == 9 && arguments[8] == "--hold-for-shot") else {
            fail("usage: darwin-input-helper mouse cmd-click <pid> <window-id> <single|double> [<x> <y> [--hold-for-shot]]")
        }
        guard rentedMac else {
            fail("mouse cmd-click is only permitted on a GitHub-hosted Mac (#34529)")
        }
        let clickCount: Int
        switch arguments[5] {
        case "single": clickCount = 1
        case "double": clickCount = 2
        default: fail("mouse cmd-click requires single or double; got \(arguments[5])")
        }
        let holdForShot = arguments.count == 9
        let owned = requireOwnedWindow(pid, target)
        let pointer: CGPoint
        if arguments.count >= 8 {
            guard let x = Double(arguments[6]), let y = Double(arguments[7]), x.isFinite, y.isFinite else {
                fail("mouse cmd-click requires finite window-relative coordinates; got \(arguments[6]),\(arguments[7])")
            }
            pointer = CGPoint(x: owned.frame.minX + x, y: owned.frame.minY + y)
        } else {
            pointer = currentPointer()
        }
        guard insideWindow(pointer, owned.frame) else {
            fail("the pointer is at \(pointer.x),\(pointer.y), outside the run's own window \(target) at " +
                "\(describe(owned.frame)); refusing the cmd-click")
        }
        // xterm.js (VS Code, Cursor) looks for links again only when the pointer comes from another row, and this row was
        // still empty when the pointer last stood on it (run 52950009961). The rows below hold no text yet.
        let hoverOffset: CGFloat = 40
        let hoverY: CGFloat =
            pointer.y + hoverOffset <= owned.frame.maxY - 2
                ? pointer.y + hoverOffset
                : max(owned.frame.minY + 2, pointer.y - hoverOffset)
        let hoverFrom = CGPoint(x: pointer.x, y: hoverY)
        requireTopmost(hoverFrom, pid, target, "cmd-click")
        requireTopmost(pointer, pid, target, "cmd-click")
        var keyProof = requireKeyWindow(pid, target)
        let relX = Int(pointer.x - owned.frame.minX)
        let relY = Int(pointer.y - owned.frame.minY)
        let pressed = postCmdClick(
            at: pointer,
            from: hoverFrom,
            clickCount: clickCount,
            beforePress: holdForShot ? {
                out("hover-ready \(owned.proof) \(keyProof) point=\(relX),\(relY)")
                fflush(stdout)
                guard let reply = readControlLine(timeoutMs: 15_000)?.trimmingCharacters(in: .whitespacesAndNewlines) else {
                    fail("mouse cmd-click --hold-for-shot timed out waiting for press/cancel")
                }
                if reply == "cancel" {
                    return false
                }
                guard reply == "press" else {
                    fail("mouse cmd-click --hold-for-shot received unexpected control line: \(reply)")
                }
                requireTopmost(pointer, pid, target, "cmd-click")
                keyProof = requireKeyWindow(pid, target)
                return true
            } : nil
        )
        Thread.sleep(forTimeInterval: postSettleSeconds)
        if pressed {
            out("posted=cmd-click count=\(clickCount) \(owned.proof) \(keyProof) point=\(relX),\(relY)")
        } else {
            out("cancelled=cmd-click \(owned.proof) \(keyProof) point=\(relX),\(relY)")
        }
    case "triple-click":
        guard arguments.count == 6, arguments[5] == "1" else {
            fail("usage: darwin-input-helper mouse triple-click <pid> <window-id> 1")
        }
        guard rentedMac else {
            fail("mouse triple-click is only permitted on a GitHub-hosted Mac (#34529)")
        }
        let owned = requireOwnedWindow(pid, target)
        let pointer = currentPointer()
        guard insideWindow(pointer, owned.frame) else {
            fail("the pointer is at \(pointer.x),\(pointer.y), outside the run's own window \(target) at " +
                "\(describe(owned.frame)); refusing the triple-click")
        }
        requireTopmost(pointer, pid, target, "triple-click")
        let keyProof = requireKeyWindow(pid, target)
        postTripleClick(at: pointer)
        Thread.sleep(forTimeInterval: postSettleSeconds)
        out("posted=triple-click count=3 \(owned.proof) \(keyProof) point=\(Int(pointer.x - owned.frame.minX))," +
            "\(Int(pointer.y - owned.frame.minY))")
    case "press", "release", "click":
        guard arguments.count == 6 else {
            fail("usage: darwin-input-helper mouse \(operation) <pid> <window-id> <button>")
        }
        guard let button = Int(arguments[5]), [1, 4, 5].contains(button) else {
            fail("mouse \(operation) requires button 1, 4 or 5; got \(arguments[5])")
        }
        // A left press and its matching release are two invocations: one half can be refused, and then an
        // unmatched press is live. Refuse both by name until run custody exists (@dev/17 P1.3). Click posts
        // its own up in the same call; wheel is not a drag.
        if button == 1 && operation != "click" { requireDragCustody(operation) }
        // A click, press or wheel acts where the pointer IS, so the pointer is proved inside the
        // window that was just proved to be this run's. Nothing here moves it: a caller that has not
        // placed it inside its own window gets a refusal, never a click somewhere else.
        let owned = requireOwnedWindow(pid, target)
        let pointer = currentPointer()
        guard insideWindow(pointer, owned.frame) else {
            fail("the pointer is at \(pointer.x),\(pointer.y), outside the run's own window \(target) at " +
                "\(describe(owned.frame)); refusing the \(operation)")
        }
        // Owner and frame are not enough: whatever is stacked above that point receives the event.
        requireTopmost(pointer, pid, target, operation)
        switch button {
        case 4, 5:
            // Wheel 4 scrolls up and 5 scrolls down: one line notch per click, the same shape a
            // Linux XTEST button-4/5 click produces.
            postWheel(button == 4 ? 1 : -1, at: pointer)
        default:
            switch operation {
            case "press": postMouse(.leftMouseDown, at: pointer)
            case "release": postMouse(.leftMouseUp, at: pointer)
            default:
                postMouse(.leftMouseDown, at: pointer)
                postMouse(.leftMouseUp, at: pointer)
            }
        }
        // Every pointer post leaves through a helper that exits at once, like a key's. See postSettleSeconds.
        Thread.sleep(forTimeInterval: postSettleSeconds)
        out("posted=\(operation) button=\(button) \(owned.proof) point=\(Int(pointer.x - owned.frame.minX))," +
            "\(Int(pointer.y - owned.frame.minY))")
    default:
        fail("unknown mouse operation: \(operation)")
    }
case "color-scheme":
    guard arguments.count >= 3 else {
        fail("usage: darwin-input-helper color-scheme <get|set> [light|dark]")
    }
    guard let skyLight = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY) else {
        fail("macOS SkyLight.framework could not be opened for appearance switching")
    }
    guard let getSym = dlsym(skyLight, "SLSGetAppearanceThemeLegacy") else {
        fail("macOS SkyLight symbol SLSGetAppearanceThemeLegacy is unavailable")
    }
    typealias SLSGetTheme = @convention(c) () -> Bool
    let getAppearance = unsafeBitCast(getSym, to: SLSGetTheme.self)
    switch arguments[2] {
    case "get":
        guard arguments.count == 3 else {
            fail("usage: darwin-input-helper color-scheme get")
        }
        out("scheme=\(getAppearance() ? "dark" : "light")")
    case "set":
        guard arguments.count == 4, arguments[3] == "light" || arguments[3] == "dark" else {
            fail("usage: darwin-input-helper color-scheme set <light|dark>")
        }
        guard let setSym = dlsym(skyLight, "SLSSetAppearanceThemeNotifying") else {
            fail("macOS SkyLight symbol SLSSetAppearanceThemeNotifying is unavailable")
        }
        typealias SLSSetThemeNotifying = @convention(c) (Bool, Bool) -> Void
        let setAppearanceNotifying = unsafeBitCast(setSym, to: SLSSetThemeNotifying.self)
        let targetDark = arguments[3] == "dark"
        setAppearanceNotifying(targetDark, true)
        Thread.sleep(forTimeInterval: 0.15)
        let actualDark = getAppearance()
        guard actualDark == targetDark else {
            fail("macOS appearance stayed \(actualDark ? "dark" : "light") after requesting \(arguments[3])")
        }
        out("scheme=\(actualDark ? "dark" : "light")")
    default:
        fail("unknown color-scheme operation: \(arguments[2])")
    }
case "font-control":
    // #34529: verify the pinned JetBrains Mono TTF, prove CoreText shapes "!= -> => <= ==" at the measured
    // cell size, and render 0/1 ink masks of "0gQ1&" for JetBrains Mono and macOS usual monospace fonts.
    guard arguments.count >= 6 else {
        fail("usage: darwin-input-helper font-control <ttf-path> <expected-sha256> <cell-width> <cell-height> [extra-font-path...]")
    }
    let ttfPath = arguments[2]
    let expectedSha = arguments[3].lowercased()
    guard let cellWidth = Int(arguments[4]), let cellHeight = Int(arguments[5]), cellWidth >= 4, cellHeight >= 6 else {
        fail("font-control requires integer cell-width >= 4 and cell-height >= 6")
    }
    let extraFontPaths = Array(arguments.dropFirst(6))
    let ttfUrl = URL(fileURLWithPath: ttfPath)
    guard let ttfData = try? Data(contentsOf: ttfUrl) else {
        fail("font-control could not read font file at \(ttfPath)")
    }
    let actualSha = SHA256.hash(data: ttfData).map { String(format: "%02x", $0) }.joined()
    guard actualSha == expectedSha else {
        fail("font-control sha256 mismatch for \(ttfPath): expected \(expectedSha), got \(actualSha)")
    }
    guard let descs = CTFontManagerCreateFontDescriptorsFromURL(ttfUrl as CFURL) as? [CTFontDescriptor],
          let jbDesc = descs.first else {
        fail("font-control could not load CTFontDescriptor from \(ttfPath)")
    }
    func fontAtCellWidth(_ descriptor: CTFontDescriptor, cellWidth: Int) -> (CTFont, CGFloat) {
        let probeFont = CTFontCreateWithFontDescriptor(descriptor, 10.0, nil)
        let probeAttr = NSAttributedString(string: "0", attributes: [kCTFontAttributeName as NSAttributedString.Key: probeFont])
        let probeLine = CTLineCreateWithAttributedString(probeAttr)
        let adv10 = CGFloat(CTLineGetTypographicBounds(probeLine, nil, nil, nil))
        let pt = max(4.0, 10.0 * CGFloat(cellWidth) / max(0.1, adv10))
        return (CTFontCreateWithFontDescriptor(descriptor, pt, nil), pt)
    }
    func featureDisabledFont(_ base: CTFont) -> CTFont {
        let features: [[CFString: Any]] = [
            [
                kCTFontFeatureTypeIdentifierKey: kContextualAlternatesType,
                kCTFontFeatureSelectorIdentifierKey: kContextualAlternatesOffSelector,
            ],
            [
                kCTFontFeatureTypeIdentifierKey: kLigaturesType,
                kCTFontFeatureSelectorIdentifierKey: kCommonLigaturesOffSelector,
            ],
        ]
        let desc = CTFontDescriptorCreateCopyWithAttributes(
            CTFontCopyFontDescriptor(base),
            [kCTFontFeatureSettingsAttribute: features] as CFDictionary
        )
        return CTFontCreateWithFontDescriptor(desc, CTFontGetSize(base), nil)
    }
    func rasterizeLine(_ font: CTFont, text: String, width: Int, height: Int, smooth: Bool = false) -> (glyphs: [Int], sha256: String, pixels: [UInt8]) {
        let white = CGColor(gray: 1.0, alpha: 1.0)
        let attr = NSAttributedString(string: text, attributes: [
            kCTFontAttributeName as NSAttributedString.Key: font,
            kCTForegroundColorAttributeName as NSAttributedString.Key: white,
        ])
        let line = CTLineCreateWithAttributedString(attr)
        var glyphs: [Int] = []
        if let runs = CTLineGetGlyphRuns(line) as? [CTRun] {
            for run in runs {
                let count = CTRunGetGlyphCount(run)
                var buf = [CGGlyph](repeating: 0, count: count)
                CTRunGetGlyphs(run, CFRange(location: 0, length: count), &buf)
                glyphs.append(contentsOf: buf.map { Int($0) })
            }
        }
        var pixels = [UInt8](repeating: 0, count: width * height)
        let colorSpace = CGColorSpaceCreateDeviceGray()
        pixels.withUnsafeMutableBytes { rawBuf in
            guard let ctx = CGContext(
                data: rawBuf.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width,
                space: colorSpace,
                bitmapInfo: CGImageAlphaInfo.none.rawValue
            ) else {
                fail("font-control could not create grayscale CGContext")
            }
            ctx.setFillColor(gray: 0.0, alpha: 1.0)
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
            ctx.setAllowsAntialiasing(true)
            ctx.setShouldAntialias(true)
            ctx.setAllowsFontSmoothing(smooth)
            ctx.setShouldSmoothFonts(smooth)
            let ascent = CTFontGetAscent(font)
            let descent = CTFontGetDescent(font)
            let baselineY = floor((CGFloat(height) - (ascent + descent)) / 2.0 + descent)
            ctx.textPosition = CGPoint(x: 0, y: max(1.0, baselineY))
            CTLineDraw(line, ctx)
        }
        let digest = SHA256.hash(data: Data(pixels)).map { String(format: "%02x", $0) }.joined()
        return (glyphs, digest, pixels)
    }
    func maskBits(_ pixels: [UInt8]) -> String {
        let maxVal = pixels.max() ?? 0
        if maxVal < 20 { return String(repeating: "0", count: pixels.count) }
        let threshold = Double(maxVal) * 0.5
        return String(pixels.map { Double($0) >= threshold ? Character("1") : Character("0") })
    }
    struct ResolvedFont {
        let descriptor: CTFontDescriptor
        let source: String
        let sha256: String?
    }
    struct SuppliedExtraFont {
        let descriptor: CTFontDescriptor
        let postScriptName: String
        let familyName: String
        let sha256: String
    }
    let suppliedExtraFonts: [SuppliedExtraFont] = extraFontPaths.map { path in
        let url = URL(fileURLWithPath: path)
        guard let data = try? Data(contentsOf: url) else {
            fail("font-control could not read extra font file at \(path)")
        }
        guard let list = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor],
              let first = list.first else {
            fail("font-control could not load CTFontDescriptor from extra font file at \(path)")
        }
        let f = CTFontCreateWithFontDescriptor(first, 10.0, nil)
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        return SuppliedExtraFont(
            descriptor: first,
            postScriptName: (CTFontCopyPostScriptName(f) as String).lowercased().replacingOccurrences(of: " ", with: ""),
            familyName: (CTFontCopyFamilyName(f) as String).lowercased().replacingOccurrences(of: " ", with: ""),
            sha256: digest
        )
    }
    func resolveNamedFont(_ label: String, candidates: [String]) -> ResolvedFont? {
        let wanted = label.lowercased().replacingOccurrences(of: " ", with: "")
        // Prefer a supplied file over any installed copy so the pinned reference always wins (#34529 piece 31b).
        for extra in suppliedExtraFonts {
            if extra.postScriptName.contains(wanted) || extra.familyName.contains(wanted) {
                return ResolvedFont(descriptor: extra.descriptor, source: "supplied file", sha256: extra.sha256)
            }
        }
        for name in candidates {
            let query = CTFontDescriptorCreateWithNameAndSize(name as CFString, 10.0)
            if let matched = CTFontDescriptorCreateMatchingFontDescriptor(query, nil) {
                let f = CTFontCreateWithFontDescriptor(matched, 10.0, nil)
                let ps = (CTFontCopyPostScriptName(f) as String).lowercased()
                let fam = (CTFontCopyFamilyName(f) as String).lowercased()
                if ps.replacingOccurrences(of: " ", with: "").contains(wanted) ||
                   fam.replacingOccurrences(of: " ", with: "").contains(wanted) {
                    return ResolvedFont(descriptor: matched, source: "installed", sha256: nil)
                }
            }
        }
        if label == "SF Mono" {
            let sys = NSFont.monospacedSystemFont(ofSize: 10.0, weight: .regular)
            return ResolvedFont(descriptor: sys.fontDescriptor as CTFontDescriptor, source: "installed", sha256: nil)
        }
        return nil
    }
    let (jbFont, jbPt) = fontAtCellWidth(jbDesc, cellWidth: cellWidth)
    let sample = "!= -> => <= =="
    let sampleWidth = max(sample.count * cellWidth + 4, cellWidth * 16)
    let shapedOn = rasterizeLine(jbFont, text: sample, width: sampleWidth, height: cellHeight)
    let shapedOff = rasterizeLine(featureDisabledFont(jbFont), text: sample, width: sampleWidth, height: cellHeight)
    let ligaturesProven = shapedOn.glyphs != shapedOff.glyphs && shapedOn.sha256 != shapedOff.sha256
    let fingerprint = "0gQ1&"
    func templateFor(_ resolved: ResolvedFont) -> [String: Any] {
        let (font, pt) = fontAtCellWidth(resolved.descriptor, cellWidth: cellWidth)
        let thin = fingerprint.map { ch in
            maskBits(rasterizeLine(font, text: String(ch), width: cellWidth, height: cellHeight, smooth: false).pixels)
        }
        let smoothed = fingerprint.map { ch in
            maskBits(rasterizeLine(font, text: String(ch), width: cellWidth, height: cellHeight, smooth: true).pixels)
        }
        var entry: [String: Any] = [
            "postScriptName": CTFontCopyPostScriptName(font) as String,
            "familyName": CTFontCopyFamilyName(font) as String,
            "pointSize": Double((pt * 100).rounded() / 100),
            "source": resolved.source,
            "cells": thin,
            "smoothedCells": smoothed,
        ]
        if let sha = resolved.sha256 {
            entry["sha256"] = sha
        }
        return entry
    }
    var templates: [String: Any] = [
        "JetBrains Mono": templateFor(ResolvedFont(descriptor: jbDesc, source: "supplied file", sha256: actualSha))
    ]
    var missingCandidates: [String] = []
    let usualSpecs: [(String, [String])] = [
        ("Menlo", ["Menlo-Regular", "Menlo"]),
        ("SF Mono", ["SFMono-Regular", "SF Mono"]),
        ("Monaco", ["Monaco"]),
        ("Hack", ["Hack-Regular", "Hack"]),
    ]
    for (label, names) in usualSpecs {
        if let resolved = resolveNamedFont(label, candidates: names) {
            templates[label] = templateFor(resolved)
        } else {
            missingCandidates.append(label)
        }
    }
    out(serialize([
        "ttfPath": ttfPath,
        "sha256": actualSha,
        "family": CTFontCopyFamilyName(jbFont) as String,
        "postScriptName": CTFontCopyPostScriptName(jbFont) as String,
        "sample": sample,
        "cellWidth": cellWidth,
        "cellHeight": cellHeight,
        "pointSize": Double((jbPt * 100).rounded() / 100),
        "ligaturesProven": ligaturesProven,
        "glyphsOn": shapedOn.glyphs,
        "glyphsOff": shapedOff.glyphs,
        "bitmapShaOn": shapedOn.sha256,
        "bitmapShaOff": shapedOff.sha256,
        "fingerprint": fingerprint,
        "templates": templates,
        "missingCandidates": missingCandidates,
    ]))
default:
    fail("unknown command: \(arguments[1])")
}

