import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { VaultHub, type VaultBackend, type VaultCapabilities } from '@astra-lab-group/astra-dsh-vault'
import { credentialRef } from '../src/index.ts'
import { apply, type Config } from '../src/plugin.ts'

/**
 * The suite pins what the plugin promises a composition: it reads the host's
 * hub rather than constructing one, names the backend the deployment
 * registered, and brings the `credential` tool with it.
 */

class Stub implements VaultBackend {
  readonly id = 'stub'
  readonly capabilities: VaultCapabilities = {
    operations: ['read', 'write', 'list'],
    attributes: true,
    usernamePassword: true,
    attachments: false,
    totp: false,
    passkey: false,
    bulkList: true,
  }
  private readonly store: Map<string, string>

  constructor(seed: Record<string, string> = {}) {
    this.store = new Map(Object.entries(seed))
  }

  async init(): Promise<void> {}
  async resolve(name: string) {
    const value = this.store.get(name)
    return value === undefined ? undefined : { value, source: 'stub' }
  }
  async describe(name: string) {
    return this.store.has(name)
      ? { configured: true, source: 'stub', writable: true }
      : { configured: false, writable: true }
  }
  async set(name: string, value: string): Promise<void> { this.store.set(name, value) }
  async unset(name: string): Promise<void> { this.store.delete(name) }
  async list(): Promise<readonly string[]> { return [...this.store.keys()] }
  async close(): Promise<void> {}
}

function host(registered: Record<string, VaultBackend>): Context {
  const ctx = new Context()
  const hub = new VaultHub()
  for (const [name, backend] of Object.entries(registered)) hub.register({ name, backend })
  ctx.provide('vault', hub)
  return ctx
}

function config(backend: string): Config {
  return { backend, options: {} }
}

describe('mounting the credential domain', () => {
  it('resolves through the backend the deployment registered', async () => {
    const ctx = host({ keepassxc: new Stub({ 'agent:GITHUB_PAT': 'ghp' }) })
    await apply(ctx, config('keepassxc'))
    const ref = credentialRef('GITHUB_PAT')
    await expect(ctx.agentCredentials.resolve(ref)).resolves.toEqual({ value: 'ghp', source: 'stub' })
    expect(ctx.agentCredentials.activeBackend).toBe('keepassxc')
  })

  it('names both sides when the configured backend was never registered', async () => {
    const ctx = host({ local: new Stub() })
    await expect(apply(ctx, config('keepassxc'))).rejects.toThrow(
      /no backend named "keepassxc" is registered.*registered: local/,
    )
  })

  it('fails at load when a backend cannot read', async () => {
    const blind = new Stub()
    const ctx = host({
      blind: Object.assign(Object.create(Object.getPrototypeOf(blind)) as Stub, blind, {
        id: 'blind',
        capabilities: { ...blind.capabilities, operations: [] },
      }),
    })
    await expect(apply(ctx, config('blind'))).rejects.toThrow(/cannot read.*needs read/)
  })

  it('brings the credential tool with it', async () => {
    const registered: Array<{ name: string; execute(args: { name: string }): Promise<unknown> }> = []
    const ctx = host({ store: new Stub({ 'agent:GITHUB_PAT': 'ghp' }) })
    ctx.provide('tools', {
      register: (definition: unknown) => { registered.push(definition as never); return () => {} },
    })
    await apply(ctx, config('store'))
    expect(registered).toHaveLength(1)
    expect(registered[0]!.name).toBe('credential')
    await expect(registered[0]!.execute({ name: 'GITHUB_PAT' }))
      .resolves.toEqual({ configured: true, name: 'GITHUB_PAT', value: 'ghp' })
  })
})
