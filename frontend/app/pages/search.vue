<script setup lang="ts">
import type { UIMessage, ReasoningUIPart } from 'ai'
import type { DropdownMenuItem } from '@nuxt/ui'
import { backendUrl } from '#shared/utils/user'
import type { PageSearchResponse } from '#shared/utils/kb-search'
import { fileDownloadUrl } from '#shared/utils/files'
import { rowLink, rowExcerptParts, excerptParts, subSections, sectionLabel, sectionsLabel, UPDATED_RANGES } from '#shared/utils/kb-search'
import type { TitleSuggestion } from '~/composables/useTitleSuggest'
import { fieldOptions, optionLabel, type FrontmatterReferenceTarget } from '../editor/frontmatter-model'
import type { EntityRef } from '~/composables/useEntityFields'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const {
  content: paneContent,
  hidden: paneHidden,
  wide: paneWide,
  openChat,
} = useSidePane()

/** The query as the URL has it: what is searched for, never the box. */
const routeQuery = computed(() => (typeof route.query.q === 'string' ? route.query.q : ''))

/** The window as the URL has it, zero-based. */
const routePage = computed(() => Math.max(0, Number(route.query.page) || 0))

/** The space as the URL has it: its slug, which the route narrows by. */
const routeSpace = computed(() => (typeof route.query.space === 'string' ? route.query.space : ''))

/** The document type as the URL has it, by machine name. */
const routeType = computed(() => (typeof route.query.type === 'string' ? route.query.type : ''))

/** The author as the URL has it: their user name, which the row carries. */
const routeAuthor = computed(() => (typeof route.query.author === 'string' ? route.query.author : ''))

/** The update window as the URL has it, by {@link UPDATED_RANGES} key. */
const routeUpdated = computed(() => (typeof route.query.updated === 'string' ? route.query.updated : ''))

/** What is in the box. A search runs when it is submitted, not as it is typed. */
const draft = ref(routeQuery.value)
watch(routeQuery, (q) => { draft.value = q })

const { suggestions, suggest, clear: clearSuggestions } = useTitleSuggest(routeSpace)

/** Whether the offers are on screen. */
const suggestOpen = ref(false)

/**
 * The offered row the keyboard is on, -1 for none.
 *
 * Nothing is selected until an arrow key selects it, so Enter on the bare box
 * runs the search rather than opening whichever page happened to lead.
 */
const activeRow = ref(-1)

/** The rows Enter can land on: the offers, then the search itself. */
const rowCount = computed(() => suggestions.value.length + 1)

/**
 * Whether the list is on screen.
 *
 * The last row always runs the search, so the list opens on what was typed
 * rather than on whether a title matched it.
 */
const suggestShown = computed(() => suggestOpen.value && draft.value.trim().length >= SUGGEST_MIN_LENGTH)

const SUGGEST_LIST_ID = 'search-suggest'

function rowId(index: number): string {
  return `${SUGGEST_LIST_ID}-row-${index}`
}

function onTyped(value: string | number) {
  draft.value = String(value)
  activeRow.value = -1
  suggestOpen.value = true
  suggest(draft.value)
}

function closeSuggest() {
  suggestOpen.value = false
  activeRow.value = -1
}

/** Runs the search the box holds; a query is a URL parameter, so it shares. */
function submitSearch() {
  closeSuggest()
  clearSuggestions()
  const typed = draft.value.trim()
  if (typed === routeQuery.value) return
  // A new query starts at the first window.
  const { q: _replaced, page: _reset, ...rest } = route.query
  void router.push({ query: typed ? { ...rest, q: typed } : rest })
}

function openSuggestion(row: TitleSuggestion) {
  closeSuggest()
  clearSuggestions()
  void navigateTo(row.path)
}

function moveRow(step: number) {
  if (!suggestShown.value) return
  const next = activeRow.value + step
  // Walking off either end lands back on the bare box, where Enter searches.
  activeRow.value = next < -1 ? rowCount.value - 1 : next >= rowCount.value ? -1 : next
}

function onEnter() {
  const row = suggestShown.value ? suggestions.value[activeRow.value] : undefined
  if (row) openSuggestion(row)
  else submitSearch()
}

// The types a page can be, from the same exposure contract the frontmatter
// form renders from, so the chip offers what a page can actually hold.
const { data: schema } = await useOpenkbSchema()
const typeOptions = computed(() => fieldOptions(t, schema.value, 'type'))

