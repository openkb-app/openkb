/** What the full-page error boundary shows for an error. */
export interface ErrorPageState {
  /** 401/403/404, another 4xx, or a 5xx; anything else is 500. */
  status: number
  /** Why a 4xx was refused, in the words the route answered; empty otherwise. */
  reason: string
}

/**
 * Maps an error to the status and refusal reason `ErrorState` shows.
 *
 * A 4xx keeps its status message: routes write it for the reader, e.g. a
 * bundle export over its size cap (413). An outage shows no server text.
 */
export function errorPageState(error: { statusCode?: unknown, statusMessage?: unknown } | null | undefined): ErrorPageState {
  const code = Number(error?.statusCode)
  if (code >= 400 && code < 500) {
    const reason = typeof error?.statusMessage === 'string' ? error.statusMessage : ''
    return { status: code, reason }
  }
  if (code >= 500) {
    return { status: code, reason: '' }
  }
  return { status: 500, reason: '' }
}
