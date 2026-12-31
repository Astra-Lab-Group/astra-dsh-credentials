/**
 * The agent credential domain (`ctx.credentials`): the credentials an agent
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
import type {
  ApiKeyRecord,
  CredentialInfo,
  CredentialKey,
  CredentialRecord,
  CredentialRecordEntry,
  CredentialRecordInfo,
  CredentialRef,
  GrantRecord,
} from './types.ts'
import { credentialTool } from './tool.ts'

export type {
  ApiKeyRecord,
  CredentialInfo,
  CredentialKey,
  CredentialRecord,
  CredentialRecordEntry,
  CredentialRecordInfo,
  CredentialRef,
  GrantRecord,
} from './types.ts'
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
 * The record half of the harness keyring, as this domain uses it.
 *
 * A structural slice rather than an import: the keyring is a sibling domain
 * over the same vault hub, and depending on its package would tie every
 * consumer of this seam to the keyring's version. The five methods are the
 * whole record surface upstream's `CredentialProvider` declares, so a keyring
 * that satisfies it serves an upstream package unmodified.
 */
interface KeyringRecordSurface {
  readRecord(key: CredentialKey): Promise<CredentialRecord | undefined>
  describeRecord(key: CredentialKey): Promise<CredentialRecordInfo>
  listRecords(): Promise<readonly CredentialRecordEntry[]>
  modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined>
  deleteRecord(key: CredentialKey): Promise<void>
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

/** Both halves of a {@link CredentialKey}: a lowercase hyphenated identifier. */
const KEY_SEGMENT_PATTERN = /^[a-z][a-z0-9-]*$/

/**
 * Whether a raw string could be a {@link CredentialKey} segment at all.
 * Consumers whose addressing units come from somewhere else — a settings dict
 * key, a library's own provider id — ask this before building a key, because a
 * unit outside the grammar can never have stored a record and should read as
 * "nothing stored" rather than as a thrown error.
 * @param value - candidate segment.
 * @returns true when {@link credentialKey} would accept it as either segment.
 */
export function isCredentialKeySegment(value: string): boolean {
  return KEY_SEGMENT_PATTERN.test(value)
}

/**
 * Brand a scope and an id as a {@link CredentialKey}.
 * @param scope - the owning plugin's registered name, such as `llm-pi-ai`.
 * @param id - that plugin's own addressing unit, such as a provider route key.
 * @returns the branded key.
 * @throws TypeError when either segment is not a lowercase hyphenated identifier.
 */
export function credentialKey(scope: string, id: string): CredentialKey {
  for (const segment of [scope, id]) {
    if (!KEY_SEGMENT_PATTERN.test(segment)) {
      throw new TypeError(`credential key segment "${segment}" must match ${String(KEY_SEGMENT_PATTERN)}`)
    }
  }
  return brandString<CredentialKey>(`${scope}/${id}`)
}

/**
 * Brand a stored `<scope>/<id>` string as a {@link CredentialKey}. This is the
 * read half of {@link credentialKey}, for a provider admitting keys off disk.
 * @param value - candidate key in its joined form.
 * @returns the branded key.
 * @throws TypeError when the value is not exactly two valid segments.
 */
export function parseCredentialKey(value: string): CredentialKey {
  const segments = value.split('/')
  const [scope, id] = segments
  if (segments.length !== 2 || scope === undefined || id === undefined) {
    throw new TypeError(`credential key "${value}" must be "<scope>/<id>"`)
  }
  return credentialKey(scope, id)
}

/**
 * The owning plugin's name for one key. A record whose scope names no
 * currently registered owner is an orphan, which a configuration surface must
 * report as such rather than as a working credential.
 * @param key - the key to read.
 * @returns the scope segment.
 */
export function credentialKeyScope(key: CredentialKey): string {
  return key.slice(0, key.indexOf('/'))
}

/**
 * The owning plugin's own addressing unit for one key — the half that plugin
 * chose, such as a provider route.
 * @param key - the key to read.
 * @returns the id segment.
 */
export function credentialKeyId(key: CredentialKey): string {
  return key.slice(key.indexOf('/') + 1)
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    credentials: CredentialService
  }
  interface Events {
    /**
     * Committed change to a stored credential: a `set` or an `unset`.
     * Listener failures are contained and logged — a sync throw and an async
     * rejection alike — without changing the committed operation's outcome.
     * @param ref - the reference whose stored value changed.
     * @mode emit
     */
    'credentials/reference-updated'(ref: CredentialRef): void
  }
}

