# dsh-agents-init

English | [中文](README.md)

**Write, repair, or audit `AGENTS.md` for the current repository inside [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).**

[![version](https://img.shields.io/badge/version-1.4.0-4d6bfe.svg)](package.json)
[![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--rc.1-4d6bfe.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![npm version](https://img.shields.io/npm/v/dsh-agents-init.svg)](https://www.npmjs.com/package/dsh-agents-init)

`dsh-agents-init` is a plugin for DeepSeek Harness (DSH) that provides the `/agentinit` command: write, repair, or audit `AGENTS.md` for the current repository.

The plugin performs the work through a subagent. The subagent follows the methodology in `references/methodology.md`, which defines what is worth writing, the 150-line cap, how to verify commands and paths, how to merge an existing `AGENTS.md` without deleting human-authored content, and how to report back when done.

v1.4.0 adds a **zero-model observability loop**: `status` views a run, `stop` asks it to stop, and `note` adds guidance; after a child finishes, the host runs the deterministic checker itself and keeps the receipt. These management subcommands return a command result directly and never call a model.

## Usage

```text
/agentinit                     # start right away
/agentinit audit this repo    # pass a request, forwarded verbatim to the subagent
/agentinit status              # list this session's AGENTS.md subagents and receipts
/agentinit status agents-init-1  # show that subagent's details and receipt
/agentinit stop agents-init-1  # request an interrupt (asynchronous)
/agentinit note agents-init-1 focus on tests  # send that subagent more guidance
```

`/agentinit` returns immediately with a one-line acknowledgement, for example:

> Started an AGENTS.md subagent (agents-init-1, child-00). Its report will arrive when it finishes; /agentinit status shows progress. This conversation stays out of the work until then.

When the subagent finishes, its report is delivered back automatically. While it runs, the current conversation can continue with other work. When a child settles with `stopReason: 'completed'`, the host runs `agents_md.py stats` and `check` itself and puts the line count, token estimate, missing-command count and budget status in the receipt shown by `/agentinit status`.

## Installation

The bundle patch inserts one Host entry (`id: skill-agents-init`, `name: dsh-agents-init`).

### Requirements

| Item | Requirement |
|---|---|
| DeepSeek Harness | `^0.4.0-rc.1` (`engines.dsh`); v1.4.0 does not support DSH 0.3.x or earlier. |

### dsh-market Plugin Market (recommended)

If the dsh-market plugin is installed, search for **dsh-agents-init** on the **Plugin Market** page and install it.

### DSH Desktop

1. Open the **Plugins** page.
2. Choose **Add plugin** to install `dsh-agents-init`; when installing from local source, select this plugin's directory.
3. Enable the bundle. If DSH prompts you, reopen the window or restart DSH.

### Command line (Web / custom profile)

Install:

```bash
dsh plugin --profile <profile> add dsh-agents-init
```

Update:

```bash
dsh plugin --profile <profile> update dsh-agents-init
```

When installing from local source, replace the package name with the absolute path to the plugin directory (it will be linked as a `link:` dependency):

```bash
dsh plugin --profile <profile> add "D:\path\to\dsh-agents-inits"
```

Replace `<profile>` with the target profile name (usually `web`). Restart DSH completely after installing or updating.

**The `desktop` profile of DSH Desktop is managed by the Electron app itself**: install from the Plugins page in the desktop app (or via dsh-market); the `dsh` command refuses to manage the `desktop` profile.

### Verify it is loaded

- The **Plugins** page shows the `dsh-agents-init` bundle and its Host entry `skill-agents-init` (including the detail preview and icon);
- `/agentinit` is available in a session (the command is registered).

### Dependency details

No runtime npm dependencies and no build step; the DSH-provided peer dependency `@deepseek-ai/schemastery` (`~3.21.0`) supplies the `export const Config` schema (visible through `Config.listConfigs`). `index.js` imports only Node builtins (`node:child_process`, `node:fs`, `node:path`, `node:url`) and falls back to loading Schemastery from the DSH installation when the bare specifier does not resolve. The same package in `devDependencies` is only for local unit tests.

## Compatibility

This release targets DSH `^0.4.0-rc.1` and has passed command-registration, config-schema, subagent-activation and status-subcommand contract tests on 0.4.0-rc.1. `engines.dsh` in `package.json` prevents the plugin from loading on incompatible DSH versions.

In 0.4, `SubagentActivationSpec` directly accepts `prompt`, `parent`, `agentOptions`, `maxDepth`, and other fields; `ctx.subagents.list()` is gone, so the plugin uses `getProvider()` and a `subagent/provider-added` / `subagent/provider-removed` event cache to list the providers it has seen.

## Configuration

All fields are optional. The exported Schemastery `Config` validates the row (`Config.listConfigs` sees its fields); unknown fields and type errors fail plugin activation rather than being silently ignored.

| Field | Default | Meaning |
|---|---|---|
| `provider` | `spawn` | Name of the subagent backend. `spawn` is the in-process implementation mounted by `dsh-base`. |
| `agentPreset` | `""` | Agent preset for the subagent; leave empty to inherit from the parent. Preflight checks `getProvider().capabilities.agentPreset` (`fork` is false). |
| `allowMethodEdit` | `false` | Whether the subagent may revise the methodology document. Default off since 1.4.0 (opt-in). |
| `activationNote` | `""` | Extra instructions appended to every run. |
| `agentOptions` | `{}` | LLM route overrides for the child: `provider`, `model`, `reasoningEffort`, `maxTokens`; empty inherits the parent. When `subagentModelSelection.allowedRoutes()` is enabled the route must be allowed. |
| `maxDepth` | `1` | Maximum delegation depth; 1 keeps a child from delegating further. Requires `capabilities.depthLimit`. |
| `verify` | `true` | After a child settles with `completed`, run `agents_md.py stats/check` and record the receipt. |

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

If you configure a `provider` that does not exist, the command fails immediately and names the missing backend; its `Available: ...` list comes from the `subagent/provider-added|removed` event cache. `ctx.subagents` provides no `list()` for enumerating all registered backends; check the `provider` against the subagent backend lines in your profile. A standalone `agentPreset` is only supported by the `spawn` backend (`fork` has `capabilities.agentPreset` set to `false`).

## How it works

1. The `/agentinit` handler first recognizes management subcommands: `status [name|id]`, `stop <name|id>` and `note <name|id> <text>`. They only read the run registry or call `ctx.subagents.interrupt()` / `sendMessage()`; they start no subagent and call no model. Everything else is a request for the subagent.
2. Start path: check that `references/methodology.md` exists and is non-empty → get the session working directory → confirm the provider is mounted (its error lists the `Available: ...` event cache) → preflight the `agentPreset` / `agentOptions` / `maxDepth` capabilities, the model route and `capacityOf()`.
3. Call `ctx.subagents.startActivation()` (`delivery: 'parent'`, `label: 'AGENTS.md'`, `name: agents-init-N`, `maxDepth`, optional `agentOptions`); the prompt only gives the absolute path to the methodology document and includes the real cwd.
4. After activation the `{childId, name, request, cwd, state}` record is kept in an apply-scoped run registry; `subagent/start` / `subagent/end` events update it. On `subagent/end` with `stopReason: 'completed'`, the host runs `scripts/agents_md.py stats --json` and `check --json` and stores `lines / tokens / missing / overBudget` in `verification`.
5. `status` uses `ctx.subagents.listDescendants()` (durable catalog, `label === 'AGENTS.md'`) as its baseline, merged with the in-memory records, so it survives a host reload. The child's final report is still delivered back to the parent automatically.

## Files

| File | Purpose |
|---|---|
| `index.js` | Host plugin: `/agentinit` command, run registry, management subcommands, lifecycle listeners and automatic verification. |
| `references/methodology.md` | AGENTS.md writing methodology followed by the subagent. |
| `scripts/agents_md.py` | Read-only checker that verifies commands and paths (`sections`, `check`, `stats`, all with `--json`). |
| `cordis.patch.yml` | Bundle patch that inserts the Host entry. |
| `locale/en.json`, `locale/zh.json` | Display metadata for the plugin management page (including `meta.detail`). |
| `docs/DETAIL.md`, `docs/DETAIL.zh.md`, `docs/preview.svg` | Plugin detail preview image. |
| `icon.svg` | Plugin icon (`./icon` export). |
| `CHANGELOG.md` | Release notes. |
| `test/smoke.mjs` | Offline contract checks using a fake context. |
| `test/runtime.mjs` | Mounts into a real Cordis runtime and drives the real `commands` service. |
| `test/test_agents_md.py`, `test/fixtures/` | Checker Python unit tests and fixtures. |
| `.github/workflows/ci.yml` | GitHub Actions CI. |

Tests run with plain Node and no dependencies:

```bash
node test/smoke.mjs
node test/runtime.mjs
python -m unittest discover -s test -p "test_*.py" -v
```

`test/runtime.mjs` needs a DSH installation. It searches common locations automatically and also accepts `DSH_INSTALL_ROOT` or `DSH_INSTALL_DIR`; if none is found, it prints SKIPPED and exits with 0. Locally, `npm install` first if you want `node test/smoke.mjs` to exercise the `Config` schema (only the `@deepseek-ai/schemastery` dev dependency is installed).

## Known limitations

**The `AGENTS.md` artifact is loaded automatically.** Once `AGENTS.md` is written into a repository, `dsh-agent-instructions` picks it up as a candidate and loads it along the whole chain from the project root to the session working directory.

**`status` relies on the `listDescendants()` catalog projection.** Unreadable branches show diagnostics; after a host reload, records without in-memory data show activity state only.

**Restart the host after modifying this plugin.** Node's ESM has no module cache invalidation mechanism, so re-enabling the plugin reuses modules already loaded in the process. After changing `index.js`, restart DSH rather than just toggling the plugin's enabled state. `references/methodology.md` is unaffected — it is re-read on every run.
