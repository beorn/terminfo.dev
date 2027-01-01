type Encoded =
  | null
  | boolean
  | string
  | number
  | { kind: "number" | "bigint" | "bytes"; value: string }
  | { kind: "undefined" | "function" | "accessor" }
  | { kind: "regexp"; value: string; flags: string }
  | { kind: "set"; values: Encoded[] }
  | { kind: "array"; values: Encoded[]; entries: Array<[string, Encoded]> }
  | { kind: "object"; entries: Array<[string, Encoded]> }

interface CallTiming {
  startedAtMs: number
  startedPerformanceMs: number
  settledAtMs?: number
  settledPerformanceMs?: number
}

interface Outcome {
  timing: CallTiming
  finished: boolean
  asynchronous: boolean
  value?: Encoded
  error?: { name: string; message: string }
}

interface CallbackCall extends Outcome {
  argument: number
  args: Encoded[]
  path: string
}

interface MethodCall extends Outcome {
  id: number
  path: string
  args: Encoded[]
  callbacks: CallbackCall[]
}

interface StoredCallLog {
  format: "viprobe.call-log"
  version: 1
  root: Encoded
  calls: MethodCall[]
}

const handleBrand = Symbol("CallLog")
export interface CallLog {
  readonly [handleBrand]: true
}

interface LogState {
  data: StoredCallLog
  started: boolean
  complete: boolean
}

const handles = new WeakMap<CallLog, LogState>()

function canonicalValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(canonicalValue)
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .flatMap((key) => {
        const member: unknown = Reflect.get(value, key)
        return member === undefined ? [] : [[key, canonicalValue(member)]]
      }),
  )
}

class CallLogHandle implements CallLog {
  readonly [handleBrand] = true

  constructor(state: LogState) {
    handles.set(this, state)
    Object.freeze(this)
  }

  toJSON(): unknown {
    const state = handles.get(this)
    if (!state?.complete) throw new IncompleteReplay("call log recording has not completed")
    return canonicalValue(state.data)
  }
}

export class IncompleteReplay extends Error {
  constructor(message: string) {
    super(`Incomplete: ${message}`)
    this.name = "IncompleteReplay"
  }
}

export function createCallLog(): CallLog {
  return new CallLogHandle({
    data: { format: "viprobe.call-log", version: 1, root: null, calls: [] },
    started: false,
    complete: false,
  })
}

function invalidArtifact(path: string, reason: string): never {
  throw new IncompleteReplay(`call log ${path}: ${reason}`)
}

function artifactObject(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalidArtifact(path, "expected object")
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) invalidArtifact(path, "unexpected prototype")
  if (Object.getOwnPropertySymbols(value).length) invalidArtifact(path, "symbol keys are not persisted fields")
  return Object.fromEntries(
    Object.entries(Object.getOwnPropertyDescriptors(value)).map(([key, descriptor]) => {
      if (!("value" in descriptor)) invalidArtifact(`${path}.${key}`, "persisted getters are not data")
      const member: unknown = descriptor.value
      return [key, member]
    }),
  )
}

function artifactKeys(value: Record<string, unknown>, path: string, required: string[], optional: string[] = []): void {
  const allowed = new Set([...required, ...optional])
  if (required.some((key) => !Object.hasOwn(value, key)) || Object.keys(value).some((key) => !allowed.has(key))) {
    invalidArtifact(path, "missing or unknown fields")
  }
}

function artifactArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) invalidArtifact(path, "expected array")
  if (
    Object.getPrototypeOf(value) !== Array.prototype ||
    Object.getOwnPropertySymbols(value).length ||
    Object.getOwnPropertyNames(value).length !== value.length + 1
  ) {
    invalidArtifact(path, "expected dense array data without extra fields")
  }
  return Array.from({ length: value.length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
    if (!descriptor || !("value" in descriptor)) {
      invalidArtifact(`${path}[${index}]`, "expected array data, not a getter or hole")
    }
    const member: unknown = descriptor.value
    return member
  })
}

function artifactString(value: unknown, path: string): string {
  if (typeof value !== "string") invalidArtifact(path, "expected string")
  return value
}

function artifactNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) invalidArtifact(path, "expected finite number")
  return value
}

