# dsh-agents-init

English | [中文](README.md)

**Write, repair, or audit `AGENTS.md` for the current repository inside [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).**

[![version](https://img.shields.io/badge/version-1.3.0-4d6bfe.svg)](package.json)
[![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--rc.1-4d6bfe.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![npm version](https://img.shields.io/npm/v/dsh-agents-init.svg)](https://www.npmjs.com/package/dsh-agents-init)

`dsh-agents-init` is a plugin for DeepSeek Harness (DSH) that provides the `/agentinit` command: write, repair, or audit `AGENTS.md` for the current repository.

The plugin performs the work through a subagent. The subagent follows the methodology in `references/methodology.md`, which defines what is worth writing, the 150-line cap, how to verify commands and paths, how to merge an existing `AGENTS.md` without deleting human-authored content, and how to report back when done.

## Usage

```text
/agentinit                     # start right away
/agentinit audit this repo    # pass a request, forwarded verbatim to the subagent
```

The command returns immediately with a one-line acknowledgement, for example:

> Started an AGENTS.md subagent (agent-1). Its report will arrive when it finishes; this conversation stays out of the work until then.

When the subagent finishes, its report is delivered back automatically. While it runs, the current conversation can continue with other work.

## Installation

The bundle patch inserts one Host entry (`id: skill-agents-init`, `name: dsh-agents-init`).

### Requirements

| Item | Requirement |
|---|---|
| DeepSeek Harness | `^0.4.0-rc.1` (`engines.dsh`); v1.3.0 does not support DSH 0.3.x or earlier. |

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

- The **Plugins** page shows the `dsh-agents-init` bundle and its Host entry `skill-agents-init`;
- `/agentinit` is available in a session (the command is registered).

### Dependency details

No runtime npm dependencies, no peer dependencies, and no build step: `index.js` only imports `node:fs`, `node:path`, and `node:url`.

## Compatibility

This release targets DSH `^0.4.0-rc.1` and has passed command-registration and subagent-activation contract tests on 0.4.0-rc.1. `engines.dsh` in `package.json` prevents the plugin from loading on incompatible DSH versions.

In 0.4, `SubagentActivationSpec` directly accepts `prompt`, `parent`, and optional execution settings; `ctx.subagents.list()` has been removed, so the plugin uses `getProvider()` to probe the backend.

## Configuration

All fields are optional. Unknown fields and type errors cause plugin activation to fail rather than being silently ignored.

| Field | Default | Meaning |
|---|---|---|
| `provider` | `spawn` | Name of the subagent backend. `spawn` is the in-process implementation mounted by `dsh-base`. |
| `agentPreset` | `""` | Agent preset for the subagent; leave empty to inherit from the parent. Only `provider: spawn` supports a separate preset. |
| `allowMethodEdit` | `true` | Whether the subagent may revise the methodology document (when a run proves a rule is wrong). |
| `activationNote` | `""` | Extra instructions appended to every run. |

```yaml
- id: skill-agents-init
  name: dsh-agents-init
  config:
    provider: spawn
```

If you configure a `provider` that does not exist, the command fails immediately and names the missing backend. `ctx.subagents` provides no `list()` for enumerating all registered backends; check the `provider` against the subagent backend lines in your profile. A standalone `agentPreset` is only supported by the `spawn` backend (`fork` has `capabilities.agentPreset` set to `false`).

## How it works

1. The `/agentinit` handler checks that `references/methodology.md` exists and is non-empty.
2. It takes the working directory of the current session and confirms that the configured subagent provider is mounted.
3. It calls `ctx.subagents.startActivation()` to spawn a subagent (`delivery: 'parent'`), giving the prompt only the path to the methodology document for the subagent to read itself.
4. When the subagent finishes, the report is delivered back to the parent agent as a `subagent-settled` notification.

## Files

| File | Purpose |
|---|---|
| `index.js` | Host plugin: the `/agentinit` command + direct subagent activation. |
| `references/methodology.md` | AGENTS.md writing methodology followed by the subagent. |
| `scripts/agents_md.py` | Read-only checker that verifies commands and paths (`sections`, `check`, `stats`). |
| `cordis.patch.yml` | Bundle patch that inserts the Host entry. |
| `locale/en.json`, `locale/zh.json` | Display metadata for the plugin management page. |
| `test/smoke.mjs` | Offline contract checks using a fake context. |
| `test/runtime.mjs` | Mounts into a real Cordis runtime and drives the real `commands` service. |

Tests run with plain Node and no dependencies:

```bash
node test/smoke.mjs
node test/runtime.mjs
```

`test/runtime.mjs` needs a DSH installation. It searches common locations automatically and also accepts `DSH_INSTALL_ROOT` or `DSH_INSTALL_DIR`; if none is found, it prints SKIPPED and exits with 0.

## Known limitations

**The `AGENTS.md` artifact is loaded automatically.** Once `AGENTS.md` is written into a repository, `dsh-agent-instructions` picks it up as a candidate and loads it along the whole chain from the project root to the session working directory.

**Restart the host after modifying this plugin.** Node's ESM has no module cache invalidation mechanism, so re-enabling the plugin reuses modules already loaded in the process. After changing `index.js`, restart DSH rather than just toggling the plugin's enabled state. `references/methodology.md` is unaffected — it is re-read on every run.
