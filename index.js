/**
 * `dsh-agents-init` — the AGENTS.md authoring workflow, packaged as a DeepSeek
 * Harness plugin with a `/agentinit` command.
 *
 * The command **spawns a subagent directly** through `ctx.subagents`, so no
 * instruction body ever enters the main conversation. The main window pays for
 * the command's one-line result and the child's final report — nothing else.
 * The child reads `references/methodology.md` itself, in its own context.
 *
 * This is deliberately not a skill: a skill would have to be loaded into the
 * calling model's context first, which is exactly the cost this plugin exists
 * to avoid.
 *
 * v1.4.0 adds an observability loop around that one-shot activation:
 *   - a per-apply run registry, fed by `subagent/start` and `subagent/end`;
 *   - `/agentinit status`, `/agentinit stop <name|id>` and
 *     `/agentinit note <name|id> <text>` management subcommands (never a
 *     model call);
 *   - a deterministic `agents_md.py stats` / `check` receipt after a child
 *     settles with `stopReason: 'completed'`.
 *
 * The method file is re-read on every run, so editing it takes effect on the
 * next invocation without restarting the host.
 *
 * Targets DSH `^0.4.0-rc.1`: `startActivation()` takes `prompt`, `parent`, and
 * the optional execution settings directly on the activation spec (the old
 * nested `request` object is gone), and `ctx.subagents` exposes
 * `getProvider()` but no `list()`.
 *
 * @module dsh-agents-init
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Cordis plugin identity used in diagnostics. */
export const name = 'agents-init'

/** Services this plugin cannot work without. */
export const inject = ['subagents']

/** Slash command that runs the workflow. */
const COMMAND_NAME = 'agentinit'

/** Catalog label every AGENTS.md child carries; also the status filter. */
const SUBAGENT_LABEL = 'AGENTS.md'

/** Prefix for the model-facing child name, unique among the parent's children. */
const AGENT_NAME_PREFIX = 'agents-init'

/** The method the child follows. */
const METHOD_FILE = fileURLToPath(new URL('./references/methodology.md', import.meta.url))
const METHOD_DIR = dirname(dirname(METHOD_FILE)).split(sep).join('/')
const CHECKER = join(dirname(METHOD_FILE), '..', 'scripts', 'agents_md.py').split(sep).join('/')

/** The nested LLM-route options accepted under `agentOptions`. */
const AGENT_OPTION_FIELDS = ['provider', 'model', 'reasoningEffort', 'maxTokens']

/** Defaults for `agentOptions` (empty strings/0 mean "inherit from the parent"). */
const DEFAULT_AGENT_OPTIONS = Object.freeze({
  provider: '',
  model: '',
  reasoningEffort: '',
  maxTokens: 0,
})

/** User-facing config with its types, which double as the validator. */
const DEFAULTS = {
  /** Subagent provider name; `spawn` is the in-process backend `dsh-base` mounts. */
  provider: 'spawn',
  /** Optional agent preset for the child; empty inherits the parent's. */
  agentPreset: '',
  /** Let the child edit the method file for this run. Opt-in since 1.4.0. */
  allowMethodEdit: false,
  /** Extra guidance appended to every run; empty means none. */
  activationNote: '',
  /** Optional LLM route overrides for the child (`AgentOptions`). */
  agentOptions: DEFAULT_AGENT_OPTIONS,
  /** Maximum delegation depth; 1 keeps a child from delegating further. */
  maxDepth: 1,
  /** Run the deterministic checker after a completed child settles. */
  verify: true,
}

/** True for a non-empty string. */
function hasText(value) {
  return typeof value === 'string' && value.length > 0
}

/** A fresh copy of the full config default, including a private agentOptions object. */
function freshConfig() {
  return { ...DEFAULTS, agentOptions: { ...DEFAULT_AGENT_OPTIONS } }
}

/**
 * Validate and normalise the nested `agentOptions` object.
 * @param raw - the loader-supplied object, possibly absent.
 * @returns a complete agentOptions object.
 */
