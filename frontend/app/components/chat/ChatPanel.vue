<script setup lang="ts">
/**
 * The Ask OpenKnowledgebase conversation as a plain column: header band,
 * message scroller, composer. The page's side pane renders it from `lg`, the
 * slideover below that.
 */
import type { UIMessage } from 'ai'
import { useI18n } from 'vue-i18n'
import { backendUrl } from '#shared/utils/user'
import { SCOPE_ALL, scopeLabel } from '#shared/utils/chat-scope'
import type { Grounding } from '~/utils/chat-answer'
import type { Receipt } from '~/utils/chat-receipt'

const emit = defineEmits<{ close: [] }>()

const { t, te } = useI18n()

const { draft, closeChat, takeChatFocus, wide, chatEnlarged, toggleChatEnlarged } = useSidePane()

/** Escape returns an enlarged chat to the side bar, giving the page back. */
function returnEnlargedChatToSideBarOnEscape(ev: KeyboardEvent) {
  if (ev.key !== 'Escape' || !chatEnlarged.value) return
  ev.stopPropagation()
  toggleChatEnlarged()
}

// `unsent` and `scrollTop` outlive this component, because the pane it renders
// in remounts with the page: what is half-typed and where the reader had read
// to are as much the conversation as its messages are.
const { chat, messages, status, needsAuth, error, clear, unsent: prompt, scrollTop, scope, askedScopes } = useChatPanelSession()

// A refused log-in has its own alert with somewhere to go, so it is not also
// worded as a failed turn.
const turnError = computed(() => (needsAuth.value ? null : error.value))

/** A turn is on its way: asked for, or arriving. */
const busy = computed(() => status.value === 'streaming' || status.value === 'submitted')

const suggestions = computed(() => [
  t('chat.panel.suggestionArchitecture'),
  t('chat.panel.suggestionThisWeek'),
])

const { spaces } = useSpaces()

// A scope naming a space this reader cannot see is a narrowing that answers
// nothing, so it widens back out — once a loaded list says it is one.
watch([scope, spaces], ([picked, seen]) => {
  if (picked === SCOPE_ALL || !seen.length) return
  if (!seen.some(space => space.slug === picked)) scope.value = SCOPE_ALL
}, { immediate: true })

const sendTurn = useChatAsk()

function send(text: string) {
  void sendTurn(text)
}

function submit() {
  const text = prompt.value.trim()
  if (!text) return
  prompt.value = ''
  send(text)
}

function ask(text: string) {
  if (busy.value) return
  send(text)
}

/**
 * Per answer: its question, whether it is a comment turn, and the scope it was
 * sent with (not the picker's current one).
 */
const questions = computed(() => {
  const asked = new Map<string, {
    text: string
    scopeName: string | null
    commentTurn: boolean
  }>()
  let text = ''
  let scopeName: string | null = null
  let commentTurn = false
  let sent = 0
  for (const m of messages.value) {
    if (m.role === 'user') {
      text = textFor(m)
      scopeName = askedScopes.value[sent++] ?? null
      commentTurn = isCommentTurn(m)
    }
    else asked.set(m.id, { text, scopeName, commentTurn })
  }
  return asked
})

/**
 * Each answer's receipt, by message id: the receipt, and whether it is shown.
 *
 * A "Nothing changed" receipt is shown once the answer ended, so a write still
 * to come does not flip it.
 */
const receiptsByMessage = computed(() => {
  const receipts = new Map<string, { receipt: Receipt | null, shown: boolean }>()
  for (const m of messages.value) {
    if (m.role !== 'assistant') continue
    const commentTurn = questions.value.get(m.id)?.commentTurn ?? false
    const receipt = receiptForToolRuns(toolRunsFor(m), commentTurn)
    const ended = !(busy.value && m.id === lastMessageId.value)
    receipts.set(m.id, { receipt, shown: ended || receipt?.changed === true })
  }
  return receipts
})

/** What the turn changed, as shown, or null. */
function shownReceiptFor(m: UIMessage): Receipt | null {
  const entry = receiptsByMessage.value.get(m.id)
  return entry?.shown ? entry.receipt : null
}

/** The grounding the answer shows: none for a turn that wrote, which shows its receipt instead. */
function shownGroundingFor(m: UIMessage): Grounding | null {
  return receiptsByMessage.value.get(m.id)?.receipt ? null : groundingFor(m)
}

function questionFor(m: UIMessage): string {
  return questions.value.get(m.id)?.text ?? ''
}

function scopeNameFor(m: UIMessage): string | null {
  return questions.value.get(m.id)?.scopeName ?? null
}

