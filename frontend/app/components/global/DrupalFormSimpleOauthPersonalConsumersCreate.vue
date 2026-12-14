<script setup lang="ts">
/**
 * The "Agents & API clients" page, as this app renders it.
 *
 * A `drupal-form-*` custom element like any other: the element is Drupal's own
 * create form — CSRF token, field and button arrive in the default slot and
 * post straight back, so provisioning works with JavaScript off — and the props
 * are the facts `openkb_agent` put there. The clients are the same rows the
 * stock Drupal page lists, claimed connect-by-URL clients included; nothing
 * about that listing is decided here.
 *
 * The two ways in sit side by side because they are alternatives, not steps:
 * a client that can open a browser registers itself against the MCP URL, and
 * one that cannot gets a token provisioned for it. What either produces is the
 * table underneath, which is the account's standing record of who may act as
 * it.
 */
import { useI18n } from 'vue-i18n'
import { claudeCodeConnectCommand, mcpEndpoint } from '#shared/utils/agent-connect'
import { backendUrl } from '#shared/utils/user'
import { connectedCell, lastUsedCell, type ApiClient } from '~/utils/api-clients'

/** The grant the agent exchanges the credentials with, explained. */
const GRANT_DOCS = 'https://oauth.net/2/grant-types/client-credentials/'

/** The header the agent sends its token in. */
const BEARER_HEADER = 'Authorization: Bearer <token>'

/** The client this response provisioned — the only render its secret gets. */
interface CreatedClient {
  label: string
  clientId: string
  secret: string
}

const props = defineProps<{
  /** The account these clients act as, which is whoever is signed in. */
  account?: string
  /** The account's clients, revoked ones included. */
  clients?: ApiClient[]
  /** Set when this response is the answer to a create submit. */
  createdClient?: CreatedClient
  /** Drupal's own form attributes. */
  attributes?: Record<string, unknown>
  method?: string
}>()

const { t } = useI18n()
const { title, messages } = useKbCePage()
const { copy } = useCopyText()

const clients = computed(() => props.clients ?? [])

const createdFields = computed(() => props.createdClient
  ? [
      { label: t('forms.agents.clientId'), copyLabel: t('forms.agents.copyClientId'), value: props.createdClient.clientId, testId: 'created-client-id' },
      { label: t('forms.agents.clientSecret'), copyLabel: t('forms.agents.copyClientSecret'), value: props.createdClient.secret, testId: 'created-client-secret' },
    ]
  : [])

/** The MCP endpoint, on the origin the reader is already on. */
const origin = useRequestURL().origin
const mcpUrl = mcpEndpoint(origin)
const claudeCodeCommand = claudeCodeConnectCommand(origin)

/** Where the agent exchanges the credentials below for a token. */
const tokenUrl = backendUrl(useRuntimeConfig().public.drupalBaseUrl as string | undefined, '/oauth/token')

