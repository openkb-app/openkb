import type { ComposerTranslation } from 'vue-i18n'
import { SPACE_TRUST_LEVELS, type KbSpaceReadAccess, type KbSpaceTrust } from '#shared/utils/kb-spaces'

/**
 * The space-policy texts, shared by the create dialog and the settings dialog
 * so their labels and hints are one source, not two that can drift.
 */
export interface PolicyChoice<T> {
  value: T
  label: string
  icon: string
  hint: string
}

/** A yes/no policy shown as a switch: the label names the on-state. */
export interface PolicyFlag {
  label: string
  /** What the current state does — the switch shows the one that applies. */
  hint: { on: string, off: string }
}

/** Read access — who may read a space. Members only is the default for a new one. */
export function readAccessChoices(t: ComposerTranslation): PolicyChoice<KbSpaceReadAccess>[] {
  return [
    {
      value: 'members_only',
      label: t('session.spacePolicy.membersOnly'),
      icon: 'i-lucide-lock',
      hint: t('session.spacePolicy.membersOnlyHint'),
    },
    {
      value: 'all_users',
      label: t('session.spacePolicy.allUsers'),
      icon: 'i-lucide-building',
      hint: t('session.spacePolicy.allUsersHint'),
    },
  ]
}

/** Editing workflow — whether publishing waits for a review. On is the default. */
export function moderationPolicyFlag(t: ComposerTranslation): PolicyFlag {
  return {
    label: t('session.spacePolicy.moderation'),
    hint: {
      on: t('session.spacePolicy.moderationOn'),
      off: t('session.spacePolicy.moderationOff'),
    },
  }
}

/**
 * Agent review — whether a block an agent wrote waits for a human sign-off.
 * On is the default, and it holds in a wiki space too.
 */
export function agentReviewPolicyFlag(t: ComposerTranslation): PolicyFlag {
  return {
    label: t('session.spacePolicy.agentReview'),
    hint: {
      on: t('session.spacePolicy.agentReviewOn'),
      off: t('session.spacePolicy.agentReviewOff'),
    },
  }
}

/** The trust levels of a space, highest first; Normal is the default. */
export function trustChoices(t: ComposerTranslation): Array<{ value: KbSpaceTrust, label: string }> {
  return SPACE_TRUST_LEVELS.map(value => ({
    value,
    label: t(`session.spacePolicy.trustLevel.${value}`),
  }))
}