function resolveAgentOptions(raw) {
  if (raw === undefined || raw === null) return { ...DEFAULT_AGENT_OPTIONS }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('agents-init: config field "agentOptions" must be an object')
  }
  const options = { ...DEFAULT_AGENT_OPTIONS }
  for (const [key, value] of Object.entries(raw)) {
    if (!AGENT_OPTION_FIELDS.includes(key)) {
      throw new Error(`agents-init: unknown config field "agentOptions.${key}"`)
    }
    if (typeof value !== typeof DEFAULT_AGENT_OPTIONS[key]) {
      throw new Error(`agents-init: config field "agentOptions.${key}" must be a ${typeof DEFAULT_AGENT_OPTIONS[key]}`)
    }
    if (key === 'maxTokens' && (!Number.isInteger(value) || value < 0)) {
      throw new Error('agents-init: config field "agentOptions.maxTokens" must be a non-negative integer')
    }
    options[key] = value
  }
  return options
}

/**
 * Validate the row's config without relying on a schema library being readable
 * in the current test process. The exported `Config` schema is the primary
 * Loader-facing surface; this is its runtime counterpart and keeps exact
 * error messages for the fake-context tests.
 * @param raw - the loader-supplied config, possibly absent.
 * @returns the resolved config.
 */
function resolveConfig(raw) {
  if (raw === undefined || raw === null) return freshConfig()
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('agents-init: config must be an object')
  const config = freshConfig()
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(DEFAULTS, key)) throw new Error(`agents-init: unknown config field "${key}"`)
    if (key === 'agentOptions') {
      config.agentOptions = resolveAgentOptions(value)
      continue
    }
    if (typeof value !== typeof DEFAULTS[key]) {
      throw new Error(`agents-init: config field "${key}" must be a ${typeof DEFAULTS[key]}`)
    }
    if (key === 'maxDepth' && (!Number.isInteger(value) || value < 1)) {
      throw new Error('agents-init: config field "maxDepth" must be a positive integer')
    }
    config[key] = value
  }
  return config
}

/**
 * Load Schemastery from the DSH installation when the bare specifier is not
 * resolvable (local source checkouts, source-run tests). Returns undefined in a
 * plain Node process that has no DSH install — `Config` is then absent, and
 * `resolveConfig` alone carries validation.
 */
async function loadSchemastery() {
  try {
    const mod = await import('@deepseek-ai/schemastery')
    return mod.default ?? mod
  } catch {
    // fall through: the DSH installation is the peer that owns this package
  }
  const install = process.env.DSH_INSTALL_DIR
  if (typeof install === 'string' && install.length > 0) {
    try {
      const candidate = pathToFileURL(join(dirname(install), 'schemastery', 'lib', 'index.mjs')).href
      const mod = await import(candidate)
      return mod.default ?? mod
    } catch {
      // no install is reachable from this process
    }
  }
  return undefined
}

const Schema = await loadSchemastery()

/**
 * Loader-facing configuration schema. DSH projects this into the config form
 * and validates a row before `apply` runs; `Config.listConfigs` sees its
 * fields. `resolveConfig` keeps the exact error text and rejects unknown
 * fields (Schemastery objects are open by default).
 */
export const Config = Schema === undefined
  ? undefined
  : Schema.object({
      provider: Schema.string().default(DEFAULTS.provider).description('Subagent backend name (default spawn).'),
      agentPreset: Schema.string().default(DEFAULTS.agentPreset).description('Optional agent preset for the child; empty inherits the parent.'),
      allowMethodEdit: Schema.boolean().default(DEFAULTS.allowMethodEdit).description('Allow the child to edit references/methodology.md for this run.'),
      activationNote: Schema.string().default(DEFAULTS.activationNote).description('Extra guidance appended to every run.'),
      agentOptions: Schema.object({
        provider: Schema.string().default('').description('LLM provider id for the child.'),
        model: Schema.string().default('').description('LLM model id for the child.'),
        reasoningEffort: Schema.string().default('').description('Reasoning effort for the child.'),
        maxTokens: Schema.number().default(0).description('Output-token limit for the child; 0 means inherit.'),
      }).default({ ...DEFAULT_AGENT_OPTIONS }).description('Optional LLM route overrides for the child.'),
      maxDepth: Schema.number().min(1).default(DEFAULTS.maxDepth).description('Maximum delegation depth; 1 stops the child from delegating further.'),
      verify: Schema.boolean().default(DEFAULTS.verify).description('Run agents_md.py stats/check after a completed child settles.'),
    })

