/**
 * bun run doctor: is everything in place? Reads, changes nothing, prints no secrets.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { AccessList } from '../src/access'
import { loadConfig, stateDir, type AgentConfig } from '../src/config'
import { TEXT_FILE, textFiles } from '../src/guard'
import { loadTokens } from '../src/tokens'

export type Check = { level: 'ok' | 'warn' | 'error'; text: string }

/** Files in a source that the agent cannot search. */
function otherFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return TEXT_FILE.test(path) ? [] : [path]
  return readdirSync(path, { recursive: true }).map(String)
    .filter(f => !/(^|\/)(\.|node_modules\/)/.test(f) && !TEXT_FILE.test(f) && existsSync(join(path, f)) && statSync(join(path, f)).isFile())
}

export function check(root: string): Check[] {
  const out: Check[] = []
  const ok = (text: string) => out.push({ level: 'ok', text })
  const warn = (text: string) => out.push({ level: 'warn', text })
  const error = (text: string) => out.push({ level: 'error', text })

  let cfg: AgentConfig
  try { cfg = loadConfig(root) } catch (e: any) { error(e.message); return out }
  ok(`${cfg.name} on ${cfg.platform}`)

  for (const k of cfg.knowledge) {
    const path = join(root, k.path)
    const files = textFiles(path)
    const chars = files.reduce((n, f) => n + readFileSync(f, 'utf8').length, 0)
    if (!files.length) error(`knowledge "${k.path}" holds no text the agent can search`)
    else ok(`knowledge "${k.path}": ${files.length} file(s), ${Math.ceil(chars / 1000)}k characters, quote: ${k.quote}`)
    const other = otherFiles(path)
    if (other.length) warn(`knowledge "${k.path}": ${other.length} file(s) the agent cannot search, e.g. ${other[0]}. Turn them into Markdown.`)
  }

  const dir = stateDir(cfg)
  try { loadTokens(cfg.platform, dir); ok(`tokens found in ${dir}`) } catch (e: any) { error(e.message) }
  if (!cfg.owner.userId) warn('owner.userId is empty: setup mode. Start the agent and write to it privately, it tells you your ID.')
  try {
    const a = new AccessList(dir).load()
    if (a.everyone) warn(cfg.platform === 'telegram' ? 'open to everybody who finds the bot on Telegram' : 'open to everybody in the workspace')
    else ok(`${a.allow.length} person(s) allowed besides you, ${Object.keys(a.pending).length} waiting with a code`)
  } catch (e: any) { error(`the allowlist cannot be read: ${e.message}`) }

  for (const tool of ['claude', 'bun', 'python3']) if (!Bun.which(tool)) error(`${tool} is not installed`)
  if (cfg.extraChannelTools.length) warn(`strangers can make the agent use: ${cfg.extraChannelTools.join(', ')}`)
  return out
}

if (import.meta.main) {
  const checks = check(resolve(import.meta.dir, '..'))
  for (const c of checks) console.log(`${{ ok: '✓', warn: '!', error: '✘' }[c.level]} ${c.text}`)
  process.exit(checks.some(c => c.level === 'error') ? 1 : 0)
}