function readEncoded(input: unknown, path: string, ancestors = new Set<object>()): Encoded {
  if (input === null || typeof input === "string" || typeof input === "boolean") return input
  if (typeof input === "number") return artifactNumber(input, path)
  const value = artifactObject(input, path)
  if (typeof input !== "object" || input === null || ancestors.has(input)) invalidArtifact(path, "cyclic encoding")
  ancestors.add(input)
  const nested = (item: unknown, name: string) => readEncoded(item, `${path}.${name}`, ancestors)
  const entries = (): Array<[string, Encoded]> => {
    const keys = new Set<string>()
    return artifactArray(value.entries, `${path}.entries`)
      .map((entry, index): [string, Encoded] => {
        const pair = artifactArray(entry, `${path}.entries[${index}]`)
        if (pair.length !== 2) invalidArtifact(path, "encoded entry must be a pair")
        const key = artifactString(pair[0], `${path}.entries[${index}].key`)
        if (keys.has(key)) invalidArtifact(path, `duplicate encoded key ${key}`)
        if (value.kind === "array" && (key === "length" || /^(0|[1-9][0-9]*)$/.test(key))) {
          invalidArtifact(path, "array extra entry overwrites indexed storage")
        }
        keys.add(key)
        return [key, nested(pair[1], `entries[${index}].value`)]
      })
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  }
  try {
    switch (value.kind) {
      case "undefined":
      case "function":
      case "accessor":
        artifactKeys(value, path, ["kind"])
        return { kind: value.kind }
      case "number":
      case "bigint":
      case "bytes": {
        artifactKeys(value, path, ["kind", "value"])
        const encoded = artifactString(value.value, `${path}.value`)
        if (value.kind === "number" && !["NaN", "Infinity", "-Infinity", "-0"].includes(encoded)) {
          invalidArtifact(path, "invalid special number")
        }
        if (value.kind === "bigint" && (!/^-?(0|[1-9][0-9]*)$/.test(encoded) || encoded === "-0")) {
          invalidArtifact(path, "invalid bigint")
        }
        if (value.kind === "bytes" && Buffer.from(encoded, "base64").toString("base64") !== encoded) {
          invalidArtifact(path, "invalid canonical base64")
        }
        return { kind: value.kind, value: encoded }
      }
      case "regexp": {
        artifactKeys(value, path, ["kind", "value", "flags"])
        const source = artifactString(value.value, `${path}.value`)
        const flags = artifactString(value.flags, `${path}.flags`)
        try {
          const expression = new RegExp(source, flags)
          if (expression.source !== source || expression.flags !== flags) invalidArtifact(path, "noncanonical regexp")
        } catch {
          invalidArtifact(path, "invalid regexp")
        }
        return { kind: "regexp", value: source, flags }
      }
      case "set":
        artifactKeys(value, path, ["kind", "values"])
        return {
          kind: "set",
          values: artifactArray(value.values, `${path}.values`).map((item, i) => nested(item, `values[${i}]`)),
        }
      case "array":
        artifactKeys(value, path, ["kind", "values", "entries"])
        return {
          kind: "array",
          values: artifactArray(value.values, `${path}.values`).map((item, i) => nested(item, `values[${i}]`)),
          entries: entries(),
        }
      case "object":
        artifactKeys(value, path, ["kind", "entries"])
        return { kind: "object", entries: entries() }
      default:
        return invalidArtifact(path, "unknown encoded value kind")
    }
  } finally {
    ancestors.delete(input)
  }
}

function readOutcome(value: Record<string, unknown>, path: string): Outcome {
  if (value.finished !== true || typeof value.asynchronous !== "boolean") {
    invalidArtifact(path, "unfinished or invalid outcome")
  }
  const timing = artifactObject(value.timing, `${path}.timing`)
  artifactKeys(timing, `${path}.timing`, ["startedAtMs", "startedPerformanceMs", "settledAtMs", "settledPerformanceMs"])
  const parsed: Outcome = {
    finished: true,
    asynchronous: value.asynchronous,
    timing: {
      startedAtMs: artifactNumber(timing.startedAtMs, `${path}.startedAtMs`),
      startedPerformanceMs: artifactNumber(timing.startedPerformanceMs, `${path}.startedPerformanceMs`),
      settledAtMs: artifactNumber(timing.settledAtMs, `${path}.settledAtMs`),
      settledPerformanceMs: artifactNumber(timing.settledPerformanceMs, `${path}.settledPerformanceMs`),
    },
  }
  if (Object.hasOwn(value, "value") === Object.hasOwn(value, "error")) {
    invalidArtifact(path, "requires exactly one value or error")
  }
  if (Object.hasOwn(value, "value")) parsed.value = readEncoded(value.value, `${path}.value`)
  else {
    const error = artifactObject(value.error, `${path}.error`)
    artifactKeys(error, `${path}.error`, ["name", "message"])
    parsed.error = {
      name: artifactString(error.name, `${path}.error.name`),
      message: artifactString(error.message, `${path}.error.message`),
    }
  }
  return parsed
}