// Every space the session may read — the chrome's own list, under its key, so
// the chip costs no request of its own.
const { spaces } = useSpaces()

/**
 * One filter chip: the route parameter it writes, and what may be picked.
 *
 * `options` names what may be picked, and gives a pick its wording. The Author
 * chip has none — an account is found by typing, on the picker the frontmatter
 * form uses.
 */
interface FilterChip {
  key: 'space' | 'author' | 'updated' | 'type'
  icon: string
  label: string
  /** What the chip reads, and its menu entry, with nothing picked. */
  any: { chip: string, clear: string }
  picked: string
  options: Array<{ value: string, label: string }>
}

const filterChips = computed<FilterChip[]>(() => [
  {
    key: 'space',
    icon: 'i-lucide-folder',
    label: t('search.filter.space.label'),
    any: { chip: t('search.filter.space.any'), clear: t('search.filter.space.clear') },
    picked: routeSpace.value,
    options: spaces.value.map(space => ({ value: space.slug, label: space.name })),
  },
  {
    key: 'author',
    icon: 'i-lucide-user',
    label: t('search.filter.author.label'),
    any: { chip: t('search.filter.author.any'), clear: t('search.filter.author.clear') },
    picked: routeAuthor.value,
    options: [],
  },
  {
    key: 'updated',
    icon: 'i-lucide-calendar',
    label: t('search.filter.updated.label'),
    any: { chip: t('search.filter.updated.any'), clear: t('search.filter.updated.clear') },
    picked: routeUpdated.value,
    options: Object.entries(UPDATED_RANGES).map(([value, range]) => ({ value, label: range.label })),
  },
  {
    key: 'type',
    icon: 'i-lucide-file-text',
    label: t('search.filter.type.label'),
    any: { chip: t('search.filter.type.any'), clear: t('search.filter.type.clear') },
    picked: routeType.value,
    options: typeOptions.value,
  },
])

/**
 * What a chip reads beside its label: the pick, or the wording for none.
 *
 * A pick the options do not name — a filter the URL carries before the list
 * has arrived — reads as itself, never as the wording for no filter at all.
 */
function chipValue(chip: FilterChip): string {
  if (chip.picked === '') return chip.any.chip
  return chip.options.find(option => option.value === chip.picked)?.label ?? chip.picked
}

/** A closed set's menu: every option, and one click back to all of them. */
function chipItems(chip: FilterChip): DropdownMenuItem[][] {
  return [
    [{
      label: chip.any.clear,
      icon: chip.picked ? undefined : 'i-lucide-check',
      onSelect: () => narrowTo(chip.key, ''),
    }],
    chip.options.map(option => ({
      label: option.label,
      icon: option.value === chip.picked ? 'i-lucide-check' : undefined,
      onSelect: () => narrowTo(chip.key, option.value),
    })),
  ]
}

// A different filter is a different result set, so it starts at the first
// window; `page` is otherwise kept, which is what paging within one needs.
function narrowTo(key: FilterChip['key'], value: string) {
  if (value === (route.query[key] ?? '')) return
  const { [key]: _replaced, page: _reset, ...rest } = route.query
  void router.push({ query: value ? { ...rest, [key]: value } : rest })
}

/** Whether the Space chip's menu is open. */
const spaceOpen = ref(false)

/** Whether the Author chip's picker is open. */
const authorOpen = ref(false)

/** What the Author picker searches: any account, no bundle. */
const AUTHOR_TARGET: FrontmatterReferenceTarget = { entityType: 'user', bundles: [] }

/** The route carries the name the picker shows, which is what a row stores. */
function pickAuthor(match: EntityRef | null) {
  authorOpen.value = false
  narrowTo('author', match?.label ?? '')
}

/** The filters in force, each read as its chip reads it. */
const activeFilters = computed(() => filterChips.value
  .filter(chip => chip.picked !== '')
  .map(chip => t('search.filter.active', { label: chip.label, value: chipValue(chip) })))

/** One link back to the same search with nothing narrowing it. */
const withoutFilters = computed(() => ({ query: routeQuery.value ? { q: routeQuery.value } : {} }))

// Both arms take the space: a search narrows by it, and so does the empty
// query's listing.
const searchParams = computed(() => ({
  q: routeQuery.value,
  page: routePage.value,
  space: routeSpace.value || undefined,
  type: routeType.value || undefined,
  author: routeAuthor.value || undefined,
  updated: routeUpdated.value || undefined,
}))

