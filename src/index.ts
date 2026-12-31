/**
 * The agent credential domain (`ctx.agentCredentials`): the credentials an agent
 * looks up to reach a system — a website account, a signing key, a machine
 * identity.
 *
 * This is the agent half of the split, and the split follows *who reads*. The
 * harness keyring holds what the harness itself needs to run (an OAuth grant,
 * an upstream API key, a backend's master password) and no component running on
 * behalf of a model reads it. This domain holds what an agent asks for by name.
 * Mixing them would make one mistake into two: a model that could read a
 * harness grant could use it as its own.
 *
 * It is one *domain* over the vault hub, like the keyring. A configuration
 * registers backends on the hub; this domain names the one it uses, so a
 * deployment changes medium without a consumer learning about it.
 *
 * The reference is a POSIX-identifier-shaped name (`DEEPSEEK_API_KEY`), the
 * shape configuration already carries. Resolution is per call: nothing is
 * cached across operations, so a rotated value reaches the next operation
 * without a restart.
 *
 * @module @astra-lab-group/astra-dsh-credentials
 */

import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  describeShortfall,
  missingOperations,
  type ResolvedSecret,
  type VaultBackend,
  type VaultCapabilities,
  type VaultDescription,
  type VaultHub,
  type VaultOptions,
} from '@astra-lab-group/astra-dsh-vault'
import type { CredentialInfo, CredentialRef } from './types.ts'
import { credentialTool } from './tool.ts'

export type { CredentialInfo, CredentialRef } from './types.ts'
export type {
  ResolvedSecret,
  VaultBackend,
  VaultCapabilities,
  VaultDescription,
  VaultOptions,
} from '@astra-lab-group/astra-dsh-vault'

/** One tool registry entry: what the domain registers into. */
interface ToolRegistry {
  register(definition: unknown): unknown
}

/**
 * The medium-level namespace this domain's entries live under.
 *
 * Two domains may name the same backend — a backend is a medium, and a
 * deployment that keeps the harness's own secrets and an agent's credentials in
 * one store is the ordinary case. This namespace is what keeps them apart
 * there: `DEEPSEEK_API_KEY` is an agent credential to this domain and a harness
 * key to the keyring, and neither may read the other's value. A colon cannot
 * appear in a reference name, so a namespaced name can never be mistaken for a
 * plain one.
 */
const AGENT_NAMESPACE = 'agent:'

/** The medium-level name one reference is stored under. */
function agentName(ref: string): string {
  return `${AGENT_NAMESPACE}${ref}`
}

/** One resolved credential value and the source layer that supplied it. */
export type ResolvedCredential = ResolvedSecret

/** A credential reference is a POSIX shell identifier. */
const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Brand a raw string as a {@link CredentialRef}.
 * @param value - candidate reference; a POSIX shell identifier such as `DEEPSEEK_API_KEY`.
 * @returns the branded reference.
 */
export function credentialRef(value: string): CredentialRef {
  if (!isCredentialRefName(value)) {
    throw new TypeError(`credential ref "${value}" must match ${String(REF_PATTERN)}`)
  }
  return brandString<CredentialRef>(value)
}

/**
 * Whether a raw string could name a reference at all. Consumers that receive
 * environment-variable names from somewhere else — a provider library's own
 * ambient discovery, a hook payload — ask this before resolving, because a name
 * outside the grammar has no reference to miss and should read as "not set"
 * rather than as a thrown error.
 * @param value - candidate reference.
 * @returns true when {@link credentialRef} would accept it.
 */
export function isCredentialRefName(value: string): boolean {
  return REF_PATTERN.test(value)
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentCredentials: CredentialService
  }
  interface Events {
    /**
     * Committed change to a stored credential: a `set` or an `unset`.
     * Listener failures are contained and logged — a sync throw and an async
     * rejection alike — without changing the committed operation's outcome.
     * @param ref - the reference whose stored value changed.
     * @mode emit
     */
    'agentCredentials/reference-updated'(ref: CredentialRef): void
  }
}

