/**
 * The vault-backend extension point, re-exported from its own package, and the
 * chain that puts a vault in front of the ambient local layers.
 *
 * The interface moved to `@astra-lab-group/astra-dsh-credential-vault` because
 * two consumers are peers rather than a chain: the harness keyring stores the
 * harness's own secrets, this seam serves the agent's access to a credential
 * database. Housing the shape here would make the other depend on it. The
 * re-export keeps every existing importer compiling.
 *
 * @module astra-dsh-credentials/vault
 */

export type {
  ResolvedSecret,
  VaultBackend,
  VaultCapabilities,
  VaultDescription,
  VaultOptions,
} from '@astra-lab-group/astra-dsh-credential-vault'