/**
 * Read the method file's text so a broken file fails the command loudly
 * instead of handing the child a path to nothing.
 * @returns the method file's text.
 */
function readMethod() {
  const text = readFileSync(METHOD_FILE, 'utf8')
  if (text.trim().length === 0) throw new Error(`agents-init: ${METHOD_FILE} is empty`)
  return text
}

/**
 * Build the child's prompt. The method is referenced, never inlined: the child
 * reads it in its own context. v1.4.0 puts the real cwd in the prompt (the old
 * literal "[the working directory]" placeholder is gone) and distinguishes an
 * audit request from a write request.
 * @param config - resolved config.
 * @param request - the user's own words, verbatim.
 * @param cwd - the working directory the activation receives.
 * @returns the prompt text.
 */
function buildPrompt(config, request, cwd = '') {
  const location = hasText(cwd) ? cwd : 'the working directory you were given'
  const audit = /\baudit\b/i.test(request)
  const lines = [
    audit
      ? `Audit AGENTS.md for the repository at ${location}.`
      : `Write or repair AGENTS.md for the repository at ${location}.`,
    '',
    `Read ${METHOD_DIR}/references/methodology.md first and follow it exactly. It defines the filter every line must pass, the 150-line ceiling, how to verify commands with ${CHECKER}, how to merge into an existing AGENTS.md without deleting what a human wrote, and how to report.`,
    '',
  ]
  if (request.length > 0) {
    lines.push(`The user asked: ${request}`, '')
  }
  lines.push(
    'Rules:',
    '- Work only inside the working directory you were given.',
    '- You cannot ask the user anything. When a decision is genuinely ambiguous, take the conservative option - add rather than delete, mark unverifiable lines as TODOs - and say what you would have asked.',
    '- Never invent a command. Anything you cannot verify becomes a TODO comment.',
  )
  if (config.allowMethodEdit) {
    lines.push(
      `- You may edit ${METHOD_DIR}/references/methodology.md if this run proves a rule in it wrong; keep its structure intact and say what you changed.`,
    )
  } else {
    lines.push('- Do not modify the method file. Report the change you would make instead.')
  }
  if (config.activationNote.length > 0) lines.push('', config.activationNote)
  lines.push(
    '',
    'Report back: what you wrote or changed, what you deliberately left out and why, what you could not verify, the final line count, and the checker output.',
  )
  return lines.join('\n')
}

