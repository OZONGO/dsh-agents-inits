/**
 * Contract checks for the plugin, against a fake context: no host, no services.
 *
 * The whole point of this plugin is that no instruction body enters the main
 * conversation, so the tests assert exactly that: the command starts an
 * activation and steers nothing. v1.4.0 adds the zero-model observability loop
 * (status / stop / note, lifecycle events, deterministic verification).
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  apply,
  buildPrompt,
  resolveConfig,
  parseInput,
  verifyAgentsMd,
  agentOptionsForSpec,
  METHOD_DIR,
  COMMAND_NAME,
  Config,
} from '../index.js'

/** Fake context recording registrations, activations, events and management calls. */
function fakeContext({
  providers = ['spawn'],
  capabilities = {},
  descendants = [],
  capacity = { running: 0, limit: 8 },
  cwd = 'C:/repo',
  modelSelection = undefined,
} = {}) {
  const record = {
    commands: [],
    activations: [],
    steered: [],
    injected: [],
    logs: [],
    listeners: new Map(),
    interrupts: [],
    messages: [],
    descendants,
    capacity,
  }
  const providerMap = new Map()
  for (const entry of providers) {
    if (typeof entry === 'string') {
      providerMap.set(entry, {
        name: entry,
        capabilities: { agentOptions: true, agentPreset: entry !== 'fork', depthLimit: true, ...(capabilities[entry] ?? {}) },
      })
    } else {
      providerMap.set(entry.name, entry)
    }
  }

  const subagents = {
    getProvider: (providerName) => providerMap.get(providerName),
    async startActivation(spec) {
      if (spec.request !== undefined) throw new Error('legacy nested request shape')
      if (!Array.isArray(spec.prompt)) throw new Error('activation prompt must be a top-level array')
      if (spec.parent === undefined) throw new Error('activation parent must be top-level')
      record.activations.push(spec)
      return {
        childId: `child-${String(record.activations.length).padStart(4, '0')}-0123456789abcdef`,
        name: spec.name || `agent-${record.activations.length}`,
        messageId: 'msg-1',
        result: Promise.resolve({ output: [], stopReason: 'completed' }),
        dispose: async () => {},
      }
    },
    rootOf: (agent) => agent,
    capacityOf: () => record.capacity,
    async listDescendants() { return record.descendants },
    interrupt: (targetSessionId, authority) => { record.interrupts.push({ targetSessionId, authority }) },
    async sendMessage(sender, targetId, content, options) {
      record.messages.push({ sender, targetId, content, options })
      return 'msg-2'
    },
  }

  const ctx = {
    subagents,
    inject(names, callback) {
      record.injected.push(names)
      callback({ commands: { register(definition) { record.commands.push(definition); return () => {} } } })
    },
    on(event, listener) {
      if (!record.listeners.has(event)) record.listeners.set(event, [])
      record.listeners.get(event).push(listener)
      return () => {}
    },
    get(service) {
      if (service === 'workingDirectory') return { ensure: async () => cwd }
      if (service === 'subagents') return subagents
      if (service === 'subagentModelSelection') return modelSelection
      return undefined
    },
    logger: { info: (line) => record.logs.push(line), warn: (line) => record.logs.push(line) },
  }
  record.emit = async (event, payload) => {
    for (const listener of record.listeners.get(event) ?? []) await listener(payload)
  }
  return { ctx, record }
}

/** One command invocation whose agent records any steer. */
function invocation(rawInput = '') {
  const steered = []
  return {
    steered,
    invocation: {
      commandId: 'cmd-1',
      agent: { id: 'session-1', steer: (message) => steered.push(message) },
      rawInput,
      attachments: [],
      signal: new AbortController().signal,
    },
  }
}

// --- registration -----------------------------------------------------------

