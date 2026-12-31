/**
 * Client-safe type surface of the credential seam: the reference brand, the
 * reference view crossing the Remote wire, and the seam's Cordis event
 * declaration. Types only — no runtime code, and nothing here reaches a
 * Host-only symbol, so a Client compilation face reads exactly the signature
 * the Host emits.
 *
 * @module @astra-lab-group/astra-dsh-credentials/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'

/** Nominal reference to one credential: a POSIX-style environment-variable name. */
export type CredentialRef = Branded<'CredentialRef'>

/**
 * Configuration facts and an optional provider-masked preview for one
 * reference. The full credential is never part of this view.
 */
export interface CredentialInfo {
  /** Whether resolving the reference would currently return a value. */
  configured: boolean
  /** Source layer currently supplying the value; absent while unconfigured. */
  source?: string
  /** Whether the active provider can write this reference. */
  writable: boolean
  /** Provider-generated masked preview of a stored value; never the full value. */
  masked?: string
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Committed change to a stored credential: a `set` or an `unset`. Listener
     * failures are contained and logged — a sync throw and an async rejection
     * alike — without changing the committed operation's outcome.
     * @param ref - the reference whose stored value changed.
     * @mode emit
     */
    'agentCredentials/reference-updated'(ref: CredentialRef): void
  }
}
