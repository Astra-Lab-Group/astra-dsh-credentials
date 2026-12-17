/**
 * The vault-backend extension point and the chain that puts a vault in front
 * of the ambient local layers.
 *
 * A vault backend owns everything tool-specific: unlock strategy, seed
 * attribute names, session lifetimes, staleness. The seam never special-cases
 * one — a backend declares what it can serve and maps the generic field
 * vocabulary onto its own tool.
 *
 * @module astra-dsh-credentials/vault
 */

import type { CredentialInfo, CredentialRef } from './types.ts'
import type { ResolvedCredential } from './index.ts'

/**
 * What a vault backend can serve. The seam validates a composition against
 * this matrix at load; a requested kind the backend does not declare fails
 * with the kind and backend named, never a silent empty.
 */
export interface VaultCapabilities {
  /** Named custom fields (the house convention's main channel). */
  attributes: boolean
  /** The entry's username and password (website/service entries). */
  usernamePassword: boolean
  /** Named binary attachments, resolved to an exported temp-file path. */
  attachments: boolean
  /** One-time passwords, computed fresh at every resolve. */
  totp: boolean
  /** Passkeys. Every CLI surveyed can store but not read them. */
  passkey: boolean
  /** Listing entries in bulk. */
  bulkList: boolean
  /** Vault backends are read-only: the local layers remain the write target. */
  readonly writable: false
}

/** Options handed to {@link VaultBackend.init}; the shape is backend-specific. */
export type VaultOptions = Record<string, unknown>

/**
 * A vault backend. Thin by contract: everything tool-agnostic (chain order,
 * local fallback, capability validation) belongs to the seam package.
 */
export interface VaultBackend {
  /** Stable id used in composition, e.g. `keepassxc`. */
  readonly id: string
  readonly capabilities: VaultCapabilities
  /** Unlock and warm up. Failure means "unconfigured", never a crash. */
  init(options: VaultOptions): Promise<void>
  /** Resolve one reference. Per call; staleness is the backend's concern. */
  resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined>
  /** Describe without exposing values — configured state and source only. */
  describe(ref: CredentialRef): Promise<CredentialInfo>
  /** Release locks, sessions and temp files. */
  close(): Promise<void>
}