const { data: results, pending, error: searchError, refresh: retrySearch } = await useFetch<PageSearchResponse>('/api/kb/search', {
  query: searchParams,
  default: (): PageSearchResponse => ({ query: '', page: 0, pageSize: 10, total: null, hasMore: false, pages: [] }),
  watch: [searchParams],
})

const pages = computed(() => results.value?.pages ?? [])
// The excerpt runs are parsed off the answer, not on every render.
const rows = computed(() => pages.value.map(page => ({ page, excerpt: rowExcerptParts(page) })))
/** How many pages there are, where the read counts: the listing, not a search. */
const total = computed(() => results.value?.total ?? null)
/** Whether a further window follows this one. */
const hasNextPage = computed(() => results.value?.hasMore === true)
/** Why nothing was searched, where the query's own words were refused. */
const refused = computed(() => results.value?.refused ?? '')

function goToPage(next: number) {
  void router.push({ query: { ...route.query, page: next > 0 ? String(next) : undefined } })
}

// Only the result region carries a search failure, so the query box and the
// filters stay usable with what the user typed still in them.
const searchErrorStatus = computed(() => Number(searchError.value?.statusCode) || 503)
// A refused request is a state about the request: the route says what is
// wrong with it, and the state offers no retry. Only ErrorState's refused
// kind shows this, so an outage's own message never reaches a reader.
const searchErrorReason = computed(() => serverMessage(searchError.value) ?? '')

const crumbs = computed(() => [
  { label: t('nav.search'), icon: 'i-lucide-search' },
])

// The AI answer — its own conversation, on the same endpoint as the chat
// panel's. It searches on its own, with the query its query step writes, so
// its sources may differ from the result list.
const {
  chat: answerChat,
  messages: answerMessages,
  status: answerStatus,
  error: answerError,
  needsAuth: answerNeedsAuth,
  clear: clearAnswer,
} = useChatSession()

// A refused session is not retried away: the answer's error state points at
// the login page instead, as the chat panel's alert does.
const answerLoginHref = computed(() =>
  answerNeedsAuth.value
    ? backendUrl(useRuntimeConfig().public.drupalBaseUrl as string | undefined, '/user/login')
    : null,
)

const streamed = computed<UIMessage | undefined>(() =>
  [...answerMessages.value].reverse().find(m => m.role === 'assistant'),
)

/** The answer on screen when a replacement was asked for. The SDK appends the
 *  new assistant message on the stream's start chunk, before any text, so the
 *  answer and its sources are read off this snapshot until the replacement
 *  streams or says how it stands. */
const replaced = ref<UIMessage | undefined>()

/** The answer to show: the streamed one once it has text or a state, else the snapshot. */
const lastAssistant = computed<UIMessage | undefined>(() =>
  streamed.value && (textFor(streamed.value) || groundingFor(streamed.value)?.state)
    ? streamed.value
    : replaced.value ?? streamed.value,
)
const reasoningParts = computed<ReasoningUIPart[]>(() =>
  streamed.value?.parts.filter(isReasoning) ?? [],
)
const answerText = computed(() => lastAssistant.value ? answerTextFor(lastAssistant.value) : '')
const answerCitations = computed(() => lastAssistant.value ? shownCitationsFor(lastAssistant.value) : [])
/** One Sources row per shown number. */
const answerSources = computed(() => lastAssistant.value ? sourceRowsFor(lastAssistant.value) : [])
/** How many sources the answer cited: one per Sources row. */
const answerCitedSources = computed(() => answerSources.value.length)
/** How the answer stands is published when a turn settles, so a replacement
 *  has none while it streams: the state row reads off the snapshot until the
 *  new turn has a grounding of its own. */
const answerGrounding = computed(() =>
  (streamed.value ? groundingFor(streamed.value) : null)
  ?? (replaced.value ? groundingFor(replaced.value) : null),
)
/** What the answer's own search ran on, as its query step wrote it. */
const searchedFor = computed(() => answerGrounding.value?.query ?? null)

/** Which query the answer on screen was asked for. */
let asked: string | null = null

/**
 * Whether the page's own turn is running.
 *
 * The SDK reports `ready` between a send and its first token.
 */
