# dsh-agents-init

中文 | [English](README.en.md)

**在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）里，为当前仓库编写、修补或审计 `AGENTS.md`。**

[![version](https://img.shields.io/badge/version-1.4.0-4d6bfe.svg)](package.json)
[![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--rc.1-4d6bfe.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![npm version](https://img.shields.io/npm/v/dsh-agents-init.svg)](https://www.npmjs.com/package/dsh-agents-init)

`dsh-agents-init` 是 DeepSeek Harness（DSH）的一个插件，提供 `/agentinit` 命令：为当前仓库编写、修补或审计 `AGENTS.md`。

插件通过子代理执行这项工作。子代理按 `references/methodology.md` 中的方法写作：它定义了哪些内容值得写、150 行的上限、如何核验命令和路径、如何在不删除人工内容的前提下合并已有的 `AGENTS.md`，以及完成后如何汇报。

v1.4.0 还给这次委派加上了**可观测闭环**：`status` 查看、`stop` 停止、`note` 追加指示；子代理结束后由宿主自动运行检查器，留下可复验的回执。这些管理操作都走命令直出 UI，不调用模型。

## 用法

```text
/agentinit                     # 直接开始
/agentinit audit this repo    # 带上要求，原样转给子代理
/agentinit status              # 查看本会话的 AGENTS.md 子代理和验收回执
/agentinit status agents-init-1  # 查看该子代理的详情与验收回执
/agentinit stop agents-init-1  # 请求中断（异步）
/agentinit note agents-init-1 focus on tests  # 给该子代理追加一条指示
```

`/agentinit` 会立即返回一行回执，例如：

> Started an AGENTS.md subagent (agents-init-1, child-00). Its report will arrive when it finishes; /agentinit status shows progress. This conversation stays out of the work until then.

子代理完成后，报告自动回传。等待期间，当前对话可以继续做其他事。子代理以 `completed` 结束时，宿主自己运行 `agents_md.py stats` 与 `check`，把行数、估算 token、缺失命令数和预算状态记进回执，用 `/agentinit status` 查看。

## 安装

bundle 补丁会插入一条 Host 记录（`id: skill-agents-init`，`name: dsh-agents-init`）。

### 环境要求

| 项目 | 要求 |
|---|---|
| DeepSeek Harness | `^0.4.0-rc.1`（`engines.dsh`）； v1.4.0 不支持 DSH 0.3.x 及更早版本。 |

### dsh-market 插件市场（推荐）

若安装了 dsh-market 插件，在 **插件市场** 页面搜索 **dsh-agents-init** 安装。

### DSH Desktop

1. 打开 **插件** 页面。
2. 选择 **添加插件**，安装 `dsh-agents-init`；安装本地源码时选择本插件目录。
3. 启用该 Bundle。如果 DSH 提示，请重新打开窗口或重启 DSH。

### 命令行（Web / 自定义 profile）

安装：

```bash
dsh plugin --profile <profile> add dsh-agents-init
```

更新：

```bash
dsh plugin --profile <profile> update dsh-agents-init
```

从本地源码安装时，把包名换成插件目录的绝对路径（会以 `link:` 依赖链接）：

```bash
dsh plugin --profile <profile> add "D:\path\to\dsh-agents-inits"
```

把 `<profile>` 换成目标 profile 名（通常是 `web`）。安装或更新后请完全重启 DSH。

**DSH Desktop 的 `desktop` profile 由 Electron 应用自己管理**：请在桌面端的插件页（或 dsh-market）里安装；`dsh` 命令会拒绝管理 `desktop` profile。

### 确认已加载

- **插件** 页面出现 `dsh-agents-init` Bundle 及其宿主条目 `skill-agents-init`（含详情页配图与图标）；
- 会话中输入 `/agentinit` 可用（命令已注册）。

### 依赖明细

无运行时 npm 依赖，无构建步骤；需要 DSH 自带的 peer 依赖 `@deepseek-ai/schemastery`（`~3.21.0`）来提供 `export const Config` schema（`Config.listConfigs` 可见）。`index.js` 只导入 Node 内置模块（`node:child_process`、`node:fs`、`node:path`、`node:url`），并在找不到裸包名时从 DSH 安装目录加载 Schemastery。`devDependencies` 里的同版本包只给本地单测用。

## 兼容性

本版本面向 DSH `^0.4.0-rc.1`，并已在 0.4.0-rc.1 上通过命令注册、配置 schema、子代理激活与状态子命令的契约测试。`package.json` 的 `engines.dsh` 会阻止本插件在不兼容的 DSH 版本上加载。

0.4 的 `SubagentActivationSpec` 直接接收 `prompt`、`parent`、`agentOptions`、`maxDepth` 等字段；`ctx.subagents.list()` 已移除，插件用 `getProvider()` 探测后端，并用 `subagent/provider-added` / `subagent/provider-removed` 事件维护可列出的 provider 名缓存。

## 配置

全部可选。配置由导出的 Schemastery `Config` 校验（`Config.listConfigs` 能看到字段），未知字段和类型错误会让插件激活失败，而不是静默忽略。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `provider` | `spawn` | 子代理后端名。`spawn` 是 `dsh-base` 挂载的进程内实现。 |
| `agentPreset` | `""` | 给子代理指定的 agent preset；留空则继承父级。启动前会检查 `getProvider().capabilities.agentPreset`（`fork` 为 false）。 |
| `allowMethodEdit` | `false` | 是否允许子代理修改方法文档。1.4.0 起默认关闭（opt-in）。 |
| `activationNote` | `""` | 追加到每次运行的额外指引。 |
| `agentOptions` | `{}` | 子代理的 LLM 路由覆盖：`provider`、`model`、`reasoningEffort`、`maxTokens`；留空继承父级。若 `subagentModelSelection.allowedRoutes()` 启用，会要求路由在允许列表内。 |
| `maxDepth` | `1` | 最大委派深度；默认 1，防止子代理继续派生子代理。provider 需支持 `capabilities.depthLimit`。 |
| `verify` | `true` | 子代理以 `completed` 结束后，自动运行 `agents_md.py stats/check` 并把结果记入回执。 |

```yaml
- id: skill-agents-init
  name: dsh-agents-init
  config:
    provider: spawn
    agentOptions:
      provider: deepseek
      model: deepseek-chat
    maxDepth: 1
```

如果配置了不存在的 `provider`，命令会立刻报错并指出找不到的后端名；报错里的 `Available: ...` 来自插件通过 `subagent/provider-added|removed` 事件观察到的 provider。`ctx.subagents` 不提供 `list()`，请按 profile 里的 subagent backend 行核对 `provider`；独立 `agentPreset` 仅 `spawn` 后端支持。

## 工作机制

1. `/agentinit` 的处理器先识别管理子命令：`status [name|id]`、`stop <name|id>`、`note <name|id> <text>`。它们只读 run 记录或调用 `ctx.subagents.interrupt()` / `sendMessage()`，不启动子代理，不调用模型。其余输入才是给子代理的要求。
2. 开始路径：检查 `references/methodology.md` 存在且非空 → 取当前会话工作目录 → 确认 provider 已挂载（失败时列出事件缓存的 `Available: ...`）→ 检查 `agentPreset` / `agentOptions` / `maxDepth` 的 provider capability 与模型路由、`capacityOf()` 的并发容量。
3. 调 `ctx.subagents.startActivation()` 派生子代理（`delivery: 'parent'`、`label: 'AGENTS.md'`、`name: agents-init-N`、`maxDepth`、可选 `agentOptions`），提示词只给出方法文档的绝对路径并带上真实 cwd。
4. 激活后把 `{childId, name, request, cwd, state}` 记入按 apply 隔离的 run registry；`subagent/start` / `subagent/end` 事件更新状态。`subagent/end` 且 `stopReason: 'completed'` 时，宿主运行 `scripts/agents_md.py stats --json` 与 `check --json`，把 `lines / tokens / missing / overBudget` 存入 `verification`。
5. `status` 以 `ctx.subagents.listDescendants()` 的耐久目录为底账（`label === 'AGENTS.md'`），合并内存 run 记录，所以宿主重载后仍能重建。子代理完成的报告仍自动回传父代理。

## 文件

| 文件 | 作用 |
|---|---|
| `index.js` | 宿主插件：`/agentinit` 命令、run registry、管理子命令、事件监听与自动验收。 |
| `references/methodology.md` | 子代理遵循的 AGENTS.md 编写方法。 |
| `scripts/agents_md.py` | 只读检查器，核验命令与路径（`sections`、`check`、`stats`，均支持 `--json`）。 |
| `cordis.patch.yml` | 插入宿主条目的组合包补丁。 |
| `locale/en.json`、`locale/zh.json` | 插件管理页的展示元数据（含 `meta.detail`）。 |
| `docs/DETAIL.md`、`docs/DETAIL.zh.md`、`docs/preview.svg` | 插件详情页配图。 |
| `icon.svg` | 插件图标（`./icon` 导出）。 |
| `CHANGELOG.md` | 版本记录。 |
| `test/smoke.mjs` | 离线契约检查，使用假的 context。 |
| `test/runtime.mjs` | 挂载到真实 Cordis 运行时，驱动真实的 commands 服务。 |
| `test/test_agents_md.py`、`test/fixtures/` | 检查器 Python 单测与 fixture。 |
| `.github/workflows/ci.yml` | GitHub Actions CI。 |

测试用纯 Node 运行，无任何依赖：

```bash
node test/smoke.mjs
node test/runtime.mjs
python -m unittest discover -s test -p "test_*.py" -v
```

`test/runtime.mjs` 需要一份 DSH 安装。它会自动搜索常见位置，也接受 `DSH_INSTALL_ROOT` 或 `DSH_INSTALL_DIR`；找不到时打印 SKIPPED 并以 0 退出。本地跑 `test/smoke.mjs` 若想验证 `Config` schema，可先 `npm install`（仅装 `@deepseek-ai/schemastery` dev 依赖）。

## 已知边界

**`AGENTS.md` 的产物会被自动加载。** `AGENTS.md` 一旦写入仓库，就会被 `dsh-agent-instructions` 作为候选，从项目根到会话工作目录全链路加载。

**`status` 依赖 `listDescendants()` 的目录投影。** 目录不可读的分支会显示 diagnostics；宿主重载后没有内存 `request` 的记录只能显示活动状态。

**修改本插件后需要重启宿主。** Node 的 ESM 没有模块缓存失效机制，插件重新启用时会复用进程内已加载的模块。改动 `index.js` 后请重启 DSH，而不是只切换插件的启用状态。`references/methodology.md` 不受影响——它每次运行都重新读取。