// Taking the caret here also spends a pending open, so a chat that is already
// up does not take it again on the next page.
function focusComposer() {
  takeChatFocus()
  void nextTick(() => composer.value?.querySelector('textarea')?.focus())
}

// Put the question back in the composer to edit, and focus it: the reader
// has to act next, so that is where the focus belongs.
function rephrase(question: string) {
  prompt.value = question
  focusComposer()
}

// This panel remounts with every page, so the composer takes the caret only on
// the mount that follows an open — never on a navigation with the chat up.
onMounted(() => { if (takeChatFocus()) focusComposer() })

// A question handed over by another surface lands in the composer, unsent, so
// the reader edits it here rather than re-typing it.
watch(draft, (question) => {
  if (!question) return
  draft.value = ''
  rephrase(question)
}, { immediate: true })

/**
 * A link out of an answer is being followed: a citation or a source.
 *
 * The link navigates on its own; this only gets the chat out of the way on a
 * phone, where it covers the page it leads to. `defaultPrevented` is the link
 * having claimed the event, so a modified click leaves the chat up.
 */
function onCitationNavigate(ev: MouseEvent) {
  if (ev.defaultPrevented && !wide.value) closeChat()
}

/**
 * A receipt's link to the change is being followed: the editor it opens is the point, so an
 * enlarged chat goes back to the side bar, and on a phone the chat closes.
 */
function onReceiptNavigate(ev: MouseEvent) {
  if (!ev.defaultPrevented) return
  if (wide.value) chatEnlarged.value = false
  else closeChat()
}

// The scope is the conversation's, not the browser's: it is picked for a
// thread and goes when the thread does.
function clearChat() {
  clear()
  scope.value = SCOPE_ALL
  askedScopes.value = []
}

/** X ends the conversation. Also clears the unsent text and the scroll position. */
function endChat() {
  clearChat()
  prompt.value = ''
  scrollTop.value = null
  emit('close')
}

function onAnswerClick(ev: MouseEvent) {
  if ((ev.target as HTMLElement | null)?.closest('a.cite-chip')) onCitationNavigate(ev)
}

function loginHref(): string {
  return backendUrl(useRuntimeConfig().public.drupalBaseUrl as string | undefined, '/user/login')
}

/** How the finished answer stands, in one line to be heard. */
const announcement = computed(() => {
  if (busy.value) return ''
  if (turnError.value) return te(turnError.value, 'en') ? t(turnError.value) : turnError.value
  const last = messages.value[messages.value.length - 1]
  if (!last || last.role !== 'assistant') return ''
  const receipt = shownReceiptFor(last)
  if (receipt) return announceReceipt(t, receipt)
  return announce(t, shownGroundingFor(last), sourceRowsFor(last).length, searchesFor(last).length)
})

const composer = useTemplateRef<HTMLElement>('composer')
const list = useTemplateRef<{ $el?: HTMLElement }>('list')
const scroller = useTemplateRef<HTMLElement>('scroller')

// A reader at the end of the conversation stays there while the list settles:
// for a few hundred ms after an answer ends the list still grows and the
// scroller still shrinks under the returning suggestions, and both move the end.
let atEnd = true
let ownTop = 0
/** The place a remount returns the reader to, until the list is tall enough to hold it. */
let restoreTo: number | null = null

/** How long after a scroll of the reader the next one still counts as theirs. */
const READER_SCROLL_MS = 250

/** Keys that scroll the pane once the reader clicked into it, wherever the focus is. */
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' '])

/** The gap above the question at the top, so it does not touch the band. */
const PIN_GAP = 8

