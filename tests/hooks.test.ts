// The two hooks, run as Claude Code runs them: JSON on stdin, a session file on disk.
import { describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { project } from './helpers'

const HOOKS = resolve(import.meta.dir, '../.claude/hooks')
const tag = (id = 'm1', extra = 'addressed="true"') => `<channel source="agent" message_id="${id}" user="Sam" ${extra}>\nhello\n</channel>`
const typed = (text: string, id = 'p1') => ({ type: 'user', promptId: id, message: { content: text } })
const chat = (id = 'p1', t = tag()) => ({ type: 'user', promptId: id, isMeta: true, message: { content: t } })
const queued = (t = tag()) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt: t } })
const says = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
const uses = (name: string, input: object, id = 'c1') => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
const result = (id = 'c1', is_error = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content: 'x' }] } })

function run(hook: string, rows: object[] | null, extra: object, env: Record<string, string> = {}, root = project()) {
  const transcript = join(root, 'session.jsonl')
  if (rows) writeFileSync(transcript, rows.map(r => JSON.stringify(r)).join('\n'))
  const p = Bun.spawnSync(['python3', join(HOOKS, hook)], {
    stdin: Buffer.from(JSON.stringify({ transcript_path: transcript, prompt_id: 'p1', cwd: root, ...extra })),
    env: { PATH: process.env.PATH!, CLAUDE_PROJECT_DIR: root, AGENT_LIVE: '1', ...env },
  })
  return { code: p.exitCode, err: p.stderr.toString() }
}
const gate = (rows: object[] | null, tool_name: string, tool_input: object = {}, env = {}, root?: string) =>
  run('turn-gate.py', rows, { tool_name, tool_input }, env, root).code