/**
 * The agent credential domain (`ctx.agentCredentials`).
 *
 * Resolution is per call: nothing is cached across operations, so a value
 * changed in the store reaches the next read. The domain needs `read`; a
 * shortfall is reported at load with both sides named. A backend that cannot be
 * opened is logged and left unset — a harness whose owner configured no store
 * must still start.
 */
export class CredentialService extends Service {
  private backend?: VaultBackend
  private backendName?: string

  constructor(ctx: Context, private readonly hub?: VaultHub) {
    super(ctx, 'agentCredentials')
    // A credential seam that offered no way for an agent to ask would be a
    // store nothing reads. The tool is part of the domain, registered when a
    // tool registry is present: a host without one (a composition that never
    // gives a model tools) simply has no `credential` tool, rather than a
    // credential domain that failed to load.
    ctx.inject(['tools'], (inner) => {
      // A structural slice rather than a dependency on the tool package: the
      // registry is one method, and a contract package that imported the whole
      // tool service would tie every consumer to its version.
      const registry = (inner as unknown as { tools: ToolRegistry }).tools
      registry.register(credentialTool(this))
    })
  }

  /**
   * Name the backend this domain uses. Called by the composition that wires
   * the credential seam.
   *
   * The operations the domain needs are checked against what the backend
   * declares, and a shortfall fails here — with both sides named — rather than
   * at the moment of an operation the store could never do.
   *
   * @param name - the name the backend is registered under on the hub.
   * @param options - options handed to the backend's `init`.
   */
  async use(name: string, options?: VaultOptions): Promise<void> {
    if (this.hub === undefined) {
      throw new Error('agentCredentials: no vault hub to look a backend up in')
    }
    const registration = this.hub.lookupRegistration(name)
    if (registration === undefined) {
      throw new Error(
        `agentCredentials: no backend named "${name}" is registered `
        + `(registered: ${this.hub.list().join(', ') || 'none'})`,
      )
    }

    const needed = ['read'] as const
    const missing = missingOperations(registration.backend, needed)
    if (missing.length > 0) {
      throw new Error(describeShortfall(registration.backend, needed, missing))
    }

    if (this.backend !== undefined && this.backend !== registration.backend) {
      await this.backend.close()
    }
    this.backend = registration.backend
    this.backendName = name
    try {
      // Through the hub, so the backend receives the hub's bootstrap source
      // and never has to read the environment itself.
      await this.hub.open(name, options)
    } catch (error) {
      // A backend that cannot unlock means "unconfigured", never a crash.
      this.ctx.logger.warn('agentCredentials: backend %s did not initialise: %o', name, error)
    }
  }

  /** The backend name in use, when one was named. */
  get activeBackend(): string | undefined {
    return this.backendName
  }

  /**
   * Whether the backend in use can serve a capability. A consumer asks before
   * relying on attachments or TOTP, so an unsupported kind fails where the
   * consumer can explain it rather than at resolve time.
   * @param capability - the capability matrix member to test.
   */
  supports(capability: Exclude<keyof VaultCapabilities, 'operations'>): boolean {
    const backend = this.backend
    return backend !== undefined && backend.capabilities[capability] === true
  }

