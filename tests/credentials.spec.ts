import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { VaultHub } from '@astra-lab-group/astra-dsh-vault'
import { CredentialService, credentialRef, isCredentialRefName } from '../src/index.ts'
import type { CredentialRef } from '../src/index.ts'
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
