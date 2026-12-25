import type { ResolvedSecret, VaultBackend, VaultCapabilities, VaultDescription } from '@astra-lab-group/astra-dsh-vault'

/**
 * In-memory vault backend for interface and consumer tests: one
 * always-writable `memory` medium seeded from the constructor map.
 */
export class MemoryVaultBackend implements VaultBackend {
  readonly id = 'memory'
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

  async resolve(name: string): Promise<ResolvedSecret | undefined> {
    const value = this.store.get(name)
    return value === undefined || value === '' ? undefined : { value, source: 'memory' }
  }

  async describe(name: string): Promise<VaultDescription> {
    const value = this.store.get(name)
    const present = value !== undefined && value !== ''
    return present
      ? { configured: true, source: 'memory', writable: true }
      : { configured: false, writable: true }
  }

  async set(name: string, value: string): Promise<void> {
    this.store.set(name, value)
  }

  async unset(name: string): Promise<void> {
    this.store.delete(name)
  }

  async list(): Promise<readonly string[]> {
    return [...this.store.keys()]
  }

  async close(): Promise<void> {}
}
