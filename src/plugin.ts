/**
 * The credential plugin: the agent domain mounted on a host that has a vault
 * hub, naming the backend its configuration chose.
 *
 * The hub is mounted by `astra-dsh-vault/plugin`. This plugin reads it from the
 * context and does not construct one. It also brings the `credential` tool —
 * the domain registers it when a tool registry is present.
 *
 * @module @astra-lab-group/astra-dsh-credentials/plugin
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { VaultHub, VaultOptions } from '@astra-lab-group/astra-dsh-vault'
import { CredentialService } from './index.ts'

/** Stable Loader identity. */
export const name = 'agentCredentials'

/** The hub this domain reads; mounted by `astra-dsh-vault/plugin`. */
export const inject = ['vault'] as const

/** Plugin configuration. */
export interface Config {
  /** The backend name the deployment registered on the hub. */
  backend: string
  /** Options handed to that backend's `init`. */
  options?: VaultOptions
}

/** Schemastery configuration for the credential plugin. */
export const Config: z<Config> = z.object({
  backend: z.string().required(),
  options: z.dict(z.any()).default({}),
})

/**
 * Mount the domain over the host's hub, then name the backend it uses.
 *
 * @param ctx - registrant context carrying the hub.
 * @param config - the backend name and its options.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const hub = (ctx as unknown as { vault: VaultHub }).vault
  const service = new CredentialService(ctx, hub)
  await service.use(config.backend, config.options)
}

