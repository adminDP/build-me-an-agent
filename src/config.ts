/**
 * agent.config.json: everything that makes this copy YOUR agent.
 *
 * Read by the server and the scripts (here) and by the turn gate hook (.claude/hooks/turn-gate.py).
 * A missing or broken config stops the agent. It never falls back to defaults,
 * because a guard running on guessed settings is worse than no agent at all.
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

/** One place the agent answers from. */
export type Source = {
  /** A file or folder inside the project. To use a folder from elsewhere, link it in: ln -s ~/notes knowledge/notes */
  path: string
  /** What it is and when to use it. The agent reads this line. */
  about: string
  /** "short": explain in your own words, short quotes only (a book). "free": may be copied (your public posts). */
  quote: 'short' | 'free'
}

export const LENGTHS = ['very short', 'short', 'medium', 'detailed'] as const
export type Length = (typeof LENGTHS)[number]

/** How the agent should be with people. Written by the tuning (src/tuning.ts), and you may edit it by hand. */
export type Preferences = {
  length: Length
  /** Your other wishes, one short sentence each: "No lists", "Say du to people who write German". */
  wishes: string[]
}
export const MAX_WISHES = 10
export const MAX_WISH = 200

export type AgentConfig = {
  /** The agent's name, as people see it. */
  name: string
  platform: 'slack' | 'telegram'
  /** The human who runs the agent. Leave userId empty on the first start (setup mode). */
  owner: { name: string; userId: string }
  /** What the agent knows, most important source first. */
  knowledge: Source[]
  /** Longest stretch it may copy word for word from a source marked "quote": "short". */
  maxQuoteChars: number
  /** Sites the agent may always link to. Any other link must come from the person it talks to. */
  ownDomains: string[]
  /** Email addresses it may give out. Every other address is refused. */
  allowEmails: string[]
  /** Your own rules: a message matching one of these patterns is not sent. */
  forbidden: Array<{ label: string; pattern: string }>
  /** Send the owner a short note about every answer. */
  ownerNotes: boolean
  /** Messages one person may send per hour. You pay for every one of them. */
  messagesPerHour: number
  /** Days to keep the message log and received files. */
  retentionDays: number
  /** Built-in tools to open on a channel turn besides reading the knowledge, e.g. ["WebSearch"]. */
  extraChannelTools: string[]
  timezone: string
  /** Missing until the first tuning. */
  preferences?: Preferences
}

const DEFAULTS = {
  maxQuoteChars: 220,
  ownDomains: [] as string[],
  allowEmails: [] as string[],
  forbidden: [] as AgentConfig['forbidden'],
  ownerNotes: true,
  messagesPerHour: 30,
  retentionDays: 90,
  extraChannelTools: [] as string[],
  timezone: 'UTC',
}

export class ConfigError extends Error {}

const strings = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === 'string')

