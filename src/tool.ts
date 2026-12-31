/**
 * The `credential` tool: an agent asks for a credential by name.
 *
 * The agent asks; it does not search. A tool that offered search over secrets
 * would invite the model to read values it has no business seeing, so there is
 * no listing and no looking around: a name goes in, and either a value or
 * "none is configured" comes out.
 *
 * The tool is part of the credential domain rather than a package beside it: a
 * credential seam that offered no way for an agent to ask would be a store
 * nothing reads. It reads `ctx.agentCredentials` — the agent domain — and never the
 * harness keyring, whose values no component running on behalf of a model may
 * read.
 *
 * Values are resolved per call. A rotated value reaches the next call without a
 * restart and without an edit to configuration.
 *
 * @module @astra-lab-group/astra-dsh-credentials/tool
 */

import { credentialRef, isCredentialRefName, type CredentialService } from './index.ts'

/** The name the model supplies is not a credential reference. */
export class CredentialNameError extends Error {
  constructor(readonly requested: string) {
    super(`credential: "${requested}" is not a credential name`)
    this.name = 'CredentialNameError'
  }
}

const DESCRIPTION =
  'Ask for a credential by name and get its value. There is no search: you supply '
  + 'the exact name. An unknown or unconfigured name returns "none is configured", '
  + 'which is an answer, not an error — do not guess another name after it.'

/**
 * Build the tool definition bound to one credential domain.
 *
 * The definition is the harness contract's plain shape: `tools.register`
 * requires an `output` with a schema and a renderer, and the renderer returns
 * `ContentBlock[]`. Nothing is cached — every call resolves through the domain,
 * which resolves through the backend the composition named.
 *
 * @param credentials - the agent credential domain the tool reads.
 */
export function credentialTool(credentials: CredentialService): unknown {
  return {
    name: 'credential',
    description: DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'The exact credential name to ask for, such as `GITHUB_PAT`.',
        },
      },
      required: ['name'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          configured: { type: 'boolean' },
          name: { type: 'string' },
          value: { type: 'string' },
        },
        required: ['configured', 'name'],
      },
      render: (_args: { name: string }, value: { configured: boolean; name: string; value?: string }) => [{
        type: 'text',
        text: value.configured && value.value !== undefined
          ? value.value
          : `No credential is configured for ${value.name}.`,
      }],
    },
    async execute(args: { name: string }): Promise<{ configured: boolean; name: string; value?: string }> {
      const requested = args.name.trim()
      if (!isCredentialRefName(requested)) {
        throw new CredentialNameError(requested)
      }
      const hit = await credentials.resolve(credentialRef(requested))
      return hit === undefined
        ? { configured: false, name: requested }
        : { configured: true, name: requested, value: hit.value }
    },
  }
}
