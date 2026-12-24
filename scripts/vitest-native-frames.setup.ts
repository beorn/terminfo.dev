import { afterEach } from "vitest"

/**
 * A time-out in an it.each test can carry Bun's stack line "at forEach (native:1:11)". Vitest 5.1.2 takes "native" for a
 * file, finds this repo's native/ folder and dies of EISDIR while it reports the failure, so the reason is lost and
 * other results with it (#44175). Its onStackTrace option filters only after that read, so the line goes here.
 */
afterEach(({ task }) => {
  for (const error of task.result?.errors ?? []) {
    if (error.stack) error.stack = error.stack.replace(/^ *at .*\bnative:\d+:\d+\)?$\n?/gm, "")
  }
})
