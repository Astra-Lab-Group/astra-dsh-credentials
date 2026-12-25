import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { VaultHub } from '@astra-lab-group/astra-dsh-vault'
import { CredentialService, credentialRef } from '../src/index.ts'
import { CredentialNameError, credentialTool } from '../src/tool.ts'
import { MemoryVaultBackend } from './memory.ts'

/**
 * The suite pins what the tool promises a model: a name goes in and either a
 * value or a denial comes out, there is no search, and it reads the agent
 * domain rather than the harness keyring.
 */

/** Seed names are what a consumer uses; the medium holds them namespaced. */
function agentSeed(seed: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(seed).map(([k, v]) => [`agent:${k}`, v]))
}

interface RegisteredTool {
  name: string
  description: string
  output: { render(args: unknown, value: { configured: boolean; name: string; value?: string }): Array<{ type: string; text: string }> }
  execute(args: { name: string }): Promise<{ configured: boolean; name: string; value?: string }>
}

/** Boot a domain over the in-memory backend. */
async function boot(seed: Record<string, string> = {}): Promise<CredentialService> {
  const hub = new VaultHub()
  hub.register({ name: 'memory', backend: new MemoryVaultBackend(agentSeed(seed)) })
  const ctx = new Context()
  const service = new CredentialService(ctx, hub)
  await service.use('memory')
  return service
}

describe('the credential tool', () => {
  it('offers no search, because searching secrets invites reading them', async () => {
    const tool = credentialTool(await boot()) as RegisteredTool
    expect(tool.name).toBe('credential')
    expect(tool.description).toMatch(/no search/i)
  })

  it('returns the value the domain resolves', async () => {
    const tool = credentialTool(await boot({ GITHUB_PAT: 'ghp-value' })) as RegisteredTool
    await expect(tool.execute({ name: 'GITHUB_PAT' }))
      .resolves.toEqual({ configured: true, name: 'GITHUB_PAT', value: 'ghp-value' })
  })

  it('sees a rotation on the very next call', async () => {
    const credentials = await boot({ GITHUB_PAT: 'old' })
    const tool = credentialTool(credentials) as RegisteredTool
    await credentials.set(credentialRef('GITHUB_PAT'), 'new')
    await expect(tool.execute({ name: 'GITHUB_PAT' }))
      .resolves.toEqual({ configured: true, name: 'GITHUB_PAT', value: 'new' })
  })

  it('answers "none is configured" rather than failing', async () => {
    const tool = credentialTool(await boot()) as RegisteredTool
    await expect(tool.execute({ name: 'ABSENT_NAME' })).resolves.toEqual({
      configured: false,
      name: 'ABSENT_NAME',
    })
  })

  it('treats an empty stored value as unconfigured', async () => {
    const tool = credentialTool(await boot({ EMPTY_NAME: '' })) as RegisteredTool
    await expect(tool.execute({ name: 'EMPTY_NAME' })).resolves.toEqual({
      configured: false,
      name: 'EMPTY_NAME',
    })
  })

  it('renders the denial as text naming the reference', async () => {
    const tool = credentialTool(await boot()) as RegisteredTool
    expect(tool.output.render({ name: 'ABSENT_NAME' }, { configured: false, name: 'ABSENT_NAME' }))
      .toEqual([{ type: 'text', text: 'No credential is configured for ABSENT_NAME.' }])
  })

  it('renders a configured value as the value itself', async () => {
    const tool = credentialTool(await boot()) as RegisteredTool
    expect(tool.output.render({ name: 'GITHUB_PAT' }, { configured: true, name: 'GITHUB_PAT', value: 'ghp-value' }))
      .toEqual([{ type: 'text', text: 'ghp-value' }])
  })

  it('refuses a name that is not a credential reference', async () => {
    const tool = credentialTool(await boot({ DEEPSEEK_API_KEY: 'sk' })) as RegisteredTool
    await expect(tool.execute({ name: 'not a ref' })).rejects.toBeInstanceOf(CredentialNameError)
    await expect(tool.execute({ name: 'lower.dot' })).rejects.toBeInstanceOf(CredentialNameError)
  })

  it('trims surrounding whitespace before validating', async () => {
    const tool = credentialTool(await boot({ DEEPSEEK_API_KEY: 'sk' })) as RegisteredTool
    await expect(tool.execute({ name: '  DEEPSEEK_API_KEY  ' })).resolves.toEqual({
      configured: true,
      name: 'DEEPSEEK_API_KEY',
      value: 'sk',
    })
  })
})

describe('the domain registers the tool itself', () => {
  it('registers one credential tool when a tool registry is present', async () => {
    const registered: RegisteredTool[] = []
    const hub = new VaultHub()
    hub.register({ name: 'memory', backend: new MemoryVaultBackend(agentSeed({ GITHUB_PAT: 'ghp' })) })
    const ctx = new Context()
    ctx.provide('tools', {
      register: (definition: unknown) => { registered.push(definition as RegisteredTool) },
    })
    const service = new CredentialService(ctx, hub)
    await service.use('memory')
    expect(registered).toHaveLength(1)
    expect(registered[0]!.name).toBe('credential')
    await expect(registered[0]!.execute({ name: 'GITHUB_PAT' }))
      .resolves.toEqual({ configured: true, name: 'GITHUB_PAT', value: 'ghp' })
  })

  it('still loads when no tool registry is mounted', async () => {
    const credentials = await boot()
    await expect(credentials.resolve(credentialRef('ANY_NAME'))).resolves.toBeUndefined()
  })
})