const action = useRoute().fullPath
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <!-- Breadcrumbs, not the navbar's own title: `UDashboardNavbar` renders
         that as an `h1`, and the page's heading belongs in its `main`. -->
    <ChromeAppNavbar :crumbs="[{ label: account ?? t('forms.agents.account'), icon: 'i-lucide-circle-user' }, { label: title }]" />
    <ChromePageBody>
      <main id="main-content" tabindex="-1" class="mx-auto w-full max-w-[1200px] px-4 py-6 focus:outline-none sm:px-7 sm:py-8">
        <DrupalCeMessages :messages="messages" class="mb-6" />

        <h1 class="mb-2 text-[26px] font-bold leading-[1.15] tracking-tight text-highlighted sm:text-[30px]">
          {{ title }}
        </h1>
        <p class="mb-8 max-w-[70ch] text-[15px] leading-relaxed text-muted">
          <i18n-t keypath="forms.agents.intro" scope="global">
            <template #account>
              <strong class="text-highlighted">{{ account ?? t('forms.agents.you') }}</strong>
            </template>
          </i18n-t>
        </p>

        <!-- The one render the secret gets: it arrives as a prop of this
             response, not in Drupal's messages, which the app's other Drupal
             calls can drain before this page renders. -->
        <section
          v-if="createdClient"
          aria-labelledby="created-heading"
          data-testid="created-client"
          class="mb-8 rounded-lg border border-warning/50 bg-warning/5 p-4 sm:p-5"
        >
          <h2 id="created-heading" class="mb-1 text-[17px] font-semibold tracking-tight text-highlighted">
            {{ t('forms.agents.createdHeading') }}
          </h2>
          <p class="mb-4 max-w-[70ch] text-[14px] leading-relaxed text-muted">
            <i18n-t keypath="forms.agents.createdBody" scope="global">
              <template #label>
                <strong class="text-highlighted">{{ createdClient.label }}</strong>
              </template>
            </i18n-t>
          </p>
          <dl class="grid gap-3 sm:grid-cols-2">
            <div v-for="field in createdFields" :key="field.label" class="min-w-0">
              <dt class="mb-1 text-[13px] font-semibold text-highlighted">
                {{ field.label }}
              </dt>
              <dd class="flex items-center gap-2 rounded-md border border-default bg-default p-2">
                <code
                  :data-testid="field.testId"
                  class="min-w-0 flex-1 break-all px-1 font-mono text-[13px] leading-relaxed text-highlighted"
                >{{ field.value }}</code>
                <UButton
                  color="neutral"
                  variant="subtle"
                  size="sm"
                  icon="i-lucide-copy"
                  :aria-label="field.copyLabel"
                  class="min-h-11 min-w-11 shrink-0 justify-center"
                  @click="copy(field.value, field.label)"
                />
              </dd>
            </div>
          </dl>
          <p class="mt-4 max-w-[70ch] text-[13px] leading-relaxed text-muted">
            <i18n-t keypath="forms.agents.exchange" scope="global">
              <template #tokenUrl>
                <code class="font-mono text-highlighted">{{ tokenUrl }}</code>
              </template>
              <template #grant>
                <a
                  :href="GRANT_DOCS"
                  target="_blank"
                  rel="noopener"
                  class="underline underline-offset-2 hover:text-highlighted"
                >{{ t('forms.agents.grant') }}</a>
              </template>
              <template #header>
                <code class="font-mono text-highlighted">{{ BEARER_HEADER }}</code>
              </template>
              <template #mcpUrl>
                <code class="font-mono text-highlighted">{{ mcpUrl }}</code>
              </template>
            </i18n-t>
          </p>
        </section>

        <div class="mb-8 grid items-start gap-5 xl:grid-cols-2 xl:gap-6">
          <section
            aria-labelledby="connect-heading"
            class="rounded-lg border border-default p-4 sm:p-5"
          >
            <h2 id="connect-heading" class="mb-1 text-[17px] font-semibold tracking-tight text-highlighted">
              {{ t('forms.agents.connectHeading') }}
            </h2>
            <p class="mb-4 max-w-[70ch] text-[14px] leading-relaxed text-muted">
              {{ t('forms.agents.connectBody') }}
            </p>

            <div class="mb-4 flex items-center gap-2 rounded-md border border-default bg-elevated/40 p-2">
              <!-- Wrapped, not scrolled: the whole URL has to be readable to be
                   checked against what a client was pointed at. -->
              <code
                data-testid="mcp-url"
                class="min-w-0 flex-1 break-all px-1 font-mono text-[13px] leading-relaxed text-highlighted"
              >{{ mcpUrl }}</code>
              <UButton
                color="neutral"
                variant="subtle"
                size="sm"
                icon="i-lucide-copy"
                :aria-label="t('forms.agents.copyMcpUrl', { url: mcpUrl })"
                class="min-h-11 min-w-11 shrink-0 justify-center"
                @click="copy(mcpUrl, t('forms.agents.mcpUrl'))"
              />
            </div>

            <dl class="mb-4 flex flex-col gap-3">
              <div>
                <dt class="mb-1 text-[13px] font-semibold text-highlighted">
                  {{ t('forms.agents.claudeAi') }}
                </dt>
                <dd class="text-[14px] leading-relaxed text-muted">
                  {{ t('forms.agents.claudeAiBody') }}
                </dd>
              </div>
              <div>
                <dt class="mb-1 text-[13px] font-semibold text-highlighted">
                  {{ t('forms.agents.claudeCode') }}
                </dt>
                <dd class="flex items-center gap-2 rounded-md border border-default bg-elevated/40 p-2">
                  <code
                    data-testid="mcp-claude-code"
                    class="min-w-0 flex-1 break-all px-1 font-mono text-[13px] leading-relaxed text-highlighted"
                  >{{ claudeCodeCommand }}</code>
                  <UButton
                    color="neutral"
                    variant="subtle"
                    size="sm"
                    icon="i-lucide-copy"
                    :aria-label="t('forms.agents.copyClaudeCode')"
                    class="min-h-11 min-w-11 shrink-0 justify-center"
                    @click="copy(claudeCodeCommand, t('forms.agents.command'))"
                  />
                </dd>
              </div>
            </dl>

            <p class="max-w-[70ch] text-[13px] leading-relaxed text-dimmed">
              {{ t('forms.agents.headlessHint') }}
            </p>
          </section>

          <section
            aria-labelledby="create-heading"
            class="rounded-lg border border-default p-4 sm:p-5"
          >
            <h2 id="create-heading" class="mb-1 text-[17px] font-semibold tracking-tight text-highlighted">
              {{ t('forms.agents.provisionHeading') }}
            </h2>
            <p class="mb-4 max-w-[70ch] text-[14px] leading-relaxed text-muted">
              {{ t('forms.agents.provisionBody') }}
            </p>
            <form
              v-bind="attributes ?? {}"
              :method="method ?? 'post'"
              :action="action"
              class="drupal-form"
            >
              <slot />
            </form>
          </section>
        </div>

        <section aria-labelledby="clients-heading">
          <h2 id="clients-heading" class="mb-3 text-[17px] font-semibold tracking-tight text-highlighted">
            {{ t('forms.agents.clientsHeading') }}
          </h2>
          <!-- Focusable and named: the table keeps its columns aligned by
               scrolling rather than reflowing, and a scroll container a keyboard
               cannot reach is unusable. -->
          <div
            v-if="clients.length"
            data-testid="api-clients"
            role="region"
            aria-labelledby="clients-heading"
            tabindex="0"
            class="overflow-x-auto rounded-lg border border-default focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ui-primary)"
          >
            <table class="w-full min-w-[52rem] border-collapse text-left text-[14px]">
              <caption class="sr-only">
                {{ t('forms.agents.clientsCaption', { account: account ?? t('forms.agents.you') }) }}
              </caption>
              <thead>
                <tr class="border-b border-default bg-elevated/40 text-[12px] uppercase tracking-wide text-dimmed">
                  <th scope="col" class="px-4 py-2.5 font-semibold">
                    {{ t('forms.agents.colClient') }}
                  </th>
                  <th scope="col" class="px-4 py-2.5 font-semibold">
                    {{ t('forms.agents.colStatus') }}
                  </th>
                  <th scope="col" class="px-4 py-2.5 font-semibold">
                    {{ t('forms.agents.clientId') }}
                  </th>
                  <th scope="col" class="px-4 py-2.5 font-semibold">
                    {{ t('forms.agents.colConnected') }}
                  </th>
                  <th scope="col" class="px-4 py-2.5 font-semibold">
                    {{ t('forms.agents.colLastUsed') }}
                  </th>
                  <th scope="col" class="px-4 py-2.5 text-right font-semibold">
                    {{ t('forms.agents.colAction') }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="client in clients"
                  :key="client.clientId"
                  data-testid="api-client"
                  class="border-b border-default last:border-b-0"
                >
                  <th scope="row" class="min-w-[11rem] px-4 py-3 text-left align-middle font-semibold text-highlighted">
                    {{ client.label }}
                  </th>
                  <td class="px-4 py-3 align-middle">
                    <UBadge
                      :color="client.revoked ? 'neutral' : 'success'"
                      variant="soft"
                      size="sm"
                      :data-status="client.revoked ? 'revoked' : 'active'"
                    >
                      {{ client.revoked ? t('forms.agents.revoked') : t('forms.agents.active') }}
                    </UBadge>
                  </td>
                  <td class="px-4 py-3 align-middle">
                    <code class="whitespace-nowrap font-mono text-[12px] text-dimmed">{{ client.clientId }}</code>
                  </td>
                  <td class="whitespace-nowrap px-4 py-3 align-middle text-muted">
                    {{ connectedCell(t, client.created) }}
                  </td>
                  <!-- To the hour, which is the resolution Drupal records. -->
                  <td class="whitespace-nowrap px-4 py-3 align-middle text-muted">
                    {{ lastUsedCell(t, client.lastUsed) }}
                  </td>
                  <td class="px-4 py-3 text-right align-middle">
                    <UButton
                      v-if="client.revokeUrl"
                      :to="client.revokeUrl"
                      external
                      data-testid="revoke-client"
                      color="neutral"
                      variant="ghost"
                      size="sm"
                      icon="i-lucide-ban"
                      class="min-h-11"
                      :aria-label="t('forms.agents.revokeClient', { label: client.label })"
                    >
                      {{ t('forms.agents.revoke') }}
                    </UButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="text-[14px] text-muted">
            {{ t('forms.agents.empty') }}
          </p>
        </section>
      </main>
    </ChromePageBody>
  </div>
</template>
