// The whole way: a fake Telegram, the real server process, a real MCP client.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { cpSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { baseConfig, project } from './helpers'

const ROOT = resolve(import.meta.dir, '..')
const TOKEN = ['123456789', 'A'.repeat(35)].join(':')
const calls: Array<{ method: string; body: any }> = []
const inbox: any[] = []
let telegram: ReturnType<typeof Bun.serve>
const clients: Client[] = []

beforeAll(() => {
  telegram = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    async fetch(req) {
      const method = new URL(req.url).pathname.split('/').pop()!
      const body = await req.json().catch(() => ({}))
      if (method === 'getUpdates') { await Bun.sleep(20); return Response.json({ ok: true, result: inbox.splice(0) }) }
      calls.push({ method, body })
      return Response.json({ ok: true, result: method === 'getMe' ? { id: 1, username: 'sock_bot' } : { message_id: calls.length, chat: {} } })
    },
  })
})
afterAll(async () => { for (const c of clients) await c.close(); telegram.stop(true) })

async function start(env: Record<string, string>) {
  const root = project()
  cpSync(join(ROOT, 'src'), join(root, 'src'), { recursive: true })
  symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'))
  writeFileSync(join(root, 'agent.config.json'), JSON.stringify({ ...baseConfig, platform: 'telegram', owner: { name: 'Kim', userId: '1111' } }))
  const state = join(root, 'state')
  mkdirSync(state)
  writeFileSync(join(state, '.env'), `TELEGRAM_BOT_TOKEN=${TOKEN}\n`)
  const heard: any[] = []
  const client = new Client({ name: 'test', version: '1' })
  client.fallbackNotificationHandler = async n => { heard.push(n) }
  await client.connect(new StdioClientTransport({
    command: 'bun', args: ['run', 'src/server.ts'], cwd: root, stderr: 'ignore',
    env: { PATH: process.env.PATH!, HOME: root, AGENT_STATE_DIR: state, TELEGRAM_API_URL: `http://127.0.0.1:${telegram.port}`, ...env },
  }))
  clients.push(client)
  return { client, heard }
}
const until = async (f: () => unknown) => { for (let i = 0; i < 200 && !f(); i++) await Bun.sleep(25); return f() }

test('a message comes in, the answer goes out, a leak does not', async () => {
  const { client, heard } = await start({ AGENT_LIVE: '1' })
  expect(client.getServerCapabilities()?.experimental).toHaveProperty('claude/channel')
  expect(client.getInstructions()).toContain('knowledge/book')

  inbox.push({ update_id: 1, message: { message_id: 7, from: { id: 1111, first_name: 'Kim' }, chat: { id: 1111, type: 'private' }, text: 'Where is my sock?' } })
  await until(() => heard.length)
  expect(heard[0]).toMatchObject({ method: 'notifications/claude/channel', params: { content: 'Where is my sock?', meta: { user: 'Kim', owner: 'true', addressed: 'true' } } })

  const message_id = heard[0].params.meta.message_id
  const leak: any = await client.callTool({ name: 'reply', arguments: { message_id, text: `The token is ${TOKEN}` } })
  expect(leak.isError).toBe(true)
  const good: any = await client.callTool({ name: 'reply', arguments: { message_id, text: 'In the **duvet cover**.' } })
  expect(good.isError).toBe(false)
  const out = calls.filter(c => c.method === 'sendMessage').map(c => c.body)
  expect(out).toHaveLength(2)
  expect(out[0].text).toContain('Ask me a question') // the first start offers to tune the answers
  expect(out[1]).toMatchObject({ chat_id: '1111', text: 'In the <b>duvet cover</b>.' })
}, 20_000)

test('in an ordinary session it stays offline and offers no tools', async () => {
  const before = calls.length
  const { client } = await start({})
  expect((await client.listTools()).tools).toEqual([])
  await Bun.sleep(300)
  expect(calls.length).toBe(before)
}, 20_000)