  /**
   * Resolve one reference to its current value. Resolution is per call:
   * consumers re-resolve at each operation and must not cache across
   * operations — that per-operation read is what makes a changed credential
   * reach the next operation without a restart.
   * @param ref - the reference to resolve.
   * @returns the value and its source, or `undefined` while unconfigured.
   */
  async resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    if (!isCredentialRefName(ref)) return undefined
    const backend = this.backend
    if (backend === undefined) return undefined
    try {
      return await backend.resolve(agentName(ref))
    } catch (error) {
      // A failing backend is logged and read as unset: a locked store must not
      // take the harness down.
      this.ctx.logger.warn('agentCredentials: backend %s could not answer %o: %o', this.backendName, ref, error)
      return undefined
    }
  }

  /**
   * Describe one reference for configuration surfaces without exposing the
   * full value.
   * @param ref - the reference to describe.
   * @returns configured state, supplying source, writability, and optional masked preview.
   */
  async describe(ref: CredentialRef): Promise<CredentialInfo> {
    const writable = this.backend?.capabilities.operations.includes('write') === true
    if (!isCredentialRefName(ref)) return { configured: false, writable }
    const backend = this.backend
    if (backend === undefined) return { configured: false, writable }
    try {
      const described = await backend.describe(agentName(ref))
      return {
        configured: described.configured,
        ...(described.source === undefined ? {} : { source: described.source }),
        writable,
        ...(described.masked === undefined ? {} : { masked: described.masked }),
      }
    } catch (error) {
      this.ctx.logger.warn('agentCredentials: backend %s could not describe %o: %o', this.backendName, ref, error)
      return { configured: false, writable }
    }
  }

  /**
   * Durably store one value. Empty values are rejected (use {@link unset}).
   * @param ref - the reference to store.
   * @param value - the non-empty secret value.
   */
  async set(ref: CredentialRef, value: string): Promise<void> {
    if (!isCredentialRefName(ref)) throw new Error(`agentCredentials: "${ref}" is not a credential reference`)
    if (value === '') throw new Error('agentCredentials: an empty value is not a stored credential; use unset')
    const backend = this.backend
    if (backend?.set === undefined) {
      throw new Error(`agentCredentials: backend "${this.backendName ?? 'none'}" cannot write`)
    }
    await backend.set(agentName(ref), value)
    this.notifyUpdated(ref)
  }

  /**
   * Remove one reference; removing an absent reference is a no-op and emits
   * nothing — an event claims a committed change, and there was none.
   * @param ref - the reference to remove.
   */
  async unset(ref: CredentialRef): Promise<void> {
    if (!isCredentialRefName(ref)) return
    const backend = this.backend
    if (backend?.unset === undefined) {
      throw new Error(`agentCredentials: backend "${this.backendName ?? 'none'}" cannot write`)
    }
    let present = false
    try {
      present = (await backend.describe(agentName(ref))).configured
    } catch {
      // A backend that cannot say still gets the removal; the notification is
      // the only thing we decline to claim.
      present = false
    }
    await backend.unset(agentName(ref))
    if (present) this.notifyUpdated(ref)
  }

  /** Release the backend in use. */
  async close(): Promise<void> {
    const backend = this.backend
    if (backend === undefined) return
    try {
      await backend.close()
    } catch (error) {
      this.ctx.logger.warn('agentCredentials: backend %s did not close cleanly: %o', this.backendName, error)
    }
    this.backend = undefined
    this.backendName = undefined
  }

  /**
   * Fan `agentCredentials/reference-updated` out with contained listener failures:
   * every listener runs, and a sync throw or async rejection is logged without
   * changing the committed operation's outcome. Called only after the write
   * actually committed, so a broken observer can never make a durable change
   * look failed.
   * @param ref - the reference whose stored value changed.
   */
  protected notifyUpdated(ref: CredentialRef): void {
    const args = ['agentCredentials/reference-updated', ref]
    for (const listener of this.ctx.events.dispatch('emit', args) as Array<(...listenerArgs: unknown[]) => unknown>) {
      try {
        const returned = listener(ref)
        if (returned != null && typeof (returned as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(returned as PromiseLike<unknown>).then(undefined, (error: unknown) => {
            this.warnListenerFailure(ref, error)
          })
        }
      } catch (error) {
        this.warnListenerFailure(ref, error)
      }
    }
  }

  /** Contained-listener diagnostic shared by the sync and async failure paths. */
  private warnListenerFailure(subject: string, error: unknown): void {
    this.ctx.logger.warn('agentCredentials: a agentCredentials/reference-updated listener for "%s" failed', subject)
    this.ctx.logger.warn(error)
  }
}

export default CredentialService