function encodedMember(value: Encoded, key: string, path: string): Encoded {
  if (value === null || typeof value !== "object") return invalidArtifact(path, "method reference traverses a scalar")
  if (value.kind === "object" || value.kind === "array") {
    const entry = value.entries.find(([name]) => name === key)
    if (entry) return entry[1]
    if (value.kind === "array" && /^(0|[1-9][0-9]*)$/.test(key)) {
      const item = value.values[Number(key)]
      if (item !== undefined) return item
    }
  }
  const prototypes: Partial<Record<NonNullable<Exclude<Encoded, string | number | boolean>>["kind"], object>> = {
    object: Object.prototype,
    array: Array.prototype,
    set: Set.prototype,
    regexp: RegExp.prototype,
    bytes: Uint8Array.prototype,
  }
  const prototype = prototypes[value.kind]
  const descriptor = prototype && Object.getOwnPropertyDescriptor(prototype, key)
  if (descriptor && typeof descriptor.value === "function") return { kind: "function" }
  if (descriptor?.get) return { kind: "accessor" }
  return invalidArtifact(path, `missing encoded member ${key}`)
}

/**
 * Validate the whole artifact before handing out an opaque handle or projected data.
 * Projection uses frozen inert views: function/accessor => {kind}; RegExp =>
 * {kind:"regexp",source,flags}; Set => {kind:"set",values}; bytes =>
 * {kind:"bytes",length,base64}. Arrays/objects are recursively frozen. These
 * display-only snapshots never expose captured code, live instances or replay.
 * Observer errors propagate unchanged and stop further delivery.
 */