// The question the pane keeps at its top, so the answer is read from its first
// line. It is kept there while the answer arrives, and afterwards only when the
// answer is taller than the pane; a shorter answer settles at the end of its
// content instead.
let pinned: HTMLElement | null = null
watch(() => list.value?.$el, (el, _old, onCleanup) => {
  const box = scroller.value
  if (!el || !box) return
  // The list pads the last turn so its question can reach the top of the pane.
  // The padding is a min-height on the turn element and not on its child, so
  // the child is what ends the list.
  const content = () => {
    const turns = box.querySelectorAll<HTMLElement>('[data-role]')
    return turns[turns.length - 1]?.lastElementChild ?? null
  }
  /** The end of what there is to read, as a scroll position. */
  const readable = () => {
    const last = content()
    if (!last) return box.scrollHeight
    return box.scrollTop + last.getBoundingClientRect().bottom - box.getBoundingClientRect().top
  }
  /** Whether the reader is at that end, which the pane's scroll height is past. */
  const nearEnd = () => readable() - box.scrollTop - box.clientHeight < 40
  // Back to where the reader was before this mount: the end, or the place they
  // had scrolled up to. The list renders its turns over several frames, so
  // that place is set again on each of them.
  restoreTo = scrollTop.value
  atEnd = restoreTo === null
  // The padding also takes up what the turn gives back when the reasoning
  // folds itself away: the end moves while the list and the pane keep their
  // size, so the turn's content is measured for itself, turn by turn.
  let watched: Element | null = null
  const watchEnd = () => {
    const last = content()
    if (last === watched) return
    if (watched) settling.unobserve(watched)
    if (last) settling.observe(last)
    watched = last
  }
  const follow = () => {
    watchEnd()
    if (pinned && !box.contains(pinned)) pinned = null
    const answer = [...box.querySelectorAll<HTMLElement>('.chat__answer')].pop()
    const tall = !!answer && answer.getBoundingClientRect().height > box.clientHeight - PIN_GAP
    if (pinned && (tall || busy.value)) {
      const offset = pinned.getBoundingClientRect().top - box.getBoundingClientRect().top
      box.scrollTop = box.scrollTop + offset - PIN_GAP
    }
    else if (atEnd) {
      // The list shrinks after an answer ends, above the last turn as well, so
      // the end has to be followed upwards too. The browser clamps a negative
      // target to 0, which is where a conversation shorter than the pane sits.
      box.scrollTop = readable() - box.clientHeight
    }
    else if (restoreTo !== null) {
      box.scrollTop = restoreTo
      if (Math.abs(box.scrollTop - restoreTo) < 1) restoreTo = null
    }
    else return
    ownTop = box.scrollTop
    scrollTop.value = atEnd ? null : ownTop
  }
  // Only the reader leaves the end or the pinned question. The pane also moves
  // without them: the browser clamps it to a shorter list, scroll anchoring
  // shifts it, and the list scrolls a new question into view.
  let readerUntil = 0
  let readerInput = false
  let draggingScrollbar = false
  let clickedIntoPane = false
  /** Input that scrolls the pane: the next scroll is the reader's, however late it lands. */
  const markReaderScrolling = () => {
    readerInput = true
  }
  /**
   * A scrolling key outside a field, after the reader clicked into the pane.
   *
   * After a click on text the focus is on the body, so the click decides.
   */
  const markKeyScrolling = (ev: KeyboardEvent) => {
    const target = ev.target as HTMLElement
    if (!SCROLL_KEYS.has(ev.key)) return
    if (!clickedIntoPane && !box.contains(target)) return
    if (target.isContentEditable || target.closest('input, textarea, select')) return
    markReaderScrolling()
  }
  /** Where the reader last pressed; a press on the pane itself is one on its scrollbar. */
  const notePress = (ev: PointerEvent) => {
    clickedIntoPane = box.contains(ev.target as Node)
    draggingScrollbar = ev.target === box
  }
  /** The scrollbar is let go of. */
  const releaseScrollbar = () => {
    draggingScrollbar = false
  }
  let seenTop = box.scrollTop
  /**
   * A scroll the reader made: whether it left the end, and where it left the pane.
   *
   * Scrolling up always leaves the end; only scrolling down can reach it.
   */
  const onScroll = () => {
    const up = box.scrollTop < seenTop
    seenTop = box.scrollTop
    if (box.scrollTop === ownTop) return
    if (!draggingScrollbar && !readerInput && performance.now() > readerUntil) return
    readerInput = false
    // A fling or a smooth scroll goes on after the input.
    readerUntil = performance.now() + READER_SCROLL_MS
    pinned = null
    restoreTo = null
    atEnd = !up && nearEnd()
    scrollTop.value = atEnd ? null : box.scrollTop
  }
  const settling = new ResizeObserver(follow)
  settling.observe(el)
  settling.observe(box)
  const listening = new AbortController()
  const options = { passive: true, signal: listening.signal }
  box.addEventListener('scroll', onScroll, options)
  box.addEventListener('wheel', markReaderScrolling, options)
  box.addEventListener('touchmove', markReaderScrolling, options)
  window.addEventListener('keydown', markKeyScrolling, { ...options, capture: true })
  window.addEventListener('pointerdown', notePress, { ...options, capture: true })
  window.addEventListener('pointerup', releaseScrollbar, options)
  window.addEventListener('pointercancel', releaseScrollbar, options)
  onCleanup(() => {
    settling.disconnect()
    listening.abort()
  })
}, { flush: 'post' })

