# Changelog

All notable changes to `dsh-agents-init` are recorded here.

## 1.4.0 - 2026-12-28

### Added

- An observability loop around `/agentinit`: `/agentinit status [name|id]`, `/agentinit stop <name|id>` and `/agentinit note <name|id> <text>` are command-only (no model call, no subagent).
- A per-apply run registry fed by `subagent/start` and `subagent/end`; status merges it with `ctx.subagents.listDescendants()` so it survives a host reload.
- Automatic verification: after a child settles with `stopReason: 'completed'`, the host runs `scripts/agents_md.py stats` / `check` itself and records line count, token estimate, missing commands and budget status as the receipt.
- `agentOptions` (`provider`, `model`, `reasoningEffort`, `maxTokens`) for the child route, validated against `subagentModelSelection.allowedRoutes()` when that setting is enabled.
- `maxDepth` (default `1`), a unique `agents-init-N` child name, and `verify` (default `true`).
- Provider capability preflight for `agentPreset`, `agentOptions` and `depthLimit`, plus a `capacityOf()` check.
- A Schemastery `export const Config` schema (visible through `Config.listConfigs`) and a `subagent/provider-added|removed` provider name cache that restores the "Available: ..." error.
- `docs/DETAIL.md`, `docs/DETAIL.zh.md`, `docs/preview.svg`, `icon.svg` and a `./icon` export.
- `test/test_agents_md.py` with fixtures, `.github/workflows/ci.yml`, and this changelog.

### Changed

- `allowMethodEdit` now defaults to `false` (opt-in; a run no longer edits the shared methodology by default).
- `buildPrompt` puts the real working directory in the prompt instead of the literal `[the working directory]` placeholder, and says "Audit AGENTS.md" for audit requests.
- The `/agentinit` acknowledgement names the child and its short id and hints at `/agentinit status`.

## 1.3.0 - 2026-12-28

- Adapt to DSH 0.4.0-rc.1: flat `SubagentActivationSpec`, `getProvider()` instead of `list()`.
- `engines.dsh` is now `^0.4.0-rc.1`.

## 1.1.0 - 2026-12-13

- Adapt to DSH 0.3.0-rc.1 subagent API.

## 1.0.0 - 2026-10-24

- Initial release: `/agentinit` runs the AGENTS.md workflow inside a subagent.
