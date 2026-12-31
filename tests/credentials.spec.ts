import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { VaultHub } from '@astra-lab-group/astra-dsh-vault'
import { CredentialService, credentialKey, credentialRef, isCredentialRefName } from '../src/index.ts'
import type { CredentialRecord, CredentialRef } from '../src/index.ts'
import { MemoryVaultBackend } from './memory.ts'

const REF = credentialRef('DEEPSEEK_API_KEY')

/** Seed names are what a consumer uses; the medium holds them namespaced. */
function agentSeed(seed: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(seed).map(([k, v]) => [`agent:${k}`, v]))
}

/** Boot a ctx whose credential domain names the in-memory backend. */
async function boot(seed: Record<string, string> = {}): Promise<Context> {
  const hub = new VaultHub()
  hub.register({ name: 'memory', backend: new MemoryVaultBackend(agentSeed(seed)) })
  const ctx = new Context()
  await ctx.plugin(CredentialService, hub)
  await ctx.credentials.use('memory')
  return ctx
}

describe('credentialRef', () => {
  it('brands POSIX shell identifiers', () => {
    expect(credentialRef('DEEPSEEK_API_KEY')).toBe('DEEPSEEK_API_KEY')
    expect(credentialRef('_private')).toBe('_private')
    expect(credentialRef('lower_case9')).toBe('lower_case9')
  })

  it('rejects every other shape', () => {
    for (const invalid of ['', '9LEADING', 'WITH-DASH', 'WITH SPACE', 'ns:key']) {
      expect(() => credentialRef(invalid)).toThrow(TypeError)
      expect(isCredentialRefName(invalid)).toBe(false)
    }
  })
})

describe('the credential domain through the memory backend', () => {
  it('mounts as ctx.credentials and resolves a seeded reference with its source', async () => {
    const ctx = await boot({ DEEPSEEK_API_KEY: 'sk-seeded' })
    expect(await ctx.credentials.resolve(REF)).toEqual({ value: 'sk-seeded', source: 'memory' })
    expect(await ctx.credentials.describe(REF)).toEqual({ configured: true, source: 'memory', writable: true })
  })

  it('treats an empty stored value as absent everywhere', async () => {
    const ctx = await boot({ DEEPSEEK_API_KEY: '' })
    expect(await ctx.credentials.resolve(REF)).toBeUndefined()
    expect(await ctx.credentials.describe(REF)).toEqual({ configured: false, writable: true })
  })

  it('stores through set, removes through unset, and emits the committed change', async () => {
    const ctx = await boot()
    const events: CredentialRef[] = []
    ctx.on('credentials/reference-updated', ref => void events.push(ref))

    await ctx.credentials.set(REF, 'sk-live')
    expect(await ctx.credentials.resolve(REF)).toEqual({ value: 'sk-live', source: 'memory' })
    await ctx.credentials.unset(REF)
    expect(await ctx.credentials.resolve(REF)).toBeUndefined()
    expect(events).toEqual([REF, REF])
  })

  it('rejects an empty set and keeps an absent unset silent', async () => {
    const ctx = await boot()
    const events: CredentialRef[] = []
    ctx.on('credentials/reference-updated', ref => void events.push(ref))

    await expect(ctx.credentials.set(REF, '')).rejects.toThrow(/empty value/)
    await ctx.credentials.unset(REF)
    expect(events).toEqual([])
  })

  it('names the backend its configuration chose', async () => {
    const ctx = await boot()
    expect(ctx.credentials.activeBackend).toBe('memory')
  })

  it('fails at load, naming both sides, when the backend cannot read', async () => {
    const hub = new VaultHub()
    const backend = new MemoryVaultBackend()
    hub.register({
      name: 'blind',
      backend: Object.assign(Object.create(Object.getPrototypeOf(backend)) as MemoryVaultBackend, backend, {
        id: 'blind',
        capabilities: { ...backend.capabilities, operations: [] },
      }),
    })
    const ctx = new Context()
    await ctx.plugin(CredentialService, hub)
    await expect(ctx.credentials.use('blind')).rejects.toThrow(/cannot read.*needs read/)
  })

  it('fails at load when the configuration names a backend nobody registered', async () => {
    const hub = new VaultHub()
    hub.register({ name: 'memory', backend: new MemoryVaultBackend() })
    const ctx = new Context()
    await ctx.plugin(CredentialService, hub)
    await expect(ctx.credentials.use('keepassxc')).rejects.toThrow(
      /no backend named "keepassxc" is registered.*registered: memory/,
    )
  })

  it('removes the service with its fiber', async () => {
    const hub = new VaultHub()
    hub.register({ name: 'memory', backend: new MemoryVaultBackend() })
    const ctx = new Context()
    const fiber = await ctx.plugin(CredentialService, hub)
    expect(ctx.get('credentials')).toBeDefined()
    await fiber.dispose()
    expect(ctx.get('credentials')).toBeUndefined()
  })
})

