import type { Mock } from 'vitest'

/**
 * A `routeAgentEdit` stand-in for suites that mock the session router.
 *
 * - Runs the caller's content check (`refuseOps`), then `target` with the
 *   router's other arguments.
 * - Has no access gate: the real router's order (gate, then check) is tested
 *   in `session-router.test.ts`.
 */
export function routeAgentEditRunningContentCheck(target: Mock): (...a: unknown[]) => Promise<unknown> {
  return async (...a: unknown[]) => {
    const refuseOps = a[4] as ((ops: unknown) => Promise<void>) | undefined
    await refuseOps?.(a[3])
    return target(...a.slice(0, 4))
  }
}
