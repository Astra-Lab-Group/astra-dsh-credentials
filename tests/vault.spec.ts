import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ChainedCredentialProvider } from '../src/index.ts'
import { CredentialProvider, credentialRef } from '../src/index.ts'
import type { CredentialInfo, ResolvedCredential, VaultBackend } from '../src/index.ts'

const REF = credentialRef('TEST_SECRET')

function fakeLocal(overrides: Partial<CredentialProvider> = {}): CredentialProvider {
  const provider = Object.create(CredentialProvider.prototype) as CredentialProvider
  Object.assign(provider, {
    resolve: vi.fn(async (): Promise<ResolvedCredential | undefined> => ({ value: 'local-value', source: 'env' })),
    describe: vi.fn(async (): Promise<CredentialInfo> => ({ configured: true, source: 'env', writable: true })),
    set: vi.fn(async () => {}),
    unset: vi.fn(async () => {}),
    listRecords: vi.fn(async () => []),
    modifyRecord: vi.fn(),
    deleteRecord: vi.fn(async () => {}),
    ...overrides,
  })
  return provider
}

function fakeVault(overrides: Partial<VaultBackend> = {}): VaultBackend {
  return {
    id: 'test-vault',
    capabilities: {
      attributes: true,
      usernamePassword: true,
      attachments: true,
      totp: true,
      passkey: false,
      bulkList: true,
      writable: false,
    },
    init: vi.fn(async () => {}),
    resolve: vi.fn(async (): Promise<ResolvedCredential | undefined> => ({ value: 'vault-value', source: 'keepassxc' })),
    describe: vi.fn(async (): Promise<CredentialInfo> => ({ configured: true, source: 'keepassxc', writable: false })),
    close: vi.fn(async () => {}),
    ...overrides,
  }
}

let ctx: Context
beforeEach(() => {
  ctx = new Context()
})

describe('ChainedCredentialProvider.resolve', () => {
  it('asks the vault first and returns its value', async () => {
    const local = fakeLocal()
    const vault = fakeVault()
    const chained = new ChainedCredentialProvider(ctx, local, vault)
    expect(await chained.resolve(REF)).toEqual({ value: 'vault-value', source: 'keepassxc' })
    expect(vault.resolve).toHaveBeenCalledWith(REF)
    expect(local.resolve).not.toHaveBeenCalled()
  })

  it('falls back to the local layers on a vault miss', async () => {
    const local = fakeLocal()
    const vault = fakeVault({ resolve: vi.fn(async () => undefined) })
    const chained = new ChainedCredentialProvider(ctx, local, vault)
    expect(await chained.resolve(REF)).toEqual({ value: 'local-value', source: 'env' })
    expect(local.resolve).toHaveBeenCalledWith(REF)
  })

  it('falls back to the local layers when the backend throws, and reports it', async () => {
    const onVaultError = vi.fn()
    const local = fakeLocal()
    const vault = fakeVault({ resolve: vi.fn(async () => { throw new Error('locked') }) })
    const chained = new ChainedCredentialProvider(ctx, local, vault, onVaultError)
    expect(await chained.resolve(REF)).toEqual({ value: 'local-value', source: 'env' })
    expect(onVaultError).toHaveBeenCalledWith('test-vault', REF, expect.any(Error))
  })

  it('answers from the local layers when no vault is mounted', async () => {
    const local = fakeLocal()
    const chained = new ChainedCredentialProvider(ctx, local)
    expect(await chained.resolve(REF)).toEqual({ value: 'local-value', source: 'env' })
  })
})

describe('ChainedCredentialProvider.describe', () => {
  it('prefers the vault and falls back on error', async () => {
    const local = fakeLocal()
    const chained = new ChainedCredentialProvider(ctx, local, fakeVault())
    expect((await chained.describe(REF)).source).toBe('keepassxc')

    ctx = new Context()
    const broken = fakeVault({ describe: vi.fn(async () => { throw new Error('locked') }) })
    const fallback = new ChainedCredentialProvider(ctx, local, broken)
    expect((await fallback.describe(REF)).source).toBe('env')
  })
})

describe('writes and records stay with the local layers', () => {
  it('delegates set, unset and the record key space', async () => {
    const local = fakeLocal()
    const vault = fakeVault()
    const chained = new ChainedCredentialProvider(ctx, local, vault)
    await chained.set(REF, 'v')
    await chained.unset(REF)
    await chained.listRecords()
    await chained.deleteRecord(REF as never)
    expect(local.set).toHaveBeenCalledWith(REF, 'v')
    expect(local.unset).toHaveBeenCalledWith(REF)
    expect(local.listRecords).toHaveBeenCalled()
    expect(local.deleteRecord).toHaveBeenCalled()
    expect(vault.resolve).not.toHaveBeenCalled()
  })
})

describe('capability matrix', () => {
  it('marks vault backends read-only', () => {
    expect(fakeVault().capabilities.writable).toBe(false)
  })
})