/**
 * The agent credential domain (`ctx.credentials`).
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
    super(ctx, 'credentials')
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
      throw new Error('credentials: no vault hub to look a backend up in')
    }
    const registration = this.hub.lookupRegistration(name)
    if (registration === undefined) {
      throw new Error(
        `credentials: no backend named "${name}" is registered `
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
      this.ctx.logger.warn('credentials: backend %s did not initialise: %o', name, error)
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
      this.ctx.logger.warn('credentials: backend %s could not answer %o: %o', this.backendName, ref, error)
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
      this.ctx.logger.warn('credentials: backend %s could not describe %o: %o', this.backendName, ref, error)
      return { configured: false, writable }
    }
  }

  /**
   * Durably store one value. Empty values are rejected (use {@link unset}).
   * @param ref - the reference to store.
   * @param value - the non-empty secret value.
   */
  async set(ref: CredentialRef, value: string): Promise<void> {
    if (!isCredentialRefName(ref)) throw new Error(`credentials: "${ref}" is not a credential reference`)
    if (value === '') throw new Error('credentials: an empty value is not a stored credential; use unset')
    const backend = this.backend
    if (backend?.set === undefined) {
      throw new Error(`credentials: backend "${this.backendName ?? 'none'}" cannot write`)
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
      throw new Error(`credentials: backend "${this.backendName ?? 'none'}" cannot write`)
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
      this.ctx.logger.warn('credentials: backend %s did not close cleanly: %o', this.backendName, error)
    }
    this.backend = undefined
    this.backendName = undefined
  }

  /* ------------------------------------------------------------------------
   * Records: structured values a plugin owns, addressed `<scope>/<id>`.
   *
   * Upstream packages (the connection's browser-session grant, the account's
   * OAuth grant, the settings controller's provider records) call these
   * through `ctx.credentials`. The storage is the keyring's: one `record:<key>`
   * namespace in the same vault backend, so a record written here is the one
   * the keyring reads and vice versa. Delegating rather than duplicating is
   * what keeps a single copy — two stores would let a token refresh land in
   * one and be invisible to the other.
   * ---------------------------------------------------------------------- */

  /** The keyring service, when the composition mounts one. */
  private keyring(): KeyringRecordSurface | undefined {
    // `ctx.get` reads a service without an `inject` requirement, which is what
    // lets a composition without a keyring still mount this domain — the
    // record operations then fail with a message naming what is missing, and
    // the reference half (the agent domain) keeps working.
    return this.ctx.get('keyring') as KeyringRecordSurface | undefined
  }

  /** The keyring, or a failure naming what is missing. */
  private requireKeyring(): KeyringRecordSurface {
    const keyring = this.keyring()
    if (keyring === undefined) {
      throw new Error(
        'credentials: record operations need the keyring service; '
        + 'no plugin named "keyring" is mounted in this composition',
      )
    }
    return keyring
  }

  /**
   * Read one stored record.
   * @param key - the record to read.
   * @returns the record, or `undefined` while none is stored.
   */
  async readRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    return this.requireKeyring().readRecord(key)
  }

  /**
   * Describe one record for configuration surfaces without exposing its value.
   * @param key - the record to describe.
   * @returns presence, discriminant, and writability.
   */
  async describeRecord(key: CredentialKey): Promise<CredentialRecordInfo> {
    return this.requireKeyring().describeRecord(key)
  }

  /**
   * Enumerate every stored record's address and tag.
   * @returns every stored record, values excluded.
   */
  async listRecords(): Promise<readonly CredentialRecordEntry[]> {
    return this.requireKeyring().listRecords()
  }

  /**
   * Serialized read-modify-write over one record — the only write path.
   * @param key - the record to modify.
   * @param mutate - receives the current record and returns its replacement, or `undefined` to leave it.
   * @returns the record after the write, or the current one when `mutate` declined.
   */
  async modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    const keyring = this.requireKeyring()
    const before = await keyring.readRecord(key)
    const next = await keyring.modifyRecord(key, mutate)
    // An event claims a committed change; a `mutate` that declined wrote
    // nothing and must not look like a change to a listener.
    if (next !== before) this.notifyRecordUpdated(key)
    return next
  }

  /**
   * Remove one record; removing an absent record is a no-op and emits nothing.
   * @param key - the record to remove.
   */
  async deleteRecord(key: CredentialKey): Promise<void> {
    const keyring = this.requireKeyring()
    const present = (await keyring.readRecord(key)) !== undefined
    await keyring.deleteRecord(key)
    if (present) this.notifyRecordUpdated(key)
  }

  /**
   * Fan `credentials/record-updated` out with contained listener failures, on
   * the same terms as {@link notifyUpdated}.
   * @param key - the record whose stored value changed.
   */
  protected notifyRecordUpdated(key: CredentialKey): void {
    const args = ['credentials/record-updated', key]
    for (const listener of this.ctx.events.dispatch('emit', args) as Array<(...listenerArgs: unknown[]) => unknown>) {
      try {
        const returned = listener(key)
        if (returned != null && typeof (returned as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(returned as PromiseLike<unknown>).then(undefined, (error: unknown) => {
            this.warnListenerFailure(key, error)
          })
        }
      } catch (error) {
        this.warnListenerFailure(key, error)
      }
    }
  }

  /**
   * Fan `credentials/reference-updated` out with contained listener failures:
   * every listener runs, and a sync throw or async rejection is logged without
   * changing the committed operation's outcome. Called only after the write
   * actually committed, so a broken observer can never make a durable change
   * look failed.
   * @param ref - the reference whose stored value changed.
   */
  protected notifyUpdated(ref: CredentialRef): void {
    const args = ['credentials/reference-updated', ref]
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
    this.ctx.logger.warn('credentials: a credentials/reference-updated listener for "%s" failed', subject)
    this.ctx.logger.warn(error)
  }
}

export default CredentialService