{
  const { ctx, record } = fakeContext()
  apply(ctx, undefined)

  assert.deepEqual(record.injected, [['commands']], 'the command row is injected')
  assert.equal(record.commands.length, 1, 'exactly one command is registered')
  assert.equal(record.commands[0].name, COMMAND_NAME, 'the command is named agentinit')
  assert.equal(record.commands[0].name, 'agentinit', 'the command name is stable')
  assert.ok(record.commands[0].description.length > 0, 'the descriptor carries a description')
  assert.ok(record.commands[0].input.hint.length > 0, 'the descriptor carries an input hint')
  assert.ok(record.listeners.has('subagent/end'), 'the lifecycle listener is registered')
  assert.ok(record.listeners.has('subagent/start'), 'the start lifecycle listener is registered')
  assert.ok(record.listeners.has('subagent/provider-added'), 'the provider-event cache listens')
  console.log('ok  activation registers exactly one command and its lifecycle listeners')
}

// --- the command spawns a child and steers nothing -------------------------

{
  const { ctx: c, record: r } = fakeContext()
  apply(c, undefined)
  const { steered, invocation: call } = invocation('audit this repo')
  const result = await r.commands[0].handler(call)

  assert.equal(result.kind, 'success', 'the handler reports success')
  assert.equal(r.activations.length, 1, 'exactly one subagent activation starts')
  assert.equal(steered.length, 0, 'NOTHING is steered into the main conversation')

  const spec = r.activations[0]
  assert.equal(spec.provider, 'spawn', 'the default provider is the in-process spawn backend')
  assert.equal(spec.delivery, 'parent', 'the result returns to this parent')
  assert.equal(spec.parent.id, 'session-1', 'the calling agent is the parent')
  assert.equal(spec.cwd, 'C:/repo', 'the child inherits the working directory')
  assert.equal(spec.label, 'AGENTS.md', 'the child is labelled')
  assert.equal(spec.prompt.length, 1, 'one prompt block')
  assert.equal(spec.prompt[0].type, 'text', 'the prompt is text')
  assert.equal('request' in spec, false, 'the removed nested request object is not sent')
  assert.equal(spec.maxDepth, 1, 'maxDepth defaults to 1')
  assert.equal(spec.name, 'agents-init-1', 'the child gets a unique agents-init name')
  assert.equal(spec.agentOptions, undefined, 'no agentOptions by default')

  const prompt = spec.prompt[0].text
  assert.ok(prompt.includes('methodology.md'), 'the prompt points at the method file')
  assert.ok(prompt.includes('audit this repo'), 'the user request is forwarded')
  assert.ok(prompt.includes('C:/repo'), 'the prompt carries the real working directory')
  assert.ok(prompt.startsWith('Audit AGENTS.md'), 'an audit request uses audit wording')
  assert.ok(prompt.includes('Never invent a command'), 'the hard rule survives')
  console.log('ok  /agentinit spawns a subagent and steers nothing into the main window')
}

// --- the instruction body never enters the parent's context ----------------

{
  const { ctx: c, record: r } = fakeContext()
  apply(c, undefined)
  const { steered, invocation: call } = invocation()
  await r.commands[0].handler(call)

  assert.equal(steered.length, 0, 'the parent receives no message from the command')

  const prompt = r.activations[0].prompt[0].text
  assert.ok(prompt.length < 1500, `the prompt stays small (was ${prompt.length} chars)`)
  assert.ok(!prompt.includes('# Writing an AGENTS.md'), 'the method body is not inlined')
  assert.ok(!prompt.includes('## Anti-patterns'), 'no method section is inlined')
  assert.ok(!prompt.includes('[the working directory]'), 'the literal placeholder is gone')
  console.log('ok  the method body is referenced, never inlined')
}

// --- prompt shape ----------------------------------------------------------

{
  const prompt = buildPrompt({ allowMethodEdit: true, activationNote: '' }, 'make it short', 'C:/repo')
  assert.ok(prompt.includes(`${METHOD_DIR}/references/methodology.md`), 'the absolute method path is given')
  assert.ok(prompt.includes('You may edit'), 'editing is permitted by config')
  assert.ok(prompt.includes('make it short'), 'the request is included')
  assert.ok(prompt.includes('C:/repo'), 'the path is included')
  assert.ok(prompt.startsWith('Write or repair AGENTS.md'), 'a non-audit request uses write wording')

  const readOnly = buildPrompt({ allowMethodEdit: false, activationNote: '' }, '')
  assert.ok(readOnly.includes('Do not modify'), 'read-only mode forbids edits')
  assert.ok(!readOnly.includes('The user asked:'), 'no empty request line')

  const noted = buildPrompt({ allowMethodEdit: false, activationNote: 'Use tabs.' }, '')
  assert.ok(noted.includes('Use tabs.'), 'the activation note is appended')
  console.log('ok  the prompt reflects config, cwd and request')
}

