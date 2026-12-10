/**
 * Quote one value for a POSIX shell line: the launch wrapper can contain paths with shell metacharacters.
 * A leaf module with no imports, so a launcher can quote without loading daemon-client.ts and, through it,
 * serve.ts (#41973: owned-terminal → rex-session-launch → daemon-client → serve evaluated serve.ts before a
 * caller could set its bundled-suite global, and terminfo main's serve.test.ts went 81 of 94 red).
 */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}
