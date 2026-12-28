# dsh-agents-init

中文 | [English](README.en.md)

**在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）里，为当前仓库编写、修补或审计 `AGENTS.md`。**

[![version](https://img.shields.io/badge/version-1.3.0-4d6bfe.svg)](package.json)
[![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--rc.1-4d6bfe.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![npm version](https://img.shields.io/npm/v/dsh-agents-init.svg)](https://www.npmjs.com/package/dsh-agents-init)

`dsh-agents-init` 是 DeepSeek Harness（DSH）的一个插件，提供 `/agentinit` 命令：为当前仓库编写、修补或审计 `AGENTS.md`。

插件通过子代理执行这项工作。子代理按 `references/methodology.md` 中的方法写作：它定义了哪些内容值得写、150 行的上限、如何核验命令和路径、如何在不删除人工内容的前提下合并已有的 `AGENTS.md`，以及完成后如何汇报。

## 用法

```text
/agentinit                     # 直接开始
/agentinit audit this repo    # 带上要求，原样转给子代理
```

命令会立即返回一行回执，例如：

> Started an AGENTS.md subagent (agent-1). Its report will arrive when it finishes; this conversation stays out of the work until then.

子代理完成后，报告自动回传。等待期间，当前对话可以继续做其他事。

## 安装

bundle 补丁会插入一条 Host 记录（`id: skill-agents-init`，`name: dsh-agents-init`）。

### 环境要求

| 项目 | 要求 |
|---|---|
| DeepSeek Harness | `^0.4.0-rc.1`（`engines.dsh`）； v1.3.0 不支持 DSH 0.3.x 及更早版本。 |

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

- **插件** 页面出现 `dsh-agents-init` Bundle 及其宿主条目 `skill-agents-init`；
- 会话中输入 `/agentinit` 可用（命令已注册）。

### 依赖明细

无运行时 npm 依赖，无 peer 依赖，也不需要构建：`index.js` 只导入 `node:fs`、`node:path` 与 `node:url`。

## 兼容性

本版本面向 DSH `^0.4.0-rc.1`，并已在 0.4.0-rc.1 上通过命令注册与子代理激活契约测试。`package.json` 的 `engines.dsh` 会阻止本插件在不兼容的 DSH 版本上加载。

0.4 的 `SubagentActivationSpec` 直接接收 `prompt`、`parent` 与可选执行设置；`ctx.subagents.list()` 已移除，插件改用 `getProvider()` 探测后端。

## 配置

全部可选。未知字段和类型错误会让插件激活失败，而不是静默忽略。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `provider` | `spawn` | 子代理后端名。`spawn` 是 `dsh-base` 挂载的进程内实现。 |
| `agentPreset` | `""` | 给子代理指定的 agent preset；留空则继承父级。仅 `provider: spawn` 支持独立预设。 |
| `allowMethodEdit` | `true` | 是否允许子代理修正方法文档（当某次运行证明某条规则是错的）。 |
| `activationNote` | `""` | 追加到每次运行的额外指引。 |

```yaml
- id: skill-agents-init
  name: dsh-agents-init
  config:
    provider: spawn
```

如果配置了不存在的 `provider`，命令会立刻报错并指出找不到的后端名。`ctx.subagents` 不提供列举所有已注册后端的 `list()`，请按 profile 里的 subagent backend 行核对 `provider`；独立 `agentPreset` 仅 `spawn` 后端支持（`fork` 的 `capabilities.agentPreset` 为 `false`）。

## 工作机制

1. `/agentinit` 的处理器检查 `references/methodology.md` 存在且非空。
2. 取当前会话的工作目录，确认配置的 subagent provider 已挂载。
3. 调用 `ctx.subagents.startActivation()` 派生子代理（`delivery: 'parent'`），提示词只给出方法文档的路径，由子代理自己读取。
4. 子代理完成后，报告作为 `subagent-settled` 通知回传给父代理。

## 文件

| 文件 | 作用 |
|---|---|
| `index.js` | 宿主插件：`/agentinit` 命令 + 直接派生子代理。 |
| `references/methodology.md` | 子代理遵循的 AGENTS.md 编写方法。 |
| `scripts/agents_md.py` | 只读检查器，核验命令与路径（`sections`、`check`、`stats`）。 |
| `cordis.patch.yml` | 插入宿主条目的组合包补丁。 |
| `locale/en.json`、`locale/zh.json` | 插件管理页的展示元数据。 |
| `test/smoke.mjs` | 离线契约检查，使用假的 context。 |
| `test/runtime.mjs` | 挂载到真实 Cordis 运行时，驱动真实的 commands 服务。 |

测试用纯 Node 运行，无任何依赖：

```bash
node test/smoke.mjs
node test/runtime.mjs
```

`test/runtime.mjs` 需要一份 DSH 安装。它会自动搜索常见位置，也接受 `DSH_INSTALL_ROOT` 或 `DSH_INSTALL_DIR`；找不到时打印 SKIPPED 并以 0 退出。

## 已知边界

**`AGENTS.md` 的产物会被自动加载。** `AGENTS.md` 一旦写入仓库，就会被 `dsh-agent-instructions` 作为候选，从项目根到会话工作目录全链路加载。

**修改本插件后需要重启宿主。** Node 的 ESM 没有模块缓存失效机制，插件重新启用时会复用进程内已加载的模块。改动 `index.js` 后请重启 DSH，而不是只切换插件的启用状态。`references/methodology.md` 不受影响——它每次运行都重新读取。