export function readCallLog(
  input: unknown,
  options?: {
    readonly onOperation?: (operation: {
      readonly path: string
      readonly args: readonly unknown[]
      readonly outcome: {
        readonly asynchronous: boolean
        readonly timing: {
          readonly startedAtMs: number
          readonly startedPerformanceMs: number
          readonly settledAtMs: number
          readonly settledPerformanceMs: number
        }
      } & ({ readonly value: unknown } | { readonly error: { readonly name: string; readonly message: string } })
    }) => void
  },
): CallLog {
  const value = artifactObject(input, "artifact")
  artifactKeys(value, "artifact", ["format", "version", "root", "calls"])
  if (value.format !== "viprobe.call-log" || value.version !== 1) {
    invalidArtifact("artifact", "unsupported format or version")
  }
  const root = readEncoded(value.root, "root")
  if (root === null || typeof root !== "object" || !["object", "array", "set", "bytes", "regexp"].includes(root.kind)) {
    invalidArtifact("root", "recorded context must be an object")
  }
  const calls = artifactArray(value.calls, "calls").map((item, id): MethodCall => {
    const path = `calls[${id}]`
    const call = artifactObject(item, path)
    artifactKeys(
      call,
      path,
      ["id", "path", "args", "callbacks", "timing", "finished", "asynchronous"],
      ["value", "error"],
    )
    if (call.id !== id) invalidArtifact(path, "call IDs must match their ordered position")
    const method = artifactString(call.path, `${path}.path`)
    if (!method.startsWith("context.")) invalidArtifact(path, "invalid method path")
    const args = artifactArray(call.args, `${path}.args`).map((arg, i) => readEncoded(arg, `${path}.args[${i}]`))
    const callbacks = artifactArray(call.callbacks, `${path}.callbacks`).map((item, index): CallbackCall => {
      const callbackPath = `${path}.callbacks[${index}]`
      const callback = artifactObject(item, callbackPath)
      artifactKeys(
        callback,
        callbackPath,
        ["argument", "args", "path", "timing", "finished", "asynchronous"],
        ["value", "error"],
      )
      const argument = artifactNumber(callback.argument, `${callbackPath}.argument`)
      const target = args[argument]
      if (
        !Number.isSafeInteger(argument) ||
        argument < 0 ||
        !target ||
        typeof target !== "object" ||
        target.kind !== "function"
      ) {
        invalidArtifact(callbackPath, "callback must reference a function argument")
      }
      if (callback.path !== `${method}#${id}.callback${index}`) invalidArtifact(callbackPath, "invalid callback path")
      return {
        ...readOutcome(callback, callbackPath),
        argument,
        path: callback.path,
        args: artifactArray(callback.args, `${callbackPath}.args`).map((arg, i) =>
          readEncoded(arg, `${callbackPath}.args[${i}]`),
        ),
      }
    })
    return { ...readOutcome(call, path), id, path: method, args, callbacks }
  })
  // Validate every graph reference before exposing a handle or any replay callback.
  for (const call of calls) {
    let receiver: Encoded = root
    let memberPath = call.path.slice("context.".length)
    for (const reference of call.path.matchAll(/#([0-9]+)/g)) {
      const parent = calls[Number(reference[1])]
      if (!parent || parent.id >= call.id || !call.path.startsWith(`${parent.path}#${parent.id}.`)) {
        invalidArtifact(call.path, "dangling or forward call reference")
      }
      const suffix = call.path.slice((reference.index ?? 0) + reference[0].length)
      const result = /^\.result(?=\.|#|$)/.exec(suffix)
      const callback = /^\.callback([0-9]+)\.arg([0-9]+)(?=\.|#|$)/.exec(suffix)
      const target = result
        ? parent.value
        : callback
          ? parent.callbacks[Number(callback[1])]?.args[Number(callback[2])]
          : undefined
      if (target === undefined) invalidArtifact(call.path, "invalid outcome or callback argument reference")
      receiver = target
      const remainder = suffix.slice((result ?? callback)?.[0].length ?? 0)
      if (remainder !== "" && !remainder.startsWith(".")) invalidArtifact(call.path, "reference has no member path")
      memberPath = remainder === "" ? "" : remainder.slice(1)
    }
    const accessor = memberPath.endsWith("#get")
    if (accessor) memberPath = memberPath.slice(0, -4)
    if (memberPath !== "") {
      for (const member of memberPath.split(".")) receiver = encodedMember(receiver, member, call.path)
    }
    if (receiver === null || typeof receiver !== "object" || receiver.kind !== (accessor ? "accessor" : "function")) {
      invalidArtifact(call.path, "method path does not identify a callable member")
    }
  }
  if (options?.onOperation) {
    // Build every view before callback zero, so a failed projection cannot leak a prefix.
    const operations = calls.map((call) => {
      const timing = Object.freeze({
        startedAtMs: call.timing.startedAtMs,
        startedPerformanceMs: call.timing.startedPerformanceMs,
        settledAtMs: artifactNumber(call.timing.settledAtMs, call.path),
        settledPerformanceMs: artifactNumber(call.timing.settledPerformanceMs, call.path),
      })
      const outcome = call.error
        ? { error: Object.freeze({ ...call.error }) }
        : call.value === undefined
          ? invalidArtifact(call.path, "completed projection has no outcome")
          : { value: decodeValue(call.value, true) }
      return Object.freeze({
        path: call.path,
        args: Object.freeze(call.args.map((arg) => decodeValue(arg, true))),
        outcome: Object.freeze({ ...outcome, asynchronous: call.asynchronous, timing }),
      })
    })
    for (const operation of operations) options.onOperation(operation)
  }
  return new CallLogHandle({
    data: { format: "viprobe.call-log", version: 1, root, calls },
    started: true,
    complete: true,
  })
}

function namedError(error: unknown): { name: string; message: string } {
  return error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: "ThrownValue", message: String(error) }
}

function restoredError(error: { name: string; message: string }): Error {
  const constructors: Record<string, new (message: string) => Error> = {
    Error,
    TypeError,
    RangeError,
    SyntaxError,
    ReferenceError,
    URIError,
    EvalError,
  }
  const Constructor = constructors[error.name] ?? Error
  const restored = new Constructor(error.message)
  restored.name = error.name
  return restored
}

function promise(value: unknown): value is Promise<unknown> {
  return value instanceof Promise
}

function startTiming(): CallTiming {
  return { startedAtMs: Date.now(), startedPerformanceMs: performance.now() }
}

function settleTiming(timing: CallTiming): void {
  timing.settledAtMs = Date.now()
  timing.settledPerformanceMs = performance.now()
}

function decodeValue(value: Encoded, projection = false): unknown {
  const decode = (entry: Encoded) => decodeValue(entry, projection)
  if (value === null || typeof value !== "object") return value
  switch (value.kind) {
    case "undefined":
      return undefined
    case "number":
      return Number(value.value)
    case "bigint":
      return BigInt(value.value)
    case "function":
      if (projection) return Object.freeze({ kind: "function" })
      return () => {
        throw new Error("Replay method escaped its decorator")
      }
    case "accessor":
      if (projection) return Object.freeze({ kind: "accessor" })
      throw new Error("Unknown scratch value kind accessor")
    case "regexp":
      if (projection) return Object.freeze({ kind: "regexp", source: value.value, flags: value.flags })
      return new RegExp(value.value, value.flags)
    case "set":
      if (projection) return Object.freeze({ kind: "set", values: Object.freeze(value.values.map(decode)) })
      return new Set(value.values.map(decode))
    case "bytes":
      if (projection) {
        return Object.freeze({ kind: "bytes", length: Buffer.from(value.value, "base64").length, base64: value.value })
      }
      return new Uint8Array(Buffer.from(value.value, "base64"))
    case "array": {
      const array = Object.assign(
        value.values.map(decode),
        Object.fromEntries(value.entries.map(([key, entry]) => [key, decode(entry)])),
      )
      return projection ? Object.freeze(array) : array
    }
    case "object": {
      const restored: Record<string, unknown> = {}
      for (const [key, entry] of value.entries) {
        if (!projection && entry !== null && typeof entry === "object" && entry.kind === "accessor") {
          Object.defineProperty(restored, key, {
            enumerable: true,
            configurable: true,
            get() {
              throw new Error("Replay accessor escaped its decorator")
            },
          })
        } else {
          Object.defineProperty(restored, key, {
            enumerable: true,
            configurable: true,
            writable: true,
            value: decode(entry),
          })
        }
      }
      return projection ? Object.freeze(restored) : restored
    }
    default:
      throw new Error("Unknown scratch value kind")
  }
}

/**
 * The evidence a live recording has settled so far, as an artifact `readCallLog` accepts.
 *
 * A callback abandoned at its wall never reaches `finish`, so its log stays incomplete and
 * `toJSON` refuses it. The calls that settled before the wall are still real measurements, so
 * project those. A live log can hold an unfinished call *before* settled ones: `matchResponse`
 * records itself, then runs the write callback that belongs to the same operation. The reader
 * requires every id to equal its position and every `#<id>` reference to name an earlier call,
 * so the settled calls are renumbered and their references rewritten; a call whose parent did not
 * settle is dropped with it.
 */
export function snapshotCallLog(log: CallLog): unknown {
  const state = handles.get(log)
  if (!state) throw new IncompleteReplay("call log handle required; persisted data must be validated first")
  const settled = canonicalValue(state.data) as {
    calls: Array<
      {
        path: string
        finished: boolean
        callbacks: Array<{ path: string; finished: boolean }>
      } & Record<string, unknown>
    >
  }
  const renumbered = new Map<number, number>()
  const kept: Array<{ call: (typeof settled.calls)[number]; index: number }> = []
  settled.calls.forEach((call, index) => {
    if (!call.finished || !call.callbacks.every((callback) => callback.finished)) return
    const parents = [...call.path.matchAll(/#([0-9]+)/g)].map((reference) => Number(reference[1]))
    if (parents.some((parent) => !renumbered.has(parent))) return
    renumbered.set(index, kept.length)
    kept.push({ call, index })
  })
  const rewrite = (path: string) =>
    path.replace(/#([0-9]+)/g, (match, id: string) => {
      const mapped = renumbered.get(Number(id))
      return mapped === undefined ? match : "#" + mapped
    })
  const calls = kept.map(({ call, index }) => {
    const id = renumbered.get(index)
    if (id === undefined) {
      throw new IncompleteReplay("call log calls[" + index + "]: a settled call has no projected position")
    }
    return {
      ...call,
      id,
      path: rewrite(call.path),
      callbacks: call.callbacks.map((callback) => ({ ...callback, path: rewrite(callback.path) })),
    }
  })
  return { ...settled, calls }
}

/**
 * How far a live recording has got, read in place (34645). `recordCall` pushes each call before its
 * method runs, and each callback before its body runs, so `started` grows the moment any operation
 * begins and never shrinks; `unsettled` counts the ones not yet finished. Equal `started` across an
 * interval with nothing unsettled at either end means no operation began or was in flight in it.
 * Only meaningful against the same handle: two logs with equal counts say nothing about each other.
 */
export function callLogProgress(log: CallLog): { readonly started: number; readonly unsettled: number } {
  const state = handles.get(log)
  if (!state) throw new IncompleteReplay("call log handle required; persisted data must be validated first")
  let started = 0
  let unsettled = 0
  for (const call of state.data.calls) {
    started += 1 + call.callbacks.length
    if (!call.finished) unsettled++
    for (const callback of call.callbacks) if (!callback.finished) unsettled++
  }
  return { started, unsettled }
}

/**
 * Plain data: bytes, or arrays and plain objects whose own properties are all data holding primitives or plain
 * data. A recorder hands it back unwrapped. Reading it logs nothing (only calls and accessors are logged), so
 * replay is unchanged, and built-ins that refuse a proxy (structuredClone, TextDecoder) still accept it.
 */
function inert(value: object, seen = new Set<object>()): boolean {
  if (value instanceof Uint8Array) return true
  const prototype: unknown = Object.getPrototypeOf(value)
  if (Array.isArray(value) ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
    return false
  }
  if (seen.has(value)) return false
  seen.add(value)
  try {
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
      if (!("value" in descriptor)) return false
      const member: unknown = descriptor.value
      if (typeof member === "function") return false
      if (member !== null && typeof member === "object" && !inert(member, seen)) return false
    }
    return true
  } finally {
    seen.delete(value)
  }
}

/**
 * Name the two recorded calls behind one comparison: `read` is a value a call returned, or an object inside it, and
 * `sent` the first argument the caller gave the call that caused it. The answer is their ids in the log. An object is
 * found by identity, never by its contents; a string or a number only when exactly one call after `sent` returned it. One call that
 * took `sent` and returned `read` stands there twice, and so does the reading call when `sent` is left out.
 * Undefined when the log does not settle it.
 */
export type LocateCalls = (read: object | string | number, sent?: string) => { sent: number; read: number } | undefined

/** Whether an object lies somewhere inside a decoded outcome, by identity. Decoded outcomes are never cyclic. */
function holds(whole: unknown, part: object): boolean {
  if (whole === part) return true
  if (whole === null || typeof whole !== "object" || whole instanceof Uint8Array) return false
  return Object.values(Object.getOwnPropertyDescriptors(whole)).some((member) => holds(member.value, part))
}

export function withCallLog<Subject extends object>(
  subject: Subject,
  options: { mode: "record"; log: CallLog },
): { context: Subject; finish: () => void; abandon: () => void }
export function withCallLog<Subject extends object>(
  subject: null,
  options: { mode: "replay"; log: CallLog },
): { context: Subject; finish: () => void; abandon: () => void; locate: LocateCalls }
export function withCallLog<Subject extends object>(
  subject: Subject | null,
  options: { mode: "record" | "replay"; log: CallLog },
): { context: Subject; finish: () => void; abandon: () => void; locate: LocateCalls } {
  const { mode } = options
  const state = handles.get(options.log)
  if (!state) throw new IncompleteReplay("call log handle required; persisted data must be validated first")
  const log = state.data
  const originals = new WeakMap<object, object>()
  const replayed: Array<{ call: MethodCall; value: unknown }> = []
  let cursor = 0
  let pending = 0
  let closed = false
  let failure: IncompleteReplay | undefined

  function incomplete(message: string): never {
    failure ??= new IncompleteReplay(message)
    throw failure
  }

  function encode(input: unknown, seen = new Set<object>()): Encoded {
    const value = input && typeof input === "object" ? (originals.get(input) ?? input) : input
    if (value === null || typeof value === "string" || typeof value === "boolean") return value
    if (typeof value === "number") {
      if (Object.is(value, -0)) return { kind: "number", value: "-0" }
      return Number.isFinite(value) ? value : { kind: "number", value: String(value) }
    }
    if (typeof value === "undefined") return { kind: "undefined" }
    if (typeof value === "bigint") return { kind: "bigint", value: String(value) }
    if (typeof value === "function") return { kind: "function" }
    if (typeof value !== "object") return incomplete(`call log cannot encode ${typeof value}`)
    if (seen.has(value)) return incomplete("call log cannot encode cyclic values")
    seen.add(value)
    try {
      if (value instanceof RegExp) return { kind: "regexp", value: value.source, flags: value.flags }
      if (value instanceof Set) {
        return { kind: "set", values: [...Set.prototype.values.call(value)].map((item) => encode(item, seen)) }
      }
      if (value instanceof Uint8Array) return { kind: "bytes", value: Buffer.from(value).toString("base64") }
      if (Array.isArray(value)) {
        return {
          kind: "array",
          values: (Array.prototype.map<Encoded>).call(value, (item: unknown) => encode(item, seen)),
          entries: Object.entries(value)
            .filter(([key]) => !/^(0|[1-9][0-9]*)$/.test(key))
            .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
            .map(([key, entry]) => [key, encode(entry, seen)]),
        }
      }
      const prototype: unknown = Object.getPrototypeOf(value)
      if (prototype !== Object.prototype && prototype !== null) {
        return incomplete(`call log cannot encode prototype ${Object.prototype.toString.call(value)}`)
      }
      return {
        kind: "object",
        entries: Object.entries(Object.getOwnPropertyDescriptors(value))
          .filter(([, descriptor]) => descriptor.enumerable)
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
          .map(([key, descriptor]) => [
            key,
            "value" in descriptor ? encode(descriptor.value, seen) : { kind: "accessor" },
          ]),
      }
    } finally {
      seen.delete(value)
    }
  }

  const decode = (value: Encoded) => decodeValue(value)

  // Recording must never change what the recorded caller observes (#30932 S3: a throw here turned live headless
  // rows probe-invalid). A value the log cannot hold poisons the log instead: the caller keeps the live value, and
  // finish() throws, so no incomplete log is ever kept.
  function record(value: unknown): Encoded {
    try {
      return encode(value)
    } catch (error) {
      if (!(error instanceof IncompleteReplay)) throw error
      failure ??= error
      return { kind: "undefined" }
    }
  }

  function finishOutcome(outcome: Outcome, value: unknown): unknown {
    outcome.value = record(value)
    outcome.finished = true
    settleTiming(outcome.timing)
    return value
  }

  function failOutcome(outcome: Outcome, error: unknown): never {
    outcome.error = namedError(error)
    outcome.finished = true
    settleTiming(outcome.timing)
    throw error
  }

  function settle(outcome: Outcome, work: () => unknown): unknown {
    let value: unknown
    try {
      value = work()
    } catch (error) {
      return failOutcome(outcome, error)
    }
    if (!promise(value)) return finishOutcome(outcome, value)
    outcome.asynchronous = true
    pending++
    return value
      .then(
        (result) => finishOutcome(outcome, result),
        (error) => failOutcome(outcome, error),
      )
      .finally(() => {
        pending--
      })
  }

  function recordCall(
    target: unknown,
    method: (...args: unknown[]) => unknown,
    path: string,
    args: unknown[],
  ): unknown {
    if (closed) return incomplete(`recording session already finished: ${path}`)
    const timing = startTiming()
    const call: MethodCall = {
      id: log.calls.length,
      path,
      args: args.map((value) => record(value)),
      timing,
      finished: false,
      asynchronous: false,
      callbacks: [],
    }
    log.calls.push(call)
    const supplied = args.map((value, argument) => {
      if (typeof value !== "function") return value
      return (...callbackArgs: unknown[]) => {
        if (closed) return incomplete(`recording session already finished: ${path}`)
        const callback: CallbackCall = {
          argument,
          args: callbackArgs.map((entry) => record(entry)),
          path: `${path}#${call.id}.callback${call.callbacks.length}`,
          timing: startTiming(),
          finished: false,
          asynchronous: false,
        }
        call.callbacks.push(callback)
        return settle(callback, () =>
          Reflect.apply(
            value,
            undefined,
            callbackArgs.map((entry, index) => wrap(entry, `${callback.path}.arg${index}`)),
          ),
        )
      }
    })
    const result = settle(call, () => Reflect.apply(method, target, supplied))
    const resultPath = `${path}#${call.id}.result`
    return promise(result) ? result.then((value) => wrap(value, resultPath)) : wrap(result, resultPath)
  }

  function replayCallback(callback: CallbackCall, args: unknown[]): unknown {
    const work = args[callback.argument]
    if (typeof work !== "function") return incomplete(`missing callback argument at ${callback.path}`)
    const callbackArgs = callback.args.map((entry, index) => wrap(decode(entry), `${callback.path}.arg${index}`))
    const acceptError = (error: unknown) => {
      if (!callback.error || JSON.stringify(namedError(error)) !== JSON.stringify(callback.error)) {
        return incomplete(`callback outcome changed at ${callback.path}: ${String(error)}`)
      }
    }
    const acceptValue = (value: unknown) => {
      if (callback.error) return incomplete(`callback no longer throws at ${callback.path}`)
      if (JSON.stringify(encode(value)) !== JSON.stringify(callback.value)) {
        return incomplete(`callback outcome changed at ${callback.path}`)
      }
      return value
    }
    let result: unknown
    try {
      result = Reflect.apply(work, undefined, callbackArgs)
    } catch (error) {
      return acceptError(error)
    }
    if (promise(result) !== callback.asynchronous) return incomplete(`callback async shape changed at ${callback.path}`)
    if (promise(result)) return result.then(acceptValue, acceptError)
    return acceptValue(result)
  }

  function replayCallOutcome(path: string, args: unknown[]): unknown {
    const call = log.calls[cursor]
    if (!call) return incomplete(`missing call ${cursor}: ${path}`)
    if (call.path !== path) return incomplete(`method ${cursor}: expected ${call.path}, received ${path}`)
    if (JSON.stringify(call.args) !== JSON.stringify(args.map((value) => encode(value)))) {
      return incomplete(`arguments at call ${cursor}: ${path}`)
    }
    if (!call.finished) return incomplete(`unfinished call ${cursor}: ${path}`)
    cursor++
    const result = () => {
      if (call.error) throw restoredError(call.error)
      if (call.value === undefined) return incomplete(`missing outcome at call ${call.id}: ${path}`)
      const value = decode(call.value)
      replayed.push({ call, value })
      return wrap(value, `${path}#${call.id}.result`)
    }
    if (call.asynchronous) {
      return (async () => {
        for (const callback of call.callbacks) await replayCallback(callback, args)
        return result()
      })()
    }
    for (const callback of call.callbacks) {
      if (callback.asynchronous) return incomplete(`detached async callback unsupported at ${callback.path}`)
      replayCallback(callback, args)
    }
    return result()
  }

  function replayCall(path: string, args: unknown[]): unknown {
    if (closed) return incomplete(`replay session already finished: ${path}`)
    const result = replayCallOutcome(path, args)
    if (promise(result)) {
      pending++
      return result.finally(() => {
        pending--
      })
    }
    return result
  }

  const locate: LocateCalls = (read, sent) => {
    if (mode !== "replay") throw new Error("Only a replay can locate the calls behind a reading")
    const plain = typeof read === "string" || typeof read === "number"
    const part = plain ? read : (originals.get(read) ?? read)
    const whole = replayed.filter(({ value }) => value === part)
    const readers =
      whole.length > 0 || typeof part !== "object" ? whole : replayed.filter(({ value }) => holds(value, part))
    const pairs = readers.flatMap(({ call }) => {
      if (sent === undefined) return [{ sent: call.id, read: call.id }]
      // A call that runs its caller's write inside itself has the lower id, and it is the one that did both.
      const sender = log.calls.findLast(
        ({ id, path, args }) => args[0] === sent && (id <= call.id || path.startsWith(`${call.path}#${call.id}.`)),
      )
      return sender === undefined ? [] : [{ sent: Math.min(sender.id, call.id), read: call.id }]
    })
    return pairs.length === 1 ? pairs[0] : undefined
  }

  function wrap(value: unknown, path: string): unknown {
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return value
    // Bytes are data, logged whole as `bytes`; they have no calls to record. A proxy around them is not a typed array
    // to built-ins (TextDecoder.decode refuses it), so wrapping would change what the recorded caller observes
    // (#30932 S3: headless key and mouse encoders return bytes).
    if (value instanceof Uint8Array || inert(value)) return value
    const proxy = new Proxy(value, {
      apply(target, receiver, args: unknown[]) {
        return mode === "record"
          ? recordCall(receiver, target as (...args: unknown[]) => unknown, path, args)
          : replayCall(path, args)
      },
      get(target, property) {
        const memberPath = `${path}.${typeof property === "symbol" ? String(property) : property}`
        const descriptor = Object.getOwnPropertyDescriptor(target, property)
        if (descriptor && !("value" in descriptor)) {
          return mode === "record"
            ? recordCall(target, descriptor.get ?? (() => undefined), `${memberPath}#get`, [])
            : replayCall(`${memberPath}#get`, [])
        }
        const member: unknown = Reflect.get(target, property, target)
        if (typeof member === "function") {
          return (...args: unknown[]) =>
            mode === "record"
              ? recordCall(target, member as (...args: unknown[]) => unknown, memberPath, args)
              : replayCall(memberPath, args)
        }
        return wrap(member, memberPath)
      },
    })
    originals.set(proxy, value)
    return proxy
  }

  if (mode === "record") {
    if (!subject || typeof subject !== "object") {
      throw new IncompleteReplay("record mode requires a live object context")
    }
    if (state.started) throw new IncompleteReplay("record mode requires a fresh call log")
    state.started = true
    log.root = record(subject)
  } else {
    if (subject !== null) throw new Error("Replay refuses a live subject")
    if (!state.complete) throw new IncompleteReplay("replay requires a completed call log")
  }
  const context = wrap(mode === "record" ? subject : decode(log.root), "context") as Subject
  let abandoned = false
  return {
    context,
    locate,
    abandon() {
      abandoned = true
      closed = true
    },
    finish() {
      if (abandoned) {
        closed = true
        return
      }
      if (failure) throw failure
      if (
        pending ||
        log.calls.some((call) => !call.finished || call.callbacks.some((callback) => !callback.finished))
      ) {
        incomplete("call log has unfinished asynchronous calls")
      }
      if (mode === "replay" && cursor !== log.calls.length) incomplete(`${log.calls.length - cursor} unconsumed calls`)
      if (mode === "record") state.complete = true
      closed = true
    },
  }
}