// Every question asked from here is the one the pane keeps at its top while
// its answer arrives, and its turn is the end the pane follows after that.
watch(() => messages.value.filter(m => m.role === 'user').length, async (asked, before) => {
  if (!asked || asked === before) return
  atEnd = true
  restoreTo = null
  await nextTick()
  const box = scroller.value
  const asks = box?.querySelectorAll<HTMLElement>('[data-role="user"]')
  pinned = asks?.length ? asks[asks.length - 1]! : null
})

const hasMessages = computed(() => messages.value.length > 0)

const lastMessage = computed(() => messages.value[messages.value.length - 1])
const lastMessageId = computed(() => lastMessage.value?.id)

// A turn that failed before the assistant's message existed has no bubble to
// hang its state on, so the panel carries it.
const strayError = computed(() =>
  turnError.value && lastMessage.value?.role !== 'assistant' ? turnError.value : null,
)

/** The question a stray error's retry re-asks: the last thing typed. */
const strayQuestion = computed(() => {
  const last = lastMessage.value
  return last ? textFor(last) : ''
})
</script>

<template>
  <!-- Enlarged from `lg`, the panel covers the page's row (`ChromePageBody`);
       below it the slideover widens instead. -->
  <div
    data-test="chat-panel"
    class="flex min-h-0 flex-1 flex-col bg-(--okb-ground)"
    :class="{ 'absolute inset-0 z-30 shadow-xl': chatEnlarged && wide }"
    :data-enlarged="chatEnlarged"
    @keydown="returnEnlargedChatToSideBarOnEscape"
  >
    <ChromeSidePaneBand class="bg-(--ui-bg)">
      <ChatHeader v-model:scope="scope" @clear="clearChat" />
      <!-- One button for both states, so the focus stays on it. -->
      <UButton
        :icon="chatEnlarged ? 'i-lucide-panel-right-close' : 'i-lucide-maximize-2'"
        color="neutral"
        variant="ghost"
        size="sm"
        data-test="chat-enlarge"
        :aria-label="chatEnlarged ? t('chat.panel.backToSideBar') : t('chat.panel.enlarge')"
        class="shrink-0"
        @click="toggleChatEnlarged()"
      />
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        size="sm"
        :aria-label="t('chat.panel.close')"
        class="shrink-0"
        @click="endChat"
      />
      <!-- The frame's own control sits outermost: the chat closes back to what
           the page put in the pane, the pane closes the lot. An enlarged chat
           covers that frame, so its control waits for the chat to return. -->
      <slot v-if="!chatEnlarged" name="controls" />
    </ChromeSidePaneBand>

    <div ref="scroller" data-test="chat-scroller" class="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <UAlert
        v-if="needsAuth"
        color="warning"
        variant="soft"
        icon="i-lucide-lock"
        :title="t('chat.panel.loginTitle')"
        class="m-3"
      >
        <template #description>
          <a :href="loginHref()" class="font-medium underline">
            {{ t('chat.panel.loginLink') }}
          </a>
          {{ t('chat.panel.loginAfterLink') }}
        </template>
      </UAlert>

      <!-- Always in the DOM, so what lands in it is announced. -->
      <p class="sr-only" role="status" aria-live="polite">{{ announcement }}</p>

      <!-- Empty state: with no seeded thread the panel shows the assistant's
           own mark and prompt suggestions, so it does not read as broken. -->
      <div
        v-if="!hasMessages && !needsAuth"
        data-test="chat-empty"
        class="flex h-full flex-col items-center justify-center gap-3 px-6 py-10 text-center"
      >
        <span
          class="flex h-10 w-10 items-center justify-center rounded-lg bg-(--okb-agent-text) text-inverted shadow"
        >
          <UIcon name="i-lucide-sparkles" class="size-5" />
        </span>
        <div class="text-sm font-semibold text-(--ui-text-highlighted)">
          {{ t('chat.panel.emptyTitle') }}
        </div>
        <div class="max-w-xs text-[12.5px] leading-relaxed text-(--ui-text-muted)">
          {{ t('chat.panel.emptyDescription') }}
        </div>
      </div>

      <!-- The pane scrolls itself (see `follow`), not the list. -->
      <UChatMessages
        v-else
        ref="list"
        :messages="messages"
        :status="status"
        :should-scroll-to-bottom="false"
        :user="{ side: 'right', variant: 'soft' }"
        :assistant="{
          side: 'left',
          variant: 'naked',
          icon: 'i-lucide-sparkles',
          ui: {
            leading: 'rounded-md text-white flex items-center justify-center size-7',
            leadingIcon: 'size-4',
          },
        }"
        class="p-4"
      >
        <template #content="{ message }">
          <!-- Reasoning step (collapsible "Thinking…") -->
          <template v-for="(part, idx) in message.parts" :key="`r-${idx}`">
            <UChatReasoning
              v-if="isReasoning(part)"
              :text="part.text"
              :streaming="status === 'streaming' && idx === message.parts.length - 1"
            />
          </template>

          <!-- What the assistant searched for, from its first search on. -->
          <ChatSearchedFor v-if="message.role === 'assistant'" :searches="searchesFor(message)" />

          <!-- Assistant prose: comark components + clickable [n] chips. -->
          <div
            v-if="message.role === 'assistant'"
            class="chat__answer okb-prose"
            @click="onAnswerClick"
          >
            <AnswerMarkdown
              :text="answerTextFor(message)"
              :citation-chips="shownCitationsFor(message)"
              :streaming="status === 'streaming' && message.id === lastMessageId"
            />
          </div>

          <!-- User message: plain text -->
          <div
            v-else
            class="whitespace-pre-wrap"
          >{{ textFor(message) }}</div>

          <!-- How the answer stands: uncited, or nothing to answer from -->
          <ChatAnswerState
            v-if="message.role === 'assistant'"
            :grounding="shownGroundingFor(message)"
            :cited="sourceRowsFor(message).length"
            :searches="searchesFor(message).length"
            :query="questionFor(message)"
            :scope-name="scopeNameFor(message)"
            :error="message.id === lastMessageId ? turnError : null"
            @rephrase="rephrase(questionFor(message))"
            @retry="ask(questionFor(message))"
          />

          <!-- What the turn changed, read from its write tools' results -->
          <!-- Listens on the wrapper: the link has claimed the click by the time it bubbles here. -->
          <div
            v-if="message.role === 'assistant' && shownReceiptFor(message)"
            @click="onReceiptNavigate"
          >
            <ChatReceipt :receipt="shownReceiptFor(message)!" />
          </div>

          <!-- Cited sources under the assistant message -->
          <div
            v-if="message.role === 'assistant' && sourceRowsFor(message).length"
            class="mt-3 rounded-md border border-(--ui-border-muted) bg-(--ui-bg-muted) p-2"
          >
            <div class="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-(--ui-text-muted)">
              <UIcon name="i-lucide-link-2" class="size-3" />
              {{ t('chat.panel.sources') }}
              <span class="ml-auto text-(--ui-text-dimmed)">{{ sourceRowsFor(message).length }}</span>
            </div>
            <NuxtLink
              v-for="c in sourceRowsFor(message)"
              :key="c.n"
              :to="c.path"
              data-test="source-row"
              :data-cite-n="c.n"
              class="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-(--ui-bg-elevated)"
              @click="onCitationNavigate"
            >
              <UIcon name="i-lucide-file-text" class="size-3.5 text-(--color-primary-600)" />
              <div class="min-w-0 flex-1">
                <div class="truncate text-xs font-medium">
                  [{{ c.n }}] {{ c.title }}
                </div>
                <div data-test="source-meta" class="truncate text-[11px] text-(--ui-text-muted)">
                  {{ c.meta }}
                </div>
              </div>
              <span v-if="c.score" class="font-mono text-[10px] text-(--ui-text-dimmed)">{{ c.score.toFixed(2) }}</span>
            </NuxtLink>
          </div>

          <!-- What the assistant did to answer, folded away under the answer. -->
          <ChatToolCalls v-if="message.role === 'assistant'" :runs="toolRunsFor(message)" />
        </template>
      </UChatMessages>

      <div v-if="strayError" class="px-4 pb-4">
        <ChatAnswerState
          :grounding="null"
          :cited="0"
          :error="strayError"
          @retry="ask(strayQuestion)"
        />
      </div>
    </div>

    <div class="flex shrink-0 flex-col border-t border-default bg-(--ui-bg)">
      <UChatPalette
        v-if="!hasMessages || status === 'ready'"
        class="border-b border-(--ui-border-muted) bg-(--ui-bg) px-3 py-2"
      >
        <div class="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-(--ui-text-dimmed)">
          <UIcon name="i-lucide-wand-sparkles" class="size-3" />
          {{ t('chat.panel.suggested') }}
        </div>
        <div class="flex flex-wrap gap-1.5">
          <UButton
            v-for="s in suggestions"
            :key="s"
            size="xs"
            color="neutral"
            variant="outline"
            :icon="'i-lucide-sparkles'"
            @click="ask(s)"
          >
            {{ s }}
          </UButton>
        </div>
      </UChatPalette>

      <div ref="composer" class="px-3 pb-3 pt-2">
        <ChatComposer
          v-model="prompt"
          :status="status"
          :scope="scopeLabel(scope, spaces)"
          :chat="chat"
          @submit="submit"
        />
      </div>
    </div>
  </div>
</template>