// --- a missing provider fails, then lists the provider cache ----------------

{
  const { ctx: c, record: r } = fakeContext({ providers: [] })
  apply(c, undefined)
  const { steered, invocation: call } = invocation()
  const result = await r.commands[0].handler(call)
  assert.equal(result.kind, 'error', 'a missing provider is an error')
  assert.ok(result.text.includes('No subagent provider'), 'the error names the problem')
  assert.ok(result.text.includes('spawn'), 'the error names the provider that was looked up')
  assert.equal(r.activations.length, 0, 'nothing is started')
  assert.equal(steered.length, 0, 'nothing is steered')

  await r.emit('subagent/provider-added', { name: 'fork' })
  const listed = await r.commands[0].handler(call)
  assert.ok(listed.text.includes('Available: fork'), 'provider-added fills the Available list')
  await r.emit('subagent/provider-removed', 'fork')
  const removed = await r.commands[0].handler(call)
  assert.ok(!removed.text.includes('Available'), 'provider-removed clears the cache')
  console.log('ok  a missing provider fails loudly and the provider cache is live')
}

// --- a failing activation is reported, not thrown --------------------------

{
  const { ctx: c, record: r } = fakeContext()
  c.subagents.startActivation = async () => { throw new Error('persistence unavailable') }
  apply(c, undefined)
  const { invocation: call } = invocation()
  const result = await r.commands[0].handler(call)
  assert.equal(result.kind, 'error', 'a rejected activation becomes an error result')
  assert.ok(result.text.includes('persistence unavailable'), 'the cause is surfaced')
  console.log('ok  a rejected activation becomes an error result')
}

// --- config ----------------------------------------------------------------

{
  const defaults = resolveConfig(undefined)
  assert.equal(defaults.allowMethodEdit, false, 'allowMethodEdit is false by default (1.4.0)')
  assert.equal(defaults.maxDepth, 1, 'maxDepth defaults to 1')
  assert.equal(defaults.verify, true, 'verify defaults to true')
  assert.deepEqual(defaults.agentOptions, { provider: '', model: '', reasoningEffort: '', maxTokens: 0 })

  const resolved = resolveConfig({
    provider: 'fork',
    allowMethodEdit: true,
    maxDepth: 2,
    agentOptions: { provider: 'acme', model: 'm1', reasoningEffort: 'high', maxTokens: 1200 },
  })
  assert.equal(resolved.provider, 'fork', 'provider is honoured')
  assert.equal(resolved.allowMethodEdit, true, 'allowMethodEdit is honoured')
  assert.equal(resolved.agentPreset, '', 'agentPreset defaults to empty')
  assert.equal(resolved.maxDepth, 2, 'maxDepth is honoured')
  assert.equal(resolved.agentOptions.model, 'm1', 'agentOptions is honoured')
}
for (const bad of [
  { provider: 1 },
  { unknown: true },
  [],
  { maxDepth: 0 },
  { agentOptions: { nope: 1 } },
  { agentOptions: { maxTokens: -1 } },
  { verify: 'yes' },
]) {
  assert.throws(() => resolveConfig(bad), /agents-init: /, `rejects ${JSON.stringify(bad)}`)
}
assert.deepEqual(agentOptionsForSpec({ provider: '', model: '', reasoningEffort: '', maxTokens: 0 }), undefined)
assert.deepEqual(agentOptionsForSpec({ provider: 'acme', model: 'm1', reasoningEffort: '', maxTokens: 0 }), { provider: 'acme', model: 'm1' })
if (Config !== undefined) {
  assert.equal(Config['~standard'].vendor, 'schemastery', 'Config is a Schemastery schema when the peer is installed')
  const projected = Config({})
  assert.equal(projected.allowMethodEdit, false, 'Config fills the same allowMethodEdit default')
  assert.equal(projected.maxDepth, 1, 'Config fills the same maxDepth default')
}
console.log('ok  config validates types, defaults and new fields')

