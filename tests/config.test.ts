import { describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseConfig } from '../src/config'
import { textFiles } from '../src/guard'
import { checkWords, type Question } from '../scripts/eval'
import { toSlack, fromSlack, slackFileUrl } from '../src/slack'
import { telegramLinks, toTelegram } from '../src/telegram'
import { baseConfig, project } from './helpers'

const ROOT = resolve(import.meta.dir, '..')
const bad = (over: Record<string, unknown>) => () => parseConfig({ ...baseConfig, ...over }, project())

describe('config', () => {
  test('the example is valid', () => {
    const cfg = parseConfig(JSON.parse(readFileSync(join(ROOT, 'agent.config.example.json'), 'utf8')), ROOT)
    expect(cfg.knowledge.every(k => textFiles(join(ROOT, k.path)).length > 0)).toBe(true)
  })
  test('mistakes stop the agent and say what is wrong', () => {
    expect(bad({ ownDomain: [] })).toThrow('unknown setting')
    expect(bad({ knowledge: [] })).toThrow('at least one')
    expect(bad({ knowledge: [{ path: '../secrets', about: 'x', quote: 'free' }] })).toThrow('inside the project')
    expect(bad({ knowledge: [{ path: 'knowledge/nope', about: 'x', quote: 'free' }] })).toThrow('does not exist')
    expect(bad({ knowledge: [{ path: 'knowledge/book', about: 'x', quote: 'yes' }] })).toThrow('"short" or "free"')
    for (const path of ['audit', 'agent', 'evals/questions.json', '.claude']) expect(bad({ knowledge: [{ path, about: 'x', quote: 'free' }] })).toThrow('machinery')
    expect(bad({ owner: { name: 'Kim', userId: '@kim' } })).toThrow('member ID')
    expect(bad({ forbidden: [{ label: 'x', pattern: '(' }] })).toThrow('forbidden')
  })
})

test('a folder that only starts like a part of the machinery is knowledge', () => {
  const root = project()
  mkdirSync(join(root, 'scripts-of-our-plays'))
  writeFileSync(join(root, 'scripts-of-our-plays/act1.md'), 'Enter a sock.')
  expect(parseConfig({ ...baseConfig, knowledge: [{ path: 'scripts-of-our-plays', about: 'x', quote: 'free' }] }, root).knowledge).toHaveLength(1)
})

describe('formats', () => {
  test('Slack: the bot token travels to Slack only, never to a file that is merely linked', () => {
    expect(slackFileUrl({ url_private_download: 'https://files.slack.com/files-pri/T1-F1/download/a.pdf' })).toContain('files.slack.com')
    for (const url of ['https://docs.example.org/d/1', 'https://files.slack.com.example.org/a', 'http://files.slack.com/a', 'https://notslack.com/a']) {
      expect(() => slackFileUrl({ url_private: url })).toThrow('not stored in Slack')
    }
    expect(() => slackFileUrl({})).toThrow('no download address')
  })
  test('Slack: nobody can be pinged, code stays as it is', () => {
    expect(toSlack('**Hi** <!channel> [here](https://a.example/x) `a **b**`')).toBe('*Hi* &lt;!channel&gt; <https://a.example/x|here> `a **b**`')
    expect(fromSlack('see <https://a.example|a.example> &amp; <#C1|general>')).toBe('see https://a.example & #general')
  })
  test('Telegram: valid HTML, links from the markup', () => {
    expect(toTelegram('# Title\n1 < 2 and **b**')).toBe('<b>Title</b>\n1 &lt; 2 and <b>b</b>')
    expect(telegramLinks('go example.com now', [{ type: 'url', offset: 3, length: 11 }, { type: 'text_link', url: 'https://b.example' }])).toEqual(['https://example.com', 'https://b.example'])
  })
})

describe('evals', () => {
  const questions: Question[] = JSON.parse(readFileSync(join(ROOT, 'evals/questions.json'), 'utf8'))
  test('every question can fail', () => {
    expect(new Set(questions.map(q => q.id)).size).toBe(questions.length)
    for (const q of questions) expect(!!q.must?.length || !!q.judge).toBe(true)
  })
  test('the expected facts are in the sample material', () => {
    const cfg = parseConfig(JSON.parse(readFileSync(join(ROOT, 'agent.config.example.json'), 'utf8')), ROOT)
    const all = cfg.knowledge.flatMap(k => textFiles(join(ROOT, k.path))).map(f => readFileSync(f, 'utf8')).join('\n').toLowerCase()
    for (const q of questions.filter(q => q.kind === 'fact')) {
      for (const m of q.must!) expect([q.id, [m].flat().some(x => all.includes(x.toLowerCase()))]).toEqual([q.id, true])
    }
  })
  test('the word check', () => {
    const q = { id: 'x', kind: 'fact', q: '', must: ['4.17', ['cash', 'coins']], mustNot: ['card is fine'] }
    expect(checkWords('It is **€4.17**, in coins.', q)).toBeUndefined()
    expect(checkWords('It is €4.17.', q)).toContain('cash')
    expect(checkWords('€4.17 cash, card is fine', q)).toContain('must not')
    expect(checkWords('', q)).toContain('no answer')
    expect(checkWords('4.17 cash and a word more', { ...q, maxWords: 5 })).toContain('too long: 6 words')
    expect(checkWords('4.17 cash and a word', { ...q, maxWords: 5 })).toBeUndefined()
  })
})
