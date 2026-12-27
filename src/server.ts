#!/usr/bin/env bun
/**
 * The channel server. Claude Code starts it (see .mcp.json) and talks to it over
 * stdin and stdout. Declaring the capability "claude/channel" is what lets it
 * push chat messages into the running session.
 *
 * It connects to the chat app only in a session started with `bun run start`,
 * which sets AGENT_LIVE=1. In any other session, for instance the one where you change this
 * code, it stays silent and offers no tools.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { AccessList } from './access'
import { Channel, instructions } from './channel'
import { loadConfig, stateDir } from './config'
import { EvalPlatform } from './eval-platform'
import { loadTokens } from './tokens'
import type { Platform } from './platform'
import { Slack } from './slack'
import { Store } from './store'
import { Telegram } from './telegram'

const root = resolve(import.meta.dir, '..')
const say = (s: string) => process.stderr.write(`agent: ${s}\n`)

/** One connection per agent. Two would split the messages between them. */
function takeLock(file: string): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' })
      const free = () => { try { if (readFileSync(file, 'utf8') === String(process.pid)) rmSync(file) } catch {} }
      process.on('exit', free)
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => process.exit(0))
      return true
    } catch {
      const holder = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0
      try { if (holder) { process.kill(holder, 0); return false } } catch {}
      // The holder is gone. Give a starting twin a second to write its number.
      if (existsSync(file) && Date.now() - statSync(file).mtimeMs > 1000) rmSync(file, { force: true })
    }
  }
  return false
}

async function main() {
  if (process.env.AGENT_LIVE !== '1') {
    const idle = new Server({ name: 'agent', version: '1.0.0' }, { capabilities: { tools: {} } })
    idle.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }))
    await idle.connect(new StdioServerTransport())
    return
  }

  const cfg = loadConfig(root)
  const state = stateDir(cfg)
  // scripts/eval.ts asks questions without a chat app: same tools, same guard, a folder instead of Slack.
  const evalDir = process.env.AGENT_EVAL_DIR
  const store = new Store(evalDir || root)
  let platform: Platform
  if (evalDir) platform = new EvalPlatform()
  else {
    const tokens = loadTokens(cfg.platform, state)
    platform = cfg.platform === 'slack' ? new Slack(tokens.bot, tokens.app!) : new Telegram(tokens.bot)
  }

  const mcp = new Server(
    { name: 'agent', version: '1.0.0' },
    { capabilities: { tools: {}, experimental: { 'claude/channel': {} } }, instructions: instructions(cfg) },
  )
  const channel = new Channel({
    cfg, root, platform, store,
    access: new AccessList(state),
    notify: (content, meta) => mcp.notification({ method: 'notifications/claude/channel', params: { content, meta } }),
  })
  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: channel.tools() }))
  mcp.setRequestHandler(CallToolRequestSchema, async req => {
    const r = await channel.call(req.params.name, (req.params.arguments ?? {}) as Record<string, any>)
    return { content: [{ type: 'text' as const, text: r.text }], isError: !r.ok }
  })
  await mcp.connect(new StdioServerTransport())
  mcp.onclose = () => process.exit(0)
  if (evalDir) return

  if (!takeLock(join(state, 'connection.lock'))) {
    say(`another ${cfg.name} is already running on this machine. This one stays offline.`)
    return
  }
  const prune = () => { try { store.prune(cfg.retentionDays) } catch (e: any) { say(`cleaning up failed: ${e?.message ?? e}`) } }
  prune()
  setInterval(prune, 24 * 3600_000).unref()
  if (!cfg.owner.userId) say('setup mode: write to the bot privately to get your user ID.')
  await platform.start(m => channel.inbound(m))
  await channel.offerTuning().catch(e => say(`the offer to tune the answers was not sent: ${e?.data?.error ?? e?.message ?? e}`))
}

main().catch(e => { say(e?.data?.error ?? e?.message ?? String(e)); process.exit(1) })