// --- v1.4.0 observability loop: status / stop / note -----------------------

{
  const { ctx: c, record: r } = fakeContext()
  apply(c, undefined)
  const { steered, invocation: call } = invocation('audit this repo')
  const started = await r.commands[0].handler(call)
  assert.ok(started.text.includes('agents-init-1'), 'the acknowledgement names the child')

  const before = r.activations.length
  const status = await r.commands[0].handler({ ...call, rawInput: 'status' })
  assert.equal(status.kind, 'success', 'status succeeds')
  assert.ok(status.text.includes('agents-init-1'), 'status lists the tracked run')
  assert.ok(status.text.includes('running'), 'status shows the run state')
  assert.equal(r.activations.length, before, 'status starts no subagent')
  assert.equal(steered.length, 0, 'status steers nothing')

  const detail = await r.commands[0].handler({ ...call, rawInput: 'status agents-init-1' })
  assert.ok(detail.text.includes('child id:'), 'status detail shows the child id')

  const missing = await r.commands[0].handler({ ...call, rawInput: 'status nobody' })
  assert.equal(missing.kind, 'error', 'unknown status query is an error')

  const stopped = await r.commands[0].handler({ ...call, rawInput: 'stop agents-init-1' })
  assert.equal(stopped.kind, 'success', 'stop succeeds')
  assert.equal(r.interrupts.length, 1, 'stop calls interrupt')
  assert.equal(r.interrupts[0].targetSessionId, 'child-0001-0123456789abcdef', 'stop targets the child')
  assert.equal(r.interrupts[0].authority.kind, 'ancestor', 'stop uses ancestor authority')

  const noted = await r.commands[0].handler({ ...call, rawInput: 'note agents-init-1 focus on tests' })
  assert.equal(noted.kind, 'success', 'note succeeds')
  assert.equal(r.messages.length, 1, 'note calls sendMessage')
  assert.equal(r.messages[0].content[0].text, 'focus on tests', 'note carries the text')
  console.log('ok  /agentinit status, stop and note work without any model call')
}

// --- v1.4.0: subagent/end runs the deterministic verification receipt -------