/** Check a parsed config. Throws ConfigError with a message that says what to fix. */
export function parseConfig(raw: any, root: string): AgentConfig {
  const bad = (msg: string): never => { throw new ConfigError(`agent.config.json: ${msg}`) }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('must be a JSON object')
  const c = { ...DEFAULTS, ...raw } as AgentConfig

  const known = new Set(['$comment', 'name', 'platform', 'owner', 'knowledge', 'preferences', 'answers', ...Object.keys(DEFAULTS)])
  // A typo such as "ownDomain" would silently switch a rule off, so it is an error.
  for (const k of Object.keys(raw)) if (!known.has(k)) bad(`unknown setting "${k}"`)

  if (typeof c.name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u.test(c.name)) bad('"name" must be 1-40 letters, digits or spaces')
  if (c.platform !== 'slack' && c.platform !== 'telegram') bad('"platform" must be "slack" or "telegram"')
  if (!c.owner || typeof c.owner.name !== 'string' || !c.owner.name.trim()) bad('"owner.name" is missing')
  if (typeof c.owner.userId !== 'string') bad('"owner.userId" must be a string (leave it "" on the first start)')
  const idShape = c.platform === 'slack' ? /^[UW][A-Z0-9]{6,}$/ : /^\d{4,}$/
  if (c.owner.userId && !idShape.test(c.owner.userId)) {
    bad(c.platform === 'slack' ? '"owner.userId" must be a Slack member ID (U...), not a name' : '"owner.userId" must be a numeric Telegram user ID, not a @name')
  }
  for (const k of ['ownDomains', 'allowEmails', 'extraChannelTools'] as const) if (!strings(c[k])) bad(`"${k}" must be a list of strings`)
  for (const d of c.ownDomains) if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(d)) bad(`"ownDomains": write "${d}" as a bare lowercase domain, e.g. "example.com"`)
  for (const k of ['maxQuoteChars', 'messagesPerHour', 'retentionDays'] as const) {
    if (!Number.isInteger(c[k]) || c[k] < 0) bad(`"${k}" must be a whole number, 0 or more`)
  }
  if (c.maxQuoteChars < 80) bad('"maxQuoteChars" under 80 would refuse ordinary sentences')
  if (c.messagesPerHour === 0) bad('"messagesPerHour" must be at least 1')
  if (typeof c.ownerNotes !== 'boolean') bad('"ownerNotes" must be true or false')
  if (!Array.isArray(c.forbidden)) bad('"forbidden" must be a list')
  for (const f of c.forbidden) {
    if (!f || typeof f.label !== 'string' || typeof f.pattern !== 'string' || !f.pattern) bad('every "forbidden" rule needs a "label" and a "pattern"')
    try { new RegExp(f.pattern, 'iu') } catch (e: any) { bad(`"forbidden" rule "${f.label}": ${e.message}`) }
  }
  try { new Date().toLocaleString('en-US', { timeZone: c.timezone }) } catch { bad(`unknown "timezone" "${c.timezone}"`) }

  // "answers" was the first name of this setting.
  const old = c as { answers?: Preferences }
  if (old.answers !== undefined) { c.preferences ??= old.answers; delete old.answers }
  if (c.preferences !== undefined) {
    const a = c.preferences as any
    if (!a || typeof a !== 'object' || Array.isArray(a)) bad('"preferences" must look like { "length": "short", "wishes": [] }')
    for (const k of Object.keys(a)) if (k !== 'length' && k !== 'wishes') bad(`"preferences": unknown setting "${k}"`)
    if (!LENGTHS.includes(a.length)) bad(`"preferences.length" must be one of: ${LENGTHS.join(', ')}`)
    const wishes = a.wishes ?? []
    if (!strings(wishes) || wishes.some((w: string) => !w.trim())) bad('"preferences.wishes" must be a list of short sentences')
    if (wishes.length > MAX_WISHES || wishes.some((w: string) => w.length > MAX_WISH)) bad(`"preferences.wishes": at most ${MAX_WISHES} wishes of ${MAX_WISH} characters each`)
    c.preferences = { length: a.length, wishes: [...wishes] }
  }

  if (!Array.isArray(c.knowledge) || !c.knowledge.length) bad('"knowledge" needs at least one source')
  for (const k of c.knowledge) {
    if (!k || typeof k.path !== 'string' || typeof k.about !== 'string' || !k.about.trim()) bad('every "knowledge" source needs a "path" and an "about" line')
    if (k.quote !== 'short' && k.quote !== 'free') bad(`knowledge "${k.path}": "quote" must be "short" or "free"`)
    const rel = relative(root, resolve(root, k.path))
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) bad(`knowledge "${k.path}" must be inside the project. Link outside folders in: ln -s ~/notes knowledge/notes`)
    // By its first folder, so that "scripts-of-our-plays" is fine and "scripts" is not.
    if (/^(\.[^/]*|src|scripts|tests|agent|evals|audit|memory|inbox|node_modules)(\/|$)/.test(rel)) bad(`knowledge "${k.path}" is part of the machinery, not knowledge`)
    // A missing source must not pass silently: the copy check would have nothing to compare with.
    if (!existsSync(resolve(root, rel))) bad(`knowledge "${k.path}" does not exist`)
  }
  c.knowledge = c.knowledge.map((k: Source) => ({ ...k }))
  return c
}

export function loadConfig(root: string): AgentConfig {
  const file = join(root, 'agent.config.json')
  if (!existsSync(file)) throw new ConfigError('agent.config.json is missing. Copy agent.config.example.json to agent.config.json and fill it in.')
  let raw: unknown
  try { raw = JSON.parse(readFileSync(file, 'utf8')) } catch (e: any) { throw new ConfigError(`agent.config.json is not valid JSON: ${e.message}`) }
  return parseConfig(raw, root)
}

export const slug = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'agent'

/**
 * Tokens and the allowlist live OUTSIDE the project, so they can never be
 * committed and the agent, which reads files in the project, never meets them.
 */
export function stateDir(cfg: AgentConfig): string {
  return process.env.AGENT_STATE_DIR || join(homedir(), '.build-me-an-agent', slug(cfg.name))
}