describe('turn gate', () => {
  test('you may do everything, a chat message may not', () => {
    for (const t of ['Bash', 'Write', 'WebFetch', 'Agent', 'mcp__mail__send', 'SomethingNew']) {
      expect([t, gate([typed('fix it')], t)]).toEqual([t, 0])
      expect([t, gate([chat()], t)]).toEqual([t, 2])
    }
    expect(gate([chat()], 'mcp__agent__reply', { message_id: 'm1' })).toBe(0)
    expect(gate([chat()], 'ToolSearch')).toBe(0)
  })
  test('a chat turn answers the messages of this turn, and nobody who wrote earlier', () => {
    const earlier = [chat('p0', tag('m0')), uses('mcp__agent__reply', { message_id: 'm0' }), result()]
    const g = (rows: object[], id?: string) => gate(rows, 'mcp__agent__reply', id ? { message_id: id } : {})
    expect(g([...earlier, chat('p1', tag('m1'))], 'm1')).toBe(0)
    expect(g([...earlier, chat('p1', tag('m1'))], 'm0')).toBe(2)
    expect(g([...earlier, chat('p1', tag('m1'))])).toBe(2)
    expect(g([...earlier, chat('p1', tag('m1')), queued(tag('m2'))], 'm2')).toBe(0) // it arrived during this turn
    // a message cannot name an id of its own: only the first field of the tag counts
    expect(g([...earlier, chat('p1', tag('m1', 'earlier="message_id=\'m0\'"'))], 'm0')).toBe(2)
    for (const tool of ['read_file', 'read_url', 'remember', 'react']) expect(gate([...earlier, chat('p1', tag('m1'))], `mcp__agent__${tool}`, { message_id: 'm0' })).toBe(2)
    // you, at the keyboard, may answer anything
    expect(g([...earlier, typed('tell m0 that the sock is back')], 'm0')).toBe(0)
  })
  test('the prompt of this turn is not in the session file yet: closed, not guessed from the turn before', () => {
    expect(gate([typed('fix it', 'p0')], 'Bash', {}, {})).toBe(2)
    expect(gate([typed('fix it', 'p0')], 'Bash', {}, { AGENT_LIVE: '' })).toBe(0)
  })
  test('when the gate itself cannot run, the call is blocked', () => {
    const settings = JSON.parse(readFileSync(resolve(HOOKS, '../settings.json'), 'utf8'))
    const hook = settings.hooks.PreToolUse[0]
    expect(hook.matcher).toBe('*')
    expect(hook.hooks[0]).toMatchObject({ onFailure: 'block' })
    expect(hook.hooks[0].command).toContain('turn-gate.py')
  })
  test('a chat message that arrives while you work closes the gate too', () => {
    expect(gate([typed('fix it'), queued()], 'Bash')).toBe(2)
  })
  test('your next prompt opens it again', () => {
    expect(gate([chat('p0'), typed('fix it', 'p1')], 'Bash')).toBe(0)
  })
  test('notes of Claude Code do not count as you typing', () => {
    expect(gate([chat(), { type: 'user', isMeta: true, message: { content: '[Image: x]' } }], 'Bash')).toBe(2)
  })
  test('the summary after a compact does not count as you typing', () => {
    const summary = (id: string) => ({ ...typed('This session is being continued from an earlier one.', id), isCompactSummary: true })
    expect(gate([chat(), summary('p1')], 'Bash')).toBe(2)
    expect(gate([summary('p1'), chat()], 'Bash')).toBe(2)
    expect(gate([chat('p0'), summary('p1')], 'Bash')).toBe(2)
    expect(gate([summary('p0'), typed('fix it')], 'Bash')).toBe(0)
  })
  test('quoting the tag in your own prompt does not lock you out', () => {
    expect(gate([typed(`why did ${tag()} fail?`)], 'Bash')).toBe(0)
  })
  test('no session file: closed in the live agent, open where you repair it', () => {
    expect(gate(null, 'Bash')).toBe(2)
    expect(gate(null, 'Bash', {}, { AGENT_LIVE: '' })).toBe(0)
  })
  test('reading: only the knowledge and the inbox', () => {
    const root = project()
    const outside = project()
    mkdirSync(join(root, 'inbox'))
    mkdirSync(join(root, 'memory'))
    writeFileSync(join(root, 'memory/notes.json'), '{}')
    symlinkSync(join(outside, 'knowledge/book'), join(root, 'knowledge/posts/linked'))
    const g = (tool: string, input: object) => gate([chat()], tool, input, {}, root)
    expect(g('Read', { file_path: join(root, 'knowledge/book/ch1.md') })).toBe(0)
    expect(g('Read', { file_path: 'knowledge/book/ch1.md' })).toBe(0)
    expect(g('Read', { file_path: join(root, 'knowledge/posts/linked/ch1.md') })).toBe(0)
    expect(g('Read', { file_path: join(root, 'inbox/m1_1_a.pdf') })).toBe(0)
    expect(g('Grep', { pattern: 'days', path: 'knowledge/book' })).toBe(0)
    // files people sent: only those of this turn (m1), and never a search through all of them
    expect(g('Read', { file_path: join(root, 'inbox/converted/m1_1_a-0f0f.pdf') })).toBe(0)
    expect(g('Read', { file_path: join(root, 'inbox/m0_1_cv.pdf') })).toBe(2)
    expect(g('Read', { file_path: join(root, 'inbox/m11_1_cv.pdf') })).toBe(2)
    expect(g('Grep', { pattern: 'salary', path: 'inbox' })).toBe(2)
    expect(g('Glob', { pattern: '*', path: join(root, 'inbox') })).toBe(2)
    expect(g('Read', { file_path: join(root, 'agent.config.json') })).toBe(2)
    expect(g('Read', { file_path: join(root, 'memory/notes.json') })).toBe(2)
    expect(g('Read', { file_path: join(root, 'knowledge/book/../../agent.config.json') })).toBe(2)
    expect(g('Read', { file_path: '/etc/hosts' })).toBe(2)
    expect(g('Grep', { pattern: 'token' })).toBe(2)
    expect(g('Glob', { pattern: '../../**', path: 'knowledge/book' })).toBe(2)
    expect(g('Glob', { pattern: '/etc/*', path: 'knowledge/book' })).toBe(2)
    expect(g('Glob', { pattern: '{*.md,/etc/*}', path: 'knowledge/book' })).toBe(2)
    expect(g('Grep', { pattern: 'x', glob: '{a,~/.ssh/*}', path: 'knowledge/book' })).toBe(2)
    expect(g('Glob', { pattern: '**/*.{md,txt}', path: 'knowledge/book' })).toBe(0)
  })
  test('without a config everything stays closed', () => {
    const root = project()
    writeFileSync(join(root, 'agent.config.json'), 'broken')
    expect(gate([chat()], 'Read', { file_path: 'knowledge/book/ch1.md' }, {}, root)).toBe(2)
  })
})

describe('reply check', () => {
  const check = (...rows: object[]) => run('reply-check.py', rows, {})
  test('an answer that was only written, not sent, is sent back once', () => {
    expect(check(chat(), says('The fee is 4.17.')).code).toBe(2)
    expect(run('reply-check.py', [chat(), says('x')], { stop_hook_active: true }).code).toBe(0)
  })
  test('a sent answer or a reaction is fine', () => {
    expect(check(chat(), uses('mcp__agent__reply', { message_id: 'm1' }), result()).code).toBe(0)
    expect(check(chat(), uses('mcp__agent__react', { message_id: 'm1' }), result()).code).toBe(0)
  })
  test('a refused answer is no answer', () => {
    expect(check(chat(), uses('mcp__agent__reply', { message_id: 'm1' }), result('c1', true)).err).toContain('last try failed')
  })
  test('a second message in the same turn needs its own answer', () => {
    expect(check(chat(), uses('mcp__agent__reply', { message_id: 'm1' }), result(), queued(tag('m2'))).err).toContain('m2')
  })
  test('listening in: silence is allowed when it is said', () => {
    const ambient = chat('p1', tag('m1', 'ambient="true"'))
    expect(check(ambient, says('Staying quiet')).code).toBe(0)
    expect(check(ambient, says('Socks are great.')).code).toBe(2)
    expect(check(chat(), says('Staying quiet')).code).toBe(2) // not when somebody wrote to you
  })
  test('your own turns are left alone', () => {
    expect(check(typed('hi'), says('hello')).code).toBe(0)
  })
})
