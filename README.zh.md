---
description: "智能体凭据域：配置里的引用解析为值，智能体通过 credential 工具按名索取。"
kind: "package-reference"
---

# @astra-lab-group/astra-dsh-credentials

[English](README.md) | 中文

## 概述

`dsh-credentials` 是**智能体**凭据域。它保存智能体访问系统时所需的凭据——网站账号、签名密钥、机器身份——并提供 `credential` 工具，这是智能体按名索取凭据的方式。

harness 自己的凭据不在这里。OAuth grant、上游 API 密钥、后端的主密码属于 `@astra-lab-group/astra-dsh-keyring`，没有任何代表模型运行的组件会读取它们。这条界线按**谁读**来划：一个能读到 harness grant 的模型就能把它当成自己的用。

它是 `@astra-lab-group/astra-dsh-vault` 之上的一个**域**，与 keyring 同构。配置在 hub 上注册后端；本域命名自己要用的那个，因此部署更换介质而消费方毫无察觉。

## 目录

- [使用本包](#use-this-package)
- [挂载方式](#mounting-it)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

凭据以**引用**寻址：一个 POSIX 标识符形状的名称，例如 `GITHUB_PAT`。配置携带引用；值留在存储里。

### 何时使用

只要智能体需要凭据去访问某个系统，而描述「有哪些系统」的配置必须与机密值绝缘，就使用它。

### 加入你的组合

在 hub 上注册一个 vault 后端，然后命名本域要用的那个：

```ts
const hub = new VaultHub()
hub.register({ name: 'local', backend: new LocalVaultBackend({ path }) })

const credentials = new CredentialService(ctx, hub)
await credentials.use('local')
```

本域需要 `read`；不能读的后端会在加载时失败并以双方具名。无法解锁的后端会被记录并留作未配置——配置了没有存储的 harness 仍然能启动。

### 索取凭据

智能体通过 `credential` 工具索取，只要挂载了工具注册表，本域就会自行注册它：

```text
credential({ name: "GITHUB_PAT" })
```

工具回答值，或回答 `No credential is configured for GITHUB_PAT.`。未知名称是一个答案，不是错误。这里没有搜索：一个提供秘密搜索的工具会引诱模型读取它本不该看到的值。

### 在代码中解析

```ts
import { credentialRef } from '@astra-lab-group/astra-dsh-credentials'

const ref = credentialRef('GITHUB_PAT')             // POSIX shell 标识符，已打品牌
const hit = await ctx.agentCredentials.resolve(ref)      // { value, source } | undefined
const info = await ctx.agentCredentials.describe(ref)    // { configured, source?, writable, masked? } — 绝不含值
await ctx.agentCredentials.set(ref, 'ghp-…')
await ctx.agentCredentials.unset(ref)                    // 不存在时为无操作
```

解析按调用进行：跨操作不缓存，因此轮换后的值在下一次操作就生效，无需重启。

### 可能出错的地方

- **空值等于不存在** — `resolve` 会跳过它，`describe` 报告未配置。存储空字符串会被拒绝；改用移除引用。
- **无法解锁的后端不是崩溃** — 本域记录日志并回答 `undefined`，harness 仍能启动。
- **值绝不出现在配置界面** — `describe` 只回答存在性、来源与可写性。

-----

<a id="mounting-it"></a>
## 挂载方式

先挂载 hub（`@astra-lab-group/astra-dsh-vault/plugin`），再挂本域自己的一行：

```yaml
- id: credentials
  name: '@astra-lab-group/astra-dsh-credentials/plugin'
  config:
    backend: keepassxc
```

这一行同时带来 `credential` 工具：只要挂载了工具注册表，本域就会注册它，因此给模型工具部署的也给了它索取凭据的方式。不会有第二次注册——一行、一个域、一个工具。

该后端必须已在 hub 上注册；命名一个没人注册的后端会在加载时失败并以双方具名。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 — 点击展开</summary>

### 设计理念

- **界线按谁读来划。** keyring 只服务 harness；本域服务智能体。一个能读到 harness 值的面向模型组件，正是这条界线要防止的。
- **域命名后端；hub 持有它。** 消费方始终不知道哪个介质持有该值。
- **解析按调用进行。** 这次读取就是热更新机制。
- **已存储的空值等于不存在。** 空白永远不能冒充已配置的秘密。
- **工具与域同处。** 一个没有让智能体索取方式的凭据缝，就是一个没人读的存储。

### credentials/reference-updated 事件

`credentials/reference-updated (ref)` 在提交变更之后触发——一次 `set` 或一次 `unset`。监听器失败会被包容并记录，不改变已提交操作的结果。消费方不需要该事件（它们按操作重新解析）；它是给配置界面刷新「已配置」徽标用的。

### 源文件地图

| 文件 | 角色 |
|---|---|
| [`src/index.ts`](src/index.ts) | `CredentialService` 域：引用品牌、`resolve`/`describe`/`set`/`unset`、包容式扇出 |
| [`src/tool.ts`](src/tool.ts) | 面向模型的 `credential` 工具，由本域注册 |
| [`src/types.ts`](src/types.ts) | 客户端安全类型面：`CredentialRef` 品牌、`CredentialInfo`、事件声明 |

### 生命周期

该服务是 Cordis `Service`：销毁挂载的 fiber 会移除 `ctx.agentCredentials` 及其注册的工具。

</details>

-----

<a id="model-experience"></a>
## 模型体验

`credential` 工具。模型按名索取凭据并得到它的值，或得到「未配置」。没有列举，也没有搜索。

#### KV Cache 影响

工具描述是固定字符串，参数 schema 是静态的，因此前缀稳定。调用返回的值进入 transcript，不进入请求前缀。

## 已知限制与延期工作

- **引用没有枚举** — 本缝回答它被告知的引用；配置界面从 settings schema 得知有哪些引用。
- **引用是环境变量形状** — 单一扁平的 POSIX 标识符命名空间，因为引用同时就是它解析所用的环境名。
- **不能按描述搜索** — 按它解锁什么来查找凭据属于知道目录的表面；本工具刻意不提供。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文 — 点击展开</summary>

该缝的形状为其他后端（KeePassXC、KMS）留了空间；除 vault hub 内置文件后端所提供的之外，这里不发布任何后端。远程 settings 提供方永远不需要携带秘密。

</details>