{
  const tmp = mkdtempSync(join(tmpdir(), 'agents-init-smoke-'))
  try {
    writeFileSync(join(tmp, 'package.json'), JSON.stringify({ name: 'smoke', scripts: { test: 'node --test' } }))
    writeFileSync(join(tmp, 'AGENTS.md'), '# AGENTS.md\n\n## Commands\n\n- `npm test` runs the suite.\n')
    const { ctx: c, record: r } = fakeContext({ cwd: tmp })
    apply(c, undefined)
    const { invocation: call } = invocation('audit this repo')
    await r.commands[0].handler(call)
    const childId = r.activations[0] && 'child-0001-0123456789abcdef'

    await r.emit('subagent/end', { id: childId, stopReason: 'completed', lastAssistantMessage: [] })
    const status = await r.commands[0].handler({ ...call, rawInput: 'status' })
    assert.ok(status.text.includes('completed'), 'status reflects the end event')
    assert.ok(status.text.includes('verification:'), 'status includes the verification receipt')
    assert.ok(status.text.includes('lines'), 'the receipt carries the line count')
    assert.ok(status.text.includes('tokens'), 'the receipt carries the token estimate')
    assert.ok(status.text.includes('missing'), 'the receipt carries the missing count')

    const direct = verifyAgentsMd(tmp)
    assert.equal(direct.exists, true, 'verifyAgentsMd sees AGENTS.md')
    assert.equal(direct.missing, 0, 'the fixture resolves cleanly')
    console.log('ok  subagent/end produces a deterministic verification receipt')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

// --- v1.4.0: aborted children do not claim verification ---------------------

{
  const { ctx: c, record: r } = fakeContext({ cwd: 'C:/repo' })
  apply(c, undefined)
  const { invocation: call } = invocation('')
  await r.commands[0].handler(call)
  await r.emit('subagent/end', { id: 'child-0001-0123456789abcdef', stopReason: 'aborted' })
  const status = await r.commands[0].handler({ ...call, rawInput: 'status' })
  assert.ok(status.text.includes('aborted'), 'the stopReason is shown')
  assert.ok(!status.text.includes('verification:'), 'no verification for an aborted child')
  console.log('ok  an aborted child does not get a verification receipt')
}

// --- v1.4.0: listDescendants rebuilds status after a reload ----------------

{
  const descendants = [
    { kind: 'child', id: 'child-zzzz', label: 'AGENTS.md', activity: 'inactive', name: 'agents-init-9', path: 'agents-init-9' },
    { kind: 'child', id: 'other-1', label: 'something else', activity: 'running', name: 'other' },
  ]
  const { ctx: c, record: r } = fakeContext({ descendants })
  apply(c, undefined)
  const { invocation: call } = invocation('')
  const status = await r.commands[0].handler({ ...call, rawInput: 'status' })
  assert.ok(status.text.includes('agents-init-9'), 'listDescendants restores runs after a reload')
  assert.ok(!status.text.includes('other'), 'other labels are ignored')
  console.log('ok  listDescendants rebuilds status; foreign labels are filtered')
}

// --- v1.4.0: agentOptions, maxDepth and capability guards ------------------

{
  const { ctx: c, record: r } = fakeContext()
  apply(c, {
    agentOptions: { provider: 'acme', model: 'm1', reasoningEffort: 'high', maxTokens: 1200 },
    maxDepth: 2,
  })
  const { invocation: call } = invocation('build it')
  await r.commands[0].handler(call)
  const spec = r.activations[0]
  assert.deepEqual(spec.agentOptions, { provider: 'acme', model: 'm1', reasoningEffort: 'high', maxTokens: 1200 }, 'agentOptions reach the activation')
  assert.equal(spec.maxDepth, 2, 'maxDepth reaches the activation')
}
{
  const { ctx: c, record: r } = fakeContext({ providers: ['fork'] })
  apply(c, { provider: 'fork', agentPreset: 'coder' })
  const { invocation: call } = invocation('')
  const result = await r.commands[0].handler(call)
  assert.equal(result.kind, 'error', 'fork rejects a separate preset before starting')
  assert.ok(result.text.includes('agentPreset'), 'the error names agentPreset')
  assert.equal(r.activations.length, 0, 'nothing started')
}
{
  const { ctx: c, record: r } = fakeContext({ modelSelection: { allowedRoutes: () => [{ provider: 'acme', model: 'm1' }] } })
  apply(c, { agentOptions: { provider: 'acme', model: 'bad' } })
  const { invocation: call } = invocation('')
  const result = await r.commands[0].handler(call)
  assert.equal(result.kind, 'error', 'a disallowed route is rejected')
  assert.ok(result.text.includes('allowed'), 'the error names the allowed routes')
}
{
  const { ctx: c, record: r } = fakeContext({ capacity: { running: 8, limit: 8 } })
  apply(c, undefined)
  const { invocation: call } = invocation('')
  const result = await r.commands[0].handler(call)
  assert.equal(result.kind, 'error', 'capacity full is an error')
  assert.ok(result.text.includes('capacity'), 'the capacity error is named')
}
console.log('ok  agentOptions, maxDepth and capability preflights work')

// --- parsing ---------------------------------------------------------------

assert.deepEqual(parseInput(' status '), { verb: 'status', arg: '' })
assert.deepEqual(parseInput('stop agents-init-1'), { verb: 'stop', arg: 'agents-init-1' })
assert.deepEqual(parseInput('note agents-init-1 hello world'), { verb: 'note', arg: 'agents-init-1 hello world' })
assert.deepEqual(parseInput('audit this repo'), { verb: 'start', arg: 'audit this repo' })
console.log('ok  management verbs parse; everything else stays a request')

console.log('\nall contract checks passed')