const answerTurn = ref(false)
/** Whether an answer is being asked for or streamed. */
const answerBusy = computed(() =>
  answerTurn.value || answerStatus.value === 'streaming' || answerStatus.value === 'submitted',
)

/** Counts the turns asked, so only the latest one clears `answerTurn`. */
let turn = 0

/** Asks the search assistant about the submitted query. */
function ask() {
  asked = routeQuery.value.trim()
  const id = ++turn
  answerTurn.value = true
  // The search page's own assistant: sources only.
  // `answerError` carries the failure.
  void answerChat.sendMessage({ text: asked }, { body: { agentId: 'openkb_answers' } })
    .catch(() => {})
    .finally(() => { if (id === turn) answerTurn.value = false })
}

/**
 * Asks again, keeping the previous answer visible until the new one streams.
 *
 * The thread stays at one exchange: the transport posts every message back.
 */
function regenerate() {
  if (answerBusy.value) return
  replaced.value = lastAssistant.value
  clearAnswer()
  ask()
}

/** Hands the question to the chat panel's composer, unsent. */
function openInChat() {
  openChat(routeQuery.value.trim())
}

/** Whether there is a pane to put an answer in. Only ask when the answer pane
 *  is actually rendered. */
const answerWanted = computed(
  () => paneContent.value === 'answer' && !paneHidden.value && paneWide.value,
)

/**
 * Whether the result list of the current query is on screen, or failed.
 *
 * A new query sets `pending` before the previous error clears.
 */
const listSettled = computed(() =>
  !pending.value && (results.value?.query === routeQuery.value.trim() || !!searchError.value),
)

/** Asks once per submitted query, after its result list has settled. */
function answerIfDue() {
  if (!answerWanted.value || !listSettled.value) return
  const q = routeQuery.value.trim()
  if (!q || q === asked) return
  // One thread per search: the pane shows the last answer.
  replaced.value = undefined
  clearAnswer()
  ask()
}

// Client-only: the server render has no pane to put an answer in. Waits for
// the pane: the layout sets `wide` in its own mounted hook, after this one.
onMounted(() => {
  watch([answerWanted, listSettled, routeQuery], answerIfDue, { immediate: true })
})
</script>

