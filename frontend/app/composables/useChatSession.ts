// Explicit imports, not Nuxt auto-imports: the composable is exercised by its
// own vitest suite outside a Nuxt app.
import { computed, ref, type Ref } from 'vue'
import { Chat } from '@ai-sdk/vue'
import { DefaultChatTransport } from 'ai'
import type { UIMessage } from 'ai'
import { SCOPE_ALL } from '#shared/utils/chat-scope'

// The errors are message keys: the session runs outside a component setup, so
// the surface showing the error translates it.

/** What the reader is told when the chat endpoint itself did not answer. */
export const TRANSPORT_ERROR = 'chat.error.transport'

/** The same, for the one status a reader can act on. */
export const AUTH_ERROR = 'chat.error.auth'

/** What the reader is told when the endpoint refused the turn as sent. */
export const REQUEST_ERROR = 'chat.error.request'

/**
 * One conversation's worth of state. Every caller that wants a thread of its
 * own — the search page's AI answer — calls this; the chat panel asks for
 * the shared one below.
 *
 * All of them talk to the same endpoint and owe the reader the same three
 * outcomes: an answer, a log-in prompt, or a sentence saying why there is no
 * answer.
 */
export function useChatSession() {
  /** The status of the last response that was not OK. */
  const httpStatus = ref<number | null>(null)

  const chat = new Chat<UIMessage>({
    transport: new DefaultChatTransport({
      api: '/api/chat',
      headers: async () => ({ 'X-CSRF-Token': await csrfToken() }),
      fetch: async (input, init) => {
        httpStatus.value = null
        let response: Response
        try {
          response = await globalThis.fetch(input, init)
        }
        catch (err) {
          // The composer's stop button aborts the request: the reader's own
          // doing, so the abort reaches the SDK as itself.
          if (init?.signal?.aborted) throw err
          throw new Error(TRANSPORT_ERROR)
        }
        if (response.ok) return response
        httpStatus.value = response.status
        // The SDK throws with the response body — a JSON blob or an HTML error
        // page, neither of which is a sentence to show a reader. A refused
        // turn is not an outage: retrying the same request changes nothing.
        if (response.status === 401) throw new Error(AUTH_ERROR)
        if (response.status === 400) throw new Error(REQUEST_ERROR)
        throw new Error(TRANSPORT_ERROR)
      },
    }),
  })

  return {
    chat,
    // Reactive proxies — Vue tracks via the VueChatState ref.
    messages: computed(() => chat.messages),
    status: computed(() => chat.status),
    /**
     * The proxy refused the turn, so the reader has somewhere to go. Read off
     * the failed turn, so logging in elsewhere and asking again clears it.
     */
    needsAuth: computed(() => httpStatus.value === 401 && chat.status === 'error'),
    /**
     * Why the last turn was not answered: a message key of the errors above,
     * or the sentence of the stream's `error` part.
     */
    error: computed(() => chat.error?.message ?? null),
    /**
     * Drops the thread, stopping the turn in flight first: a running stream
     * keeps writing into `messages`. `error` is get-only; the SDK clears it
     * with the status.
     */
    clear: () => {
      void chat.stop()
      chat.messages = []
      chat.clearError()
    },
  }
}

type ChatSession = ReturnType<typeof useChatSession>

/**
 * The reader's place in the panel that is not in the thread: what they have
 * typed and not sent, how far down they have read, what they scoped the
 * retrieval to, and the scope each question went out under — one entry per
 * question, in the order they were sent, `null` for the whole knowledge base.
 */
type PanelSession = ChatSession & {
  unsent: Ref<string>
  /** Where the reader had scrolled up to; `null` while they are at the end. */
  scrollTop: Ref<number | null>
  scope: Ref<string>
  askedScopes: Ref<Array<string | null>>
}

let panelSession: PanelSession | null = null

const newPanelSession = (): PanelSession => ({
  ...useChatSession(),
  unsent: ref(''),
  scrollTop: ref<number | null>(null),
  scope: ref(SCOPE_ALL),
  askedScopes: ref([]),
})

/**
 * The chat panel's conversation: one per app, so everything that unmounts the
 * panel leaves it standing — crossing `lg`, the pane going to review, and every
 * navigation. Module scope is per-app in the browser; a server render gets a
 * throwaway of its own.
 */
export function useChatPanelSession(): PanelSession {
  if (import.meta.server) return newPanelSession()
  return (panelSession ??= newPanelSession())
}
