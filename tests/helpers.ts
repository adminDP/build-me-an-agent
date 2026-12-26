import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AccessList } from '../src/access'
import { Channel } from '../src/channel'
import { parseConfig } from '../src/config'
import type { Inbound, Platform } from '../src/platform'
import { Store } from '../src/store'

export const OWNER = 'U0OWNER01'
export const HANDBOOK = 'The rest period lasts exactly twenty-one days and not a single day less, because experience shows that a great many socks come back on their own during this time, most of them inside a duvet cover, some of them in a sleeve, and one of them, famously, in a cake. '.repeat(3)

export const POST = 'This year three hundred and eighteen single gloves came to the winter party, and ninety-four couples were matched before the band stopped at half past nine, which is the kind of number that makes a small office very proud. '.repeat(3)

export const baseConfig = {
  name: 'Tester', platform: 'slack', owner: { name: 'Kim', userId: OWNER },
  knowledge: [
    { path: 'knowledge/book', about: 'the book', quote: 'short' },
    { path: 'knowledge/posts', about: 'the posts', quote: 'free' },
  ],
  ownDomains: ['example-shop.com'],
}

/** A project folder in a temp directory. */
export function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'agent-test-'))
  mkdirSync(join(root, 'knowledge/book'), { recursive: true })
  mkdirSync(join(root, 'knowledge/posts'), { recursive: true })
  writeFileSync(join(root, 'knowledge/book/ch1.md'), HANDBOOK)
  writeFileSync(join(root, 'knowledge/posts/p1.md'), POST)
  writeFileSync(join(root, 'agent.config.json'), JSON.stringify(baseConfig))
  return root
}

export function rig(over: Record<string, unknown> = {}) {
  const root = project()
  const cfg = parseConfig({ ...baseConfig, ...over }, root)
  const sent: Array<{ chat: string; thread?: string; text: string }> = []
  const edits: string[] = []
  const heard: Array<{ content: string; meta: Record<string, string> }> = []
  let n = 0
  const platform: Platform = {
    name: 'slack', maxChars: 3500,
    async start() {},
    async send(chat, thread, text) { sent.push({ chat, thread, text }); return { id: `s${++n}` } },
    async edit(_c, _i, text) { edits.push(text) },
    async react() {}, async typing() {},
    async download() { return Buffer.from('hello') },
    async privateChat(u) { return `dm-${u}` },
    profileUrl: () => undefined,
  }
  const access = new AccessList(join(root, 'state'))
  const store = new Store(root)
  const channel = new Channel({ cfg, root, platform, access, store, notify: (content, meta) => { heard.push({ content, meta }) } })
  let id = 0
  const say = async (m: Partial<Inbound> = {}) => {
    await channel.inbound({ id: `t${++id}`, chat: 'D1', isDM: true, mentioned: false, userId: OWNER, userName: 'Kim', text: 'hello', links: [], files: [], ...m })
    return heard.at(-1)?.meta.message_id ?? ''
  }
  const reply = (message_id: string, text: string, owner_note: string | undefined = 'Sam asked, I answered.') => channel.call('reply', { message_id, text, owner_note })
  return { root, cfg, sent, edits, heard, access, store, channel, say, reply }
}