<template>
  <ChromeAppNavbar :crumbs="crumbs" />

  <!-- With nothing searched for there is nothing to answer, so the page
       asks for no pane at all. -->
  <ChromePageBody :pane="routeQuery.trim() ? 'answer' : undefined">
    <main id="main-content" tabindex="-1" class="mx-auto w-full max-w-[1100px] px-4 py-6 focus:outline-none sm:px-6 sm:py-8">
      <h1 class="mb-1 text-[24px] font-bold text-highlighted">
        {{ t('search.title') }}
      </h1>
      <p class="mb-6 text-[13px] text-muted">
        {{ t('search.intro') }}
      </p>

      <!-- A combobox over the box: focus never leaves the field, so the
           highlighted row is announced through `aria-activedescendant`. The
           offers cost no embedding; the search itself runs on Enter. -->
      <div class="relative mb-3">
        <!-- `⌘K` from anywhere lands here: `useAppShortcuts` routes to this
             page and focuses this field by its test id. -->
        <UInput
          :model-value="draft"
          :placeholder="routeSpace ? t('search.input.placeholderSpace') : t('search.input.placeholder')"
          icon="i-lucide-search"
          size="lg"
          class="w-full"
          :aria-label="t('search.input.label')"
          role="combobox"
          :aria-expanded="suggestShown"
          :aria-controls="suggestShown ? SUGGEST_LIST_ID : undefined"
          :aria-activedescendant="suggestShown && activeRow >= 0 ? rowId(activeRow) : undefined"
          aria-autocomplete="list"
          autofocus
          data-testid="search-input"
          @update:model-value="onTyped"
          @keydown.enter.prevent="onEnter"
          @keydown.down.prevent="moveRow(1)"
          @keydown.up.prevent="moveRow(-1)"
          @keydown.esc.prevent="closeSuggest"
          @blur="closeSuggest"
        />

        <ul
          v-if="suggestShown"
          :id="SUGGEST_LIST_ID"
          role="listbox"
          :aria-label="t('search.suggest.label')"
          class="absolute inset-x-0 top-full z-10 mt-1 overflow-hidden rounded-[10px] bg-elevated py-1 shadow-xl ring ring-accented"
          data-testid="search-suggest"
        >
          <li
            v-for="(row, index) in suggestions"
            :id="rowId(index)"
            :key="row.nid || row.path"
            role="option"
            :aria-selected="activeRow === index"
            class="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[13px]"
            :class="activeRow === index ? 'bg-accented' : ''"
            data-testid="search-suggest-row"
            @mousedown.prevent="openSuggestion(row)"
            @mouseenter="activeRow = index"
          >
            <UIcon :name="row.type ? 'i-lucide-file-text' : 'i-lucide-file'" class="size-3.5 shrink-0 text-dimmed" />
            <span class="truncate text-highlighted">
              <template v-for="(part, at) in row.parts" :key="at">
                <strong v-if="part.marked" class="font-semibold">{{ part.text }}</strong>
                <template v-else>{{ part.text }}</template>
              </template>
            </span>
            <span v-if="row.space" class="ml-auto shrink-0 text-[12px] text-muted">{{ row.space }}</span>
          </li>
          <li
            :id="rowId(suggestions.length)"
            role="option"
            :aria-selected="activeRow === suggestions.length"
            class="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[13px] text-toned"
            :class="[activeRow === suggestions.length ? 'bg-accented' : '', suggestions.length ? 'border-t border-accented' : '']"
            data-testid="search-suggest-run"
            @mousedown.prevent="submitSearch"
            @mouseenter="activeRow = suggestions.length"
          >
            <UIcon name="i-lucide-search" class="size-3.5 shrink-0 text-dimmed" />
            <span class="truncate">{{ t('search.suggest.run', { query: draft.trim() }) }}</span>
          </li>
        </ul>
      </div>

      <div class="mb-5 flex flex-wrap items-center gap-1.5">
        <template v-for="chip in filterChips" :key="chip.key">
          <!-- A space is picked the same way everywhere: the shared menu, with
               its search field and colour marks. -->
          <SpaceMenu
            v-if="chip.key === 'space'"
            v-model:open="spaceOpen"
            :selected="chip.picked || null"
            :all-label="chip.any.clear"
            @select="slug => narrowTo('space', slug ?? '')"
          >
            <KbSearchFilterChip
              :filter-key="chip.key"
              :icon="chip.icon"
              :label="chip.label"
              :value="chipValue(chip)"
              :picked="chip.picked !== ''"
            />
          </SpaceMenu>

          <!-- An account is not a closed set, so the Author chip opens a
               type-to-search field rather than a menu of everyone. -->
          <UPopover v-else-if="chip.key === 'author'" v-model:open="authorOpen">
            <KbSearchFilterChip
              :filter-key="chip.key"
              :icon="chip.icon"
              :label="chip.label"
              :value="chipValue(chip)"
              :picked="chip.picked !== ''"
            />
            <template #content>
              <div class="w-64 p-2">
                <EditorFrontmatterReferenceField
                  :model-value="null"
                  :reference="AUTHOR_TARGET"
                  :multiple="false"
                  :placeholder="t('search.filter.author.placeholder')"
                  autofocus
                  :aria-label="t('search.filter.author.find')"
                  data-testid="search-author-input"
                  @update:model-value="pickAuthor"
                />
                <UButton
                  v-if="chip.picked"
                  block
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  class="mt-1.5"
                  data-testid="search-author-clear"
                  @click="pickAuthor(undefined)"
                >
                  {{ chip.any.clear }}
                </UButton>
              </div>
            </template>
          </UPopover>

          <UDropdownMenu v-else :items="chipItems(chip)">
            <KbSearchFilterChip
              :filter-key="chip.key"
              :icon="chip.icon"
              :label="chip.label"
              :value="chipValue(chip)"
              :picked="chip.picked !== ''"
            />
          </UDropdownMenu>
        </template>
      </div>

      <section
        :aria-label="t('search.results.label')"
        class="rounded-[10px] bg-default px-4 py-4 shadow-[0_0_0_1px_var(--ui-border)] sm:px-5"
      >
        <ErrorState
          v-if="searchError"
          :status-code="searchErrorStatus"
          :reason="searchErrorReason"
          @retry="retrySearch"
        />
        <template v-else>
          <!-- What the result region currently says, announced on its own:
               the rows below it are too long to read out on every search. -->
          <div class="mb-4 flex flex-wrap items-center gap-1.5 text-[13px] text-muted" role="status">
            <span v-if="pending">{{ t('search.results.searching') }}</span>
            <template v-else>
              <!-- Only the listing counts: a search knows the window it
                   fetched and no more. -->
              <strong v-if="total !== null" class="text-highlighted" data-testid="search-total">
                {{ t('search.results.total', total) }}
              </strong>
              <i18n-t v-else keypath="search.results.matching" scope="global" tag="strong" class="text-highlighted" data-testid="search-total">
                <template #query>
                  <em class="font-normal text-toned">{{ routeQuery }}</em>
                </template>
              </i18n-t>
            </template>
          </div>

          <ul v-if="pages.length" class="flex flex-col" data-testid="search-results">
            <li
              v-for="{ page, excerpt } in rows"
              :key="page.nid || page.path"
              class="border-b border-(--ui-border-muted) py-3 last:border-b-0"
            >
              <NuxtLink
                :to="rowLink(page)"
                class="flex items-start gap-3 rounded-md px-1.5 py-1 transition hover:bg-elevated"
              >
                <span class="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-elevated text-muted">
                  <UIcon name="i-lucide-file-text" class="size-3.5" />
                </span>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5 text-[11.5px] text-muted">
                    <span class="truncate font-mono text-[11px]">{{ page.path }}</span>
                    <template v-if="page.space">
                      <span class="text-dimmed">·</span>
                      <span class="truncate" data-testid="search-row-space">{{ page.space }}</span>
                    </template>
                    <template v-if="page.type">
                      <span class="text-dimmed">·</span>
                      <span class="shrink-0" data-testid="search-row-type">{{ optionLabel(t, schema, 'type', page.type) }}</span>
                    </template>
                    <template v-if="page.tags.length">
                      <span class="text-dimmed">·</span>
                      <span class="truncate" data-testid="search-row-tags">{{ page.tags.join(', ') }}</span>
                    </template>
                    <template v-if="page.changed">
                      <span class="text-dimmed">·</span>
                      <!-- `changed` is Drupal's seconds. NuxtTime rewrites the server's
                           text in the reader's locale and time zone before hydration. -->
                      <NuxtTime
                        class="shrink-0"
                        data-testid="search-row-changed"
                        :datetime="page.changed * 1000"
                        day="numeric"
                        month="short"
                        year="numeric"
                      />
                    </template>
                  </div>
                  <div class="mt-0.5 flex items-baseline justify-between gap-3">
                    <span class="flex min-w-0 items-center gap-2">
                      <span class="text-[15px] font-semibold text-highlighted hover:text-primary">
                        {{ page.title }}
                      </span>
                      <ViewAgentTextBadge
                        v-if="page.sections.some(section => section.unreviewed)"
                        class="shrink-0"
                        :label="t('page.agentText.label')"
                        :title="t('page.agentText.mixed')"
                      />
                    </span>
                    <!-- Nothing was ranked on a recency listing, so there is
                         no relevance to show. -->
                    <span
                      v-if="routeQuery"
                      data-testid="search-row-score"
                      class="font-mono text-[10.5px] text-dimmed"
                      :title="t('search.row.relevance', { score: page.score.toFixed(2) })"
                    >
                      {{ page.score.toFixed(2) }}
                    </span>
                  </div>
                  <p
                    v-if="excerpt.length"
                    class="mt-1 line-clamp-2 text-[13px] leading-[1.5] text-toned"
                  >
                    <!-- The index marks a matched word with a pair of
                         private-use characters; each run is interpolated,
                         never set as HTML. -->
                    <template v-for="(part, i) in excerpt" :key="i">
                      <mark v-if="part.marked" class="bg-transparent font-semibold text-highlighted">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </p>
                </div>
              </NuxtLink>

              <!-- A match in an attachment's text: the file, downloadable.
                   Outside the row link, which cannot hold a second link. -->
              <p
                v-if="page.sections[0]?.file"
                class="mt-0.5 flex items-center gap-1.5 pl-[46px] text-[12px] text-muted"
                data-testid="search-row-file"
              >
                <UIcon name="i-lucide-paperclip" class="size-3 shrink-0" />
                <span class="shrink-0">{{ t('search.row.inFile') }}</span>
                <a
                  :href="fileDownloadUrl(page.sections[0].file)"
                  class="truncate font-medium text-toned underline-offset-2 hover:text-primary hover:underline"
                  data-testid="search-row-file-download"
                  download
                  target="_blank"
                  rel="noopener"
                >{{ page.sections[0].file.name }}</a>
              </p>

              <!-- The page's other matching sections, each landing on its own
                   block. The first is the excerpt above, so it is not repeated. -->
              <div v-if="page.sections.length > 1" class="mt-1 pl-[46px]">
                <p class="mb-1 text-[11.5px] font-medium text-muted">
                  {{ sectionsLabel(page) }}
                </p>
                <ul class="flex flex-col gap-0.5">
                  <li
                    v-for="section in subSections(page)"
                    :key="section.file?.uuid || section.block || section.path"
                    class="flex items-center gap-1"
                  >
                    <NuxtLink
                      :to="section.path"
                      class="flex min-w-0 flex-1 items-baseline gap-2 rounded px-1.5 py-1 text-[12.5px] hover:bg-elevated"
                      data-testid="search-section-link"
                    >
                      <UIcon
                        :name="section.file ? 'i-lucide-paperclip' : 'i-lucide-corner-down-right'"
                        class="size-3 shrink-0 self-center text-dimmed"
                      />
                      <span class="truncate font-medium text-toned">
                        {{ sectionLabel(section, page) }}
                      </span>
                      <span class="min-w-0 flex-1 truncate text-muted">
                        <template v-for="(part, i) in excerptParts(section)" :key="i">
                          <mark v-if="part.marked" class="bg-transparent font-semibold text-toned">{{ part.text }}</mark>
                          <template v-else>{{ part.text }}</template>
                        </template>
                      </span>
                    </NuxtLink>
                    <a
                      v-if="section.file"
                      :href="fileDownloadUrl(section.file)"
                      :aria-label="t('search.row.download', { name: section.file.name })"
                      class="inline-flex size-6 shrink-0 items-center justify-center rounded text-dimmed hover:bg-elevated hover:text-primary"
                      data-testid="search-section-download"
                      download
                      target="_blank"
                      rel="noopener"
                    >
                      <UIcon name="i-lucide-download" class="size-3.5" />
                    </a>
                  </li>
                </ul>
              </div>
            </li>
          </ul>

          <!-- An empty answer means neither clause of the query matched, so
               it is "nothing is about this", not a broken search. A filter is
               the other way to empty the page, so it is named and droppable. -->
          <div v-else-if="!pending" class="py-6 text-center" data-testid="search-no-matches" role="status">
            <p class="text-[14px] font-medium text-highlighted">
              <template v-if="routeQuery">
                {{ activeFilters.length ? t('search.empty.noMatchFiltered', { query: routeQuery }) : t('search.empty.noMatch', { query: routeQuery }) }}
              </template>
              <template v-else>{{ t('search.empty.noPages') }}</template>
            </p>
            <p v-if="refused" class="mt-1 text-[13px] text-muted" data-testid="search-refused">
              {{ refused }}
            </p>
            <template v-else-if="activeFilters.length">
              <p class="mt-1 text-[13px] text-muted" data-testid="search-active-filters">
                {{ activeFilters.join(' · ') }}
              </p>
              <NuxtLink
                :to="withoutFilters"
                class="mt-1 inline-block text-[13px] font-medium text-primary hover:underline"
                data-testid="search-clear-filters"
              >
                {{ t('search.empty.clearFilters') }}
              </NuxtLink>
            </template>
            <p v-else-if="routeQuery" class="mt-1 text-[13px] text-muted">
              {{ t('search.empty.tryOther') }}
            </p>
            <p v-else class="mt-1 text-[13px] text-muted">
              {{ t('search.empty.nothingPublished') }}
            </p>
            <!-- Nothing was asked, so there is no question to hand on. -->
            <UButton
              v-if="routeQuery"
              class="mt-3"
              size="xs"
              color="neutral"
              variant="soft"
              icon="i-lucide-message-square"
              @click="openInChat"
            >
              {{ t('search.empty.askAssistant') }}
            </UButton>
          </div>

          <nav
            v-if="pages.length && (routePage > 0 || hasNextPage)"
            class="mt-4 flex items-center justify-center gap-4"
            :aria-label="t('search.pager.label')"
          >
            <UButton
              size="xs"
              color="neutral"
              variant="soft"
              icon="i-lucide-chevron-left"
              :disabled="routePage === 0"
              @click="goToPage(routePage - 1)"
            >
              {{ t('search.pager.previous') }}
            </UButton>
            <span class="text-[12px] text-muted">{{ t('search.pager.page', { page: routePage + 1 }) }}</span>
            <UButton
              size="xs"
              color="neutral"
              variant="soft"
              trailing-icon="i-lucide-chevron-right"
              :disabled="!hasNextPage"
              @click="goToPage(routePage + 1)"
            >
              {{ t('search.pager.next') }}
            </UButton>
          </nav>
        </template>
      </section>
    </main>
    <!-- The pane header names the surface, so the tile carries no title of its
         own. `agent-tile` marks the answer as written by an agent. -->
    <template #pane>
      <div data-test="ai-answer" class="agent-tile p-3 text-[12.5px] text-(--ui-text-toned)">
        <template v-if="lastAssistant">
          <div v-if="answerStatus === 'streaming' && reasoningParts.length" class="mb-2 italic text-(--ui-text-muted)">
            {{ reasoningParts[reasoningParts.length - 1]?.text }}
          </div>

          <div
            class="ai-answer__text okb-prose"
            data-test="ai-answer-text"
          >
            <AnswerMarkdown
              :text="answerText"
              :citation-chips="answerCitations"
              :streaming="answerStatus === 'streaming' && lastAssistant === streamed"
            />
          </div>

          <ChatAnswerState
            surface="answer"
            :grounding="answerGrounding"
            :cited="answerCitedSources"
            :error="answerError"
            :login-href="answerLoginHref"
            @rephrase="openInChat"
            @retry="regenerate"
          />

          <p
            v-if="searchedFor"
            class="mt-2 text-[11.5px] text-(--ui-text-muted)"
            data-test="ai-answer-searched-for"
          >
            {{ t('search.answer.searchedFor') }}
            <span v-if="searchedFor.terms" class="font-mono text-(--ui-text-toned)" data-test="ai-answer-terms">{{ searchedFor.terms }}</span>
            <span v-if="searchedFor.terms && searchedFor.question"> · </span>
            <span v-if="searchedFor.question" class="italic" data-test="ai-answer-question">{{ searchedFor.question }}</span>
          </p>

          <div
            v-if="answerSources.length"
            class="mt-2 flex flex-col gap-1"
            data-test="ai-answer-sources"
          >
            <NuxtLink
              v-for="c in answerSources"
              :key="c.n"
              :to="c.path"
              :aria-label="c.title || undefined"
              class="flex items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11.5px] hover:bg-(--ui-bg-elevated)"
            >
              <UIcon name="i-lucide-file-text" class="size-3 text-(--okb-agent-text)" />
              <span class="truncate font-medium">[{{ c.n }}] {{ c.title }}</span>
              <span v-if="c.score" class="ml-auto font-mono text-[10px] text-(--ui-text-dimmed)">{{ c.score.toFixed(2) }}</span>
            </NuxtLink>
          </div>

          <div class="mt-3 flex flex-wrap gap-1.5">
            <UButton
              size="xs"
              color="neutral"
              variant="soft"
              icon="i-lucide-message-square"
              @click="openInChat"
            >
              {{ t('search.answer.openInChat') }}
            </UButton>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-lucide-refresh-cw"
              :loading="answerBusy"
              @click="regenerate"
            >
              {{ t('search.answer.regenerate') }}
            </UButton>
          </div>
        </template>

        <!-- The turn failed before there was an answer, so the failure state is
             all the tile has to show. -->
        <ChatAnswerState
          v-else-if="answerError"
          :grounding="null"
          :cited="0"
          :error="answerError"
          :login-href="answerLoginHref"
          @retry="regenerate"
        />

        <p v-else class="italic text-muted">
          {{ t('search.answer.synthesizing') }}
        </p>
      </div>
    </template>
  </ChromePageBody>
</template>

<style>
@reference "../assets/css/main.css";

/* Agent tile — the surface an agent-authored answer sits on (the search page's
   AI summary). Tinted from the agent role, which is what says who wrote it. */
.agent-tile {
  background: linear-gradient(180deg, color-mix(in oklab, var(--okb-agent) 8%, var(--okb-surface)) 0%, var(--okb-surface) 80%);
  border-radius: var(--okb-radius);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--okb-agent) 35%, transparent);
  position: relative;
}
.agent-tile::before {
  content: "";
  position: absolute; left: 0; top: 0; bottom: 0; width: 3px;
  background: var(--okb-agent);
  border-radius: var(--okb-radius) 0 0 var(--okb-radius);
}
</style>
