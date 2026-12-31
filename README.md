---
description: "The agent credential domain: a reference in configuration resolves to a value, and an agent asks for one by name through the credential tool."
kind: "package-reference"
---

# @astra-lab-group/astra-dsh-credentials

English | [中文](README.zh.md)

## Summary

`dsh-credentials` is the **agent** credential domain. It holds the credentials an agent looks up to reach a system — a website account, a signing key, a machine identity — and it offers the `credential` tool, which is how an agent asks for one by name.

The harness's own credentials are not here. An OAuth grant, an upstream API key, a backend's master password belong to `@astra-lab-group/astra-dsh-keyring`, and no component running on behalf of a model reads them. The split follows *who reads*: a model that could read a harness grant could use it as its own.

It is one **domain** over `@astra-lab-group/astra-dsh-vault`, like the keyring. A configuration registers backends on the hub; this domain names the one it uses, so a deployment changes medium without a consumer learning about it.

## Table of Contents

- [Use this package](#use-this-package)
- [Mounting it](#mounting-it)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

A credential is addressed by a **reference**: a POSIX-identifier-shaped name such as `GITHUB_PAT`. Configuration carries the reference; the value stays in the store.

### When to use it

Use it whenever an agent needs a credential to reach a system, and the configuration that says which systems exist must stay free of secret values.

### Adding it to your composition

Register a vault backend on the hub, then name the one this domain uses:

```ts
const hub = new VaultHub()
hub.register({ name: 'local', backend: new LocalVaultBackend({ path }) })

const credentials = new CredentialService(ctx, hub)
await credentials.use('local')
```

The domain needs `read`; a backend that cannot read fails at load with both sides named. A backend that cannot be unlocked is logged and left unset — a harness whose owner configured no store still starts.

### Asking for a credential

An agent asks through the `credential` tool, which the domain registers itself whenever a tool registry is mounted:

```text
credential({ name: "GITHUB_PAT" })
```

The tool answers with the value, or with `No credential is configured for GITHUB_PAT.` An unknown name is an answer, not an error. There is no search: a tool that offered search over secrets would invite a model to read values it has no business seeing.

### Resolving in code

```ts
import { credentialRef } from '@astra-lab-group/astra-dsh-credentials'

const ref = credentialRef('GITHUB_PAT')             // POSIX shell identifier, branded
const hit = await ctx.agentCredentials.resolve(ref)      // { value, source } | undefined
const info = await ctx.agentCredentials.describe(ref)    // { configured, source?, writable, masked? } — never the value
await ctx.agentCredentials.set(ref, 'ghp-…')
await ctx.agentCredentials.unset(ref)                    // no-op when absent
```

Resolution is per call: nothing is cached across operations, so a rotated value reaches the next operation without a restart.

### What can go wrong

- **An empty value is absent** — `resolve` skips it and `describe` reports it unconfigured. Storing an empty string is refused; remove the reference instead.
- **A backend that cannot be unlocked is not a crash** — the domain logs it and answers `undefined`, so the harness still starts.
- **Values never appear in configuration UIs** — `describe` answers presence, source and writability only.

-----

<a id="mounting-it"></a>
## Mounting it

Mount the hub first (`@astra-lab-group/astra-dsh-vault/plugin`), then this domain's own row:

```yaml
- id: credentials
  name: '@astra-lab-group/astra-dsh-credentials/plugin'
  config:
    backend: keepassxc
```

The row brings the `credential` tool with it: the domain registers it whenever a tool registry is mounted, so a deployment that gives a model tools also gives it a way to ask for a credential. Nothing registers the tool twice — one row, one domain, one tool.

The backend must already be registered on the hub; naming one nobody registered fails at load with both sides named.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design philosophy

- **The split follows who reads.** The keyring serves the harness alone; this domain serves an agent. A model-facing component that could read a harness value is what the split exists to prevent.
- **The domain names a backend; the hub holds it.** A consumer never learns which medium holds the value.
- **Resolution is per call.** That read is the hot-update mechanism.
- **An empty stored value is absent.** A blank can never masquerade as a configured secret.
- **The tool lives with the domain.** A credential seam that offered no way for an agent to ask would be a store nothing reads.

### The credentials/reference-updated event

`credentials/reference-updated (ref)` fires after a committed change — a `set` or an `unset`. Listener failures are contained and logged without changing the committed operation's outcome. Consumers do not need the event (they re-resolve per operation); it exists for configuration UIs refreshing a "configured" badge.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The `CredentialService` domain: reference brand, `resolve`/`describe`/`set`/`unset`, contained fan-out |
| [`src/tool.ts`](src/tool.ts) | The model-facing `credential` tool, registered by the domain |
| [`src/types.ts`](src/types.ts) | Client-safe type surface: the `CredentialRef` brand, `CredentialInfo`, the event declaration |

### Lifecycle

The service is a Cordis `Service`: disposing the mounting fiber removes `ctx.agentCredentials` and the tool it registered.

</details>

-----

<a id="model-experience"></a>
## Model Experience

The `credential` tool. The model asks for a credential by name and receives its value, or "none is configured". There is no listing and no search.

#### KV Cache effect

The tool description is a fixed string and the parameter schema is static, so the prefix is stable. Values returned by a call enter the transcript, not the request prefix.

## Known Limitations and Deferred Work

- **References have no enumeration** — the seam answers questions about references it is given; configuration surfaces learn them from settings schemas.
- **References are environment-variable-shaped** — one flat POSIX-identifier namespace, because a reference doubles as the environment name it resolves through.
- **No search by description** — finding a credential by what it unlocks belongs to a surface that knows the catalog; the tool deliberately offers none.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The seam shape leaves room for other backends (KeePassXC, a KMS); none ships here beyond what the vault hub's built-in file backend provides. A remote settings provider never needs to carry secrets.

</details>