describe('the record half', () => {
  /** A stand-in for the harness keyring: the five record methods over a map. */
  function fakeKeyring(): {
    records: Map<string, CredentialRecord>
    service: Record<string, unknown>
  } {
    const records = new Map<string, CredentialRecord>()
    const service = {
      async readRecord(key: string) {
        return records.get(key)
      },
      async describeRecord(key: string) {
        const record = records.get(key)
        return record === undefined
          ? { configured: false, writable: true }
          : { configured: true, kind: record.kind, writable: true }
      },
      async listRecords() {
        return [...records.entries()].map(([key, record]) => ({ key, kind: record.kind }))
      },
      async modifyRecord(
        key: string,
        mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
      ) {
        const current = records.get(key)
        const next = await mutate(current)
        if (next === undefined) return current
        records.set(key, next)
        return next
      },
      async deleteRecord(key: string) {
        records.delete(key)
      },
    }
    return { records, service }
  }

  /** Boot a ctx that has a keyring service under that name. */
  async function bootWithKeyring(): Promise<{
    ctx: Context
    records: Map<string, CredentialRecord>
  }> {
    const ctx = await boot()
    const { records, service } = fakeKeyring()
    ctx.provide('keyring', service)
    return { ctx, records }
  }

  it('reads a record the keyring stored', async () => {
    const { ctx, records } = await bootWithKeyring()
    const key = credentialKey('client-connection', 'browser-session')
    records.set(key, { kind: 'grant', payload: { token: 't' } })
    expect(await ctx.credentials.readRecord(key)).toEqual({ kind: 'grant', payload: { token: 't' } })
  })

  it('writes through modifyRecord and emits credentials/record-updated', async () => {
    const { ctx, records } = await bootWithKeyring()
    const key = credentialKey('client-connection', 'browser-session')
    const seen: string[] = []
    ctx.on('credentials/record-updated', k => void seen.push(k))

    const written = await ctx.credentials.modifyRecord(key, async () => ({ kind: 'grant', payload: { n: 1 } }))
    expect(written).toEqual({ kind: 'grant', payload: { n: 1 } })
    expect(records.get(key)).toEqual({ kind: 'grant', payload: { n: 1 } })
    expect(seen).toEqual([key])
  })

  it('emits nothing when mutate declines', async () => {
    const { ctx } = await bootWithKeyring()
    const key = credentialKey('client-connection', 'browser-session')
    const seen: string[] = []
    ctx.on('credentials/record-updated', k => void seen.push(k))

    expect(await ctx.credentials.modifyRecord(key, async () => undefined)).toBeUndefined()
    expect(seen).toEqual([])
  })

  it('lists and describes records without exposing values', async () => {
    const { ctx } = await bootWithKeyring()
    const key = credentialKey('llm-pi-ai', 'anthropic')
    await ctx.credentials.modifyRecord(key, async () => ({ kind: 'api-key', key: 'sk-live' }))

    expect(await ctx.credentials.listRecords()).toEqual([{ key, kind: 'api-key' }])
    expect(await ctx.credentials.describeRecord(key)).toEqual({ configured: true, kind: 'api-key', writable: true })
  })

  it('names what is missing when no keyring is mounted', async () => {
    const ctx = await boot()
    const key = credentialKey('client-connection', 'browser-session')
    await expect(ctx.credentials.readRecord(key)).rejects.toThrow(/record operations need the keyring service/)
  })
})