/** Only the non-empty parts of agentOptions are passed as AgentOptions. */
function agentOptionsForSpec(options) {
  const out = {}
  for (const key of AGENT_OPTION_FIELDS) {
    const value = options?.[key]
    if (key === 'maxTokens') {
      if (typeof value === 'number' && value > 0) out.maxTokens = value
    } else if (hasText(value)) {
      out[key] = value
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Check optional LLM route overrides against the host's allowed-route setting.
 * Returns an error message, or undefined when the route is allowed / not policed.
 */
function checkModelRoute(ctx, options) {
  if (!options?.provider && !options?.model) return undefined
  const selection = ctx.get?.('subagentModelSelection')
  if (selection === undefined || typeof selection.allowedRoutes !== 'function') return undefined
  let routes
  try {
    routes = selection.allowedRoutes()
  } catch (error) {
    return `Cannot validate agentOptions: ${error instanceof Error ? error.message : String(error)}`
  }
  if (routes === undefined) return undefined
  const match = routes.some((route) => route.provider === options.provider && route.model === options.model)
  if (match) return undefined
  const allowed = routes.map((route) => `${route.provider}/${route.model}`).join(', ')
  return `agentOptions route "${options.provider}/${options.model}" is not in the allowed subagent model routes: ${allowed || '(none)'}`
}

/** Pick the first free `agents-init-N` name among the parent's children. */
async function pickActivationName(ctx, agent) {
  const taken = new Set()
  try {
    if (typeof ctx.subagents.listDescendants === 'function') {
      const rows = await ctx.subagents.listDescendants(rootSessionId(ctx, agent))
      for (const row of rows) {
        if (row?.kind !== 'child') continue
        if (hasText(row.name)) taken.add(row.name)
        if (hasText(row.path)) taken.add(row.path.split('/').pop())
      }
    }
  } catch {
    // naming is best-effort: omission lets DSH pick the first free agent-N
  }
  for (let i = 1; i <= 99; i++) {
    const candidate = `${AGENT_NAME_PREFIX}-${i}`
    if (!taken.has(candidate)) return candidate
  }
  return undefined
}

/** Resolve the tree root session id, best effort. */
function rootSessionId(ctx, agent) {
  try {
    const root = ctx.subagents.rootOf?.(agent)
    if (root && hasText(root.id)) return root.id
  } catch {
    // fall through to the caller itself
  }
  return agent.id
}

/** A short, delimiter-free representation of a child id. */
function shortId(id) {
  return typeof id === 'string' ? id.slice(0, 8) : String(id)
}

/** Read the current AGENTS.md snapshot for a cwd (before/after comparison). */
function snapshotAgentsMd(cwd) {
  if (!hasText(cwd)) return { exists: false }
  try {
    const text = readFileSync(join(cwd, 'AGENTS.md'), 'utf8')
    return { exists: true, lines: text.split(/\r?\n/).length, bytes: text.length }
  } catch {
    return { exists: false }
  }
}

/** Find a usable Python executable for agents_md.py. */
function findPython() {
  const candidates = [process.env.DSH_PYTHON, 'python3', 'python', 'py'].filter((entry) => typeof entry === 'string' && entry.length > 0)
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    if (!probe.error && probe.status === 0) return candidate
  }
  return undefined
}

/**
 * Run the deterministic checker for an AGENTS.md file after a child settles.
 * Read-only; returns a plain JSON record for the run registry and status text.
 * @param cwd - the child's working directory.
 */
function verifyAgentsMd(cwd) {
  if (!hasText(cwd)) return { ok: false, unavailable: true, reason: 'no working directory' }
  const file = join(cwd, 'AGENTS.md')
  if (!existsSync(file)) return { ok: false, exists: false, reason: 'AGENTS.md not found' }
  const python = findPython()
  if (python === undefined) return { ok: false, exists: true, unavailable: true, reason: 'no python executable found' }
  const run = (args) => spawnSync(python, [CHECKER, ...args], { encoding: 'utf8', timeout: 20000, windowsHide: true })

  const stats = run(['stats', file, '--json'])
  if (stats.error || (stats.status !== 0 && stats.status !== 2)) {
    return { ok: false, exists: true, unavailable: true, reason: stats.error?.message ?? `stats exit ${stats.status}` }
  }
  let statsJson
  try {
    statsJson = JSON.parse(stats.stdout)
  } catch (error) {
    return { ok: false, exists: true, unavailable: true, reason: `stats output not JSON: ${error.message}` }
  }

  const check = run(['check', file, '--root', cwd, '--json'])
  let checkJson = { checked: [], skipped: [] }
  if (check.stdout) {
    try { checkJson = JSON.parse(check.stdout) } catch { /* reported below via status */ }
  }
  const missing = Array.isArray(checkJson.checked) ? checkJson.checked.filter((row) => row.status === 'missing') : []
  const rows = Array.isArray(checkJson.checked) ? checkJson.checked : []
  const skippedCount = Array.isArray(checkJson.skipped) ? checkJson.skipped.length : 0
  const overBudget = statsJson.overBudget === true || Number(statsJson.lines) > 150

  return {
    ok: missing.length === 0 && !overBudget,
    exists: true,
    lines: Number(statsJson.lines) || 0,
    tokens: Number(statsJson.tokens) || 0,
    missing: missing.length,
    missingRefs: missing.slice(0, 5).map((row) => row.ref),
    skipped: skippedCount,
    findings: Array.isArray(statsJson.findings) ? statsJson.findings.length : 0,
    overBudget,
  }
}

/** One-line receipt text for a verification record. */
function describeVerification(verification) {
  if (!verification) return 'no verification yet'
  if (verification.ok === false && verification.unavailable) return `verification unavailable (${verification.reason ?? 'unknown'})`
  if (verification.exists === false) return 'verification: AGENTS.md not found'
  const parts = [
    `${verification.lines} lines`,
    `~${verification.tokens} tokens`,
    `${verification.missing} missing`,
    verification.overBudget ? 'OVER BUDGET' : 'budget OK',
  ]
  if (verification.findings > 0) parts.push(`${verification.findings} smell candidate(s)`)
  return parts.join(', ')
}

/** Parse the input after `/agentinit` into a management verb or the request text. */
function parseInput(rawInput) {
  const text = (rawInput ?? '').trim()
  if (text.length === 0) return { verb: 'start', arg: '' }
  const match = /^(status|stop|note)(?:\s+([\s\S]*))?$/.exec(text)
  if (match === null) return { verb: 'start', arg: text }
  return { verb: match[1], arg: (match[2] ?? '').trim() }
}

/** Best-effort lookup of all AGENTS.md children for this session. */
async function collectRuns(ctx, agent, state, signal) {
  const found = new Map()
  const own = [...state.runs.values()].filter((run) => run.parentSessionId === agent.id)
  for (const run of own) found.set(run.childId, { ...run, fromRecord: true })
  let error
  try {
    if (typeof ctx.subagents.listDescendants === 'function') {
      const rows = await ctx.subagents.listDescendants(rootSessionId(ctx, agent), signal)
      for (const row of rows) {
        if (row?.kind !== 'child' || row.label !== SUBAGENT_LABEL) continue
        const record = state.runs.get(row.id)
        found.set(row.id, {
          childId: row.id,
          name: record?.name ?? row.name ?? row.path ?? shortId(row.id),
          path: row.path,
          activity: row.activity,
          state: record?.state ?? (row.activity === 'running' ? 'running' : 'inactive'),
          request: record?.request ?? '',
          cwd: record?.cwd ?? '',
          startedAt: record?.startedAt,
          endedAt: record?.endedAt,
          verification: record?.verification,
        })
      }
    }
  } catch (failure) {
    error = failure instanceof Error ? failure.message : String(failure)
  }
  return { runs: [...found.values()], error }
}

/** Format the `/agentinit status` text for all runs or one queried run. */
function formatStatus(entries) {
  if (entries.length === 0) return 'No AGENTS.md subagents for this session.'
  const lines = [`AGENTS.md subagents (${entries.length}):`]
  for (const run of entries) {
    const text = `- ${run.name} — ${run.state ?? 'running'} — ${run.request || '(no request)'}`
    lines.push(text)
    if (run.verification) lines.push(`    verification: ${describeVerification(run.verification)}`)
  }
  return lines.join('\n')
}

/** Describe one run in detail. */
function describeRun(run) {
  const lines = [
    `${run.name} — ${run.state ?? 'running'}`,
    `  child id: ${run.childId}`,
    `  request: ${run.request || '(none)'}`,
  ]
  if (run.cwd) lines.push(`  cwd: ${run.cwd}`)
  if (run.path) lines.push(`  path: ${run.path}`)
  lines.push(`  verification: ${describeVerification(run.verification)}`)
  return lines.join('\n')
}

/** Find one run by name, path suffix, or id prefix. Returns undefined if none. */
function findRun(entries, query) {
  const matches = entries.filter((run) =>
    run.childId === query
    || run.childId.startsWith(query)
    || run.name === query
    || run.name?.endsWith(`/${query}`)
    || run.path === query)
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) return { ambiguous: matches }
  return undefined
}

/**
 * Run the workflow in a subagent, or handle a management subcommand.
 * @param ctx - context carrying the subagent service and working directory.
 * @param config - resolved config.
 * @param state - per-apply run registry and provider cache.
 * @param invocation - the command invocation.
 * @returns the human-facing command result.
 */
async function run(ctx, config, state, invocation) {
  const { agent, rawInput, signal } = invocation
  const parsed = parseInput(rawInput)

  if (parsed.verb !== 'start') {
    const { runs, error } = await collectRuns(ctx, agent, state, signal)
    if (parsed.verb === 'status') {
      let selected = runs
      if (parsed.arg.length > 0) {
        const found = findRun(runs, parsed.arg)
        if (found === undefined) return { kind: 'error', text: `No AGENTS.md subagent matches "${parsed.arg}". Run /agentinit status to list them.` }
        if (found.ambiguous) return { kind: 'error', text: `"${parsed.arg}" matches several runs: ${found.ambiguous.map((r) => r.name).join(', ')}. Use a longer id.` }
        return { kind: 'success', text: describeRun(found) }
      }
      const text = formatStatus(runs)
      return { kind: 'success', text: error ? `${text}\n(descendant listing failed: ${error})` : text }
    }

    if (parsed.arg.length === 0) return { kind: 'error', text: `Usage: /agentinit ${parsed.verb} <name|id>${parsed.verb === 'note' ? ' <text>' : ''}` }
    let query = parsed.arg
    let note = ''
    if (parsed.verb === 'note') {
      const space = parsed.arg.indexOf(' ')
      if (space < 0) return { kind: 'error', text: 'Usage: /agentinit note <name|id> <text>' }
      query = parsed.arg.slice(0, space)
      note = parsed.arg.slice(space + 1).trim()
      if (note.length === 0) return { kind: 'error', text: 'Usage: /agentinit note <name|id> <text>' }
    }
    const found = findRun(runs, query)
    if (found === undefined) return { kind: 'error', text: `No AGENTS.md subagent matches "${query}". Run /agentinit status to list them.` }
    if (found.ambiguous) return { kind: 'error', text: `"${query}" matches several runs: ${found.ambiguous.map((r) => r.name).join(', ')}. Use a longer id.` }

    try {
      if (parsed.verb === 'stop') {
        ctx.subagents.interrupt(found.childId, { kind: 'ancestor', agent })
        return { kind: 'success', text: `Interrupt requested for ${found.name} (${shortId(found.childId)}). The stop is asynchronous.` }
      }
      await ctx.subagents.sendMessage(agent, found.childId, [{ type: 'text', text: note }], { signal })
      return { kind: 'success', text: `Note sent to ${found.name} (${shortId(found.childId)}).` }
    } catch (error) {
      return { kind: 'error', text: `Could not ${parsed.verb === 'stop' ? 'stop' : 'message'} ${found.name}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  // Fail here, not in the child, when the method file is missing or empty.
  try {
    readMethod()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return { kind: 'error', text: `Cannot run: ${detail}` }
  }

  const workingDirectory = ctx.get('workingDirectory')
  const cwd = workingDirectory === undefined ? undefined : await workingDirectory.ensure(agent, signal)
  if (signal.aborted) return { kind: 'error', text: 'The /agentinit command was cancelled.' }

  const provider = config.provider
  const providerEntry = ctx.subagents.getProvider(provider)
  if (providerEntry === undefined) {
    const seen = [...state.providers].sort()
    const available = seen.length > 0 ? ` Available: ${seen.join(', ')}.` : ''
    return {
      kind: 'error',
      text: `No subagent provider named "${provider}" is mounted.${available} Check the provider field against the subagent backend rows in this profile.`,
    }
  }
  state.providers.add(provider)

  if (config.agentPreset.length > 0 && providerEntry.capabilities?.agentPreset === false) {
    return { kind: 'error', text: `Provider "${provider}" does not support a separate agentPreset (capabilities.agentPreset is false).` }
  }
  const agentOptions = agentOptionsForSpec(config.agentOptions)
  if (agentOptions !== undefined && providerEntry.capabilities?.agentOptions === false) {
    return { kind: 'error', text: `Provider "${provider}" does not accept agentOptions.` }
  }
  const routeError = checkModelRoute(ctx, agentOptions)
  if (routeError !== undefined) return { kind: 'error', text: routeError }

  if ((config.maxDepth ?? 1) > 0 && providerEntry.capabilities?.depthLimit === false) {
    return { kind: 'error', text: `Provider "${provider}" does not support a depth limit.` }
  }
  let capacity
  try { capacity = ctx.subagents.capacityOf?.(agent) } catch { capacity = undefined }
  if (capacity && capacity.running >= capacity.limit) {
    return { kind: 'error', text: `Subagent capacity is full (${capacity.running}/${capacity.limit}). Run /agentinit status, or wait for a running subagent to finish.` }
  }

  const prompt = buildPrompt(config, parsed.arg, cwd)
  const nameForChild = await pickActivationName(ctx, agent)

  let activation
  try {
    activation = await ctx.subagents.startActivation({
      provider,
      label: SUBAGENT_LABEL,
      prompt: [{ type: 'text', text: prompt }],
      parent: agent,
      signal,
      delivery: 'parent',
      ...cwd === undefined ? {} : { cwd },
      ...config.agentPreset.length === 0 ? {} : { agentPreset: config.agentPreset },
      ...agentOptions === undefined ? {} : { agentOptions },
      ...nameForChild === undefined ? {} : { name: nameForChild },
      maxDepth: config.maxDepth,
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return { kind: 'error', text: `Could not start the AGENTS.md subagent: ${detail}` }
  }

  const record = {
    childId: activation.childId,
    name: activation.name || nameForChild || shortId(activation.childId),
    parentSessionId: agent.id,
    state: 'running',
    request: parsed.arg,
    cwd: cwd ?? '',
    startedAt: Date.now(),
    before: snapshotAgentsMd(cwd),
  }
  state.runs.set(activation.childId, record)

  return {
    kind: 'success',
    text: `Started an AGENTS.md subagent (${record.name}, ${shortId(activation.childId)}). Its report will arrive when it finishes; /agentinit status shows progress. This conversation stays out of the work until then.`,
  }
}

/** Update a tracked run from a `subagent/end` event; run the verification receipt. */
function handleSubagentEnd(config, state, info) {
  if (!info || typeof info.id !== 'string') return
  const record = state.runs.get(info.id)
  if (record === undefined) return
  record.state = info.stopReason ?? 'unknown'
  record.endedAt = Date.now()
  record.lastAssistantMessage = info.lastAssistantMessage
  if (record.state === 'completed' && config.verify) {
    try {
      record.verification = verifyAgentsMd(record.cwd)
    } catch (error) {
      record.verification = { ok: false, unavailable: true, reason: error instanceof Error ? error.message : String(error) }
    }
  }
}

/**
 * Register the `/agentinit` command and the subagent lifecycle listeners.
 * @param ctx - Cordis context.
 * @param rawConfig - the row's `config`.
 */
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  const state = { providers: new Set(), runs: new Map() }

  ctx.on?.('subagent/provider-added', (provider) => { if (provider?.name) state.providers.add(provider.name) })
  ctx.on?.('subagent/provider-removed', (providerName) => { state.providers.delete(providerName) })
  ctx.on?.('subagent/start', (info) => {
    const record = state.runs.get(info?.id)
    if (record === undefined) return
    record.state = 'running'
    if (info.runId) record.runId = info.runId
    if (info.provider) record.provider = info.provider
  })
  ctx.on?.('subagent/end', (info) => { try { handleSubagentEnd(config, state, info) } catch { /* observer must not throw */ } })

  ctx.inject(['commands'], (commandCtx) => {
    commandCtx.commands.register({
      name: COMMAND_NAME,
      description: 'Write or audit AGENTS.md in a subagent, with status, stop, and verification',
      input: { hint: '[audit | build | what to change] | status | stop <name> | note <name> <text>', attachments: false },
      handler: (invocation) => run(ctx, config, state, invocation),
    })
  })

  ctx.logger?.info?.(`agents-init: /${COMMAND_NAME} runs ${METHOD_DIR}/references/methodology.md in a "${config.provider}" subagent`)
}

// Exported for tests: the prompt is the contract, so it is asserted directly.
export {
  buildPrompt,
  resolveConfig,
  parseInput,
  formatStatus,
  describeVerification,
  verifyAgentsMd,
  agentOptionsForSpec,
  METHOD_DIR,
  METHOD_FILE,
  CHECKER,
  COMMAND_NAME,
  SUBAGENT_LABEL,
}
