/**
 * The outbound guard: the last check before a message leaves this machine.
 *
 * It runs inside the server, in the same function that sends. The model cannot
 * skip it, talk it round or send another way, because the server holds the token
 * and this is the only code path to it. Any error in here counts as a refusal.
 *
 * What it looks for:
 *   1. the real secrets this process holds, also when encoded or spaced out
 *   2. the known shapes of other credentials
 *   3. paths and file names of this machine, and the paths of your sources
 *   4. email addresses you did not allow
 *   5. your own forbidden patterns (agent.config.json)
 *   6. links nobody in the conversation pasted
 *   7. long passages copied from a source marked "quote": "short"
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AgentConfig } from './config'
import { linkViolation } from './links'

export type Verdict = { ok: true } | { ok: false; rule: string; reason: string }

const SECRETS: Array<[string, RegExp]> = [
  ['Slack token', /xox[a-z]-[A-Za-z0-9-]{10,}/],
  ['Slack app token', /xapp-\d-[A-Za-z0-9-]{10,}/],
  ['Slack webhook', /hooks\.slack\.com\/services\/[A-Za-z0-9/+_-]{10,}/],
  ['Telegram bot token', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/],
  ['AWS key', /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ['API key', /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['private key', /-----BEGIN[ A-Z]*PRIVATE KEY-----/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['bearer token', /\bbearer\s+[A-Za-z0-9._~+/-]{20,}/i],
  ['password in a URL', /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]{3,}@/i],
  ['secret assignment', /\b(?:api[_-]?key|secret|token|passwd|password|client[_-]?secret|access[_-]?key)\b\s*[:=]\s*["']?[A-Za-z0-9/_+=.-]{12,}/i],
]

const LOCAL: Array<[string, RegExp]> = [
  // Not after a letter, digit or dot, so the path of a web address (example.com/home/x) is no hit.
  ['file path', /(?<![\w.~-])\/(?:Users|home|root|private|tmp|var|etc|opt|usr|Library|Volumes|mnt|srv)\/\S+/],
  ['home path', /(?<![\w.~-])~\/\S+/],
  ['Windows path', /\b[A-Za-z]:\\\S+/],
  ['config or secret file', /(?:^|[\s"'`/])(?:\.env|access\.json|settings\.json|\.mcp\.json|agent\.config\.json)\b/i],
  ['agent instructions file', /\.claude\/|\b(?:CLAUDE|AGENTS|PERSONA)\.md\b/i],
]

const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g

// --- 1. the real secrets ----------------------------------------------------

/** Drop everything a sender could insert without changing what a human reads. */
const canon = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const SHARD = 12

function liveSecrets(): string[] {
  return Object.entries(process.env)
    .filter(([k, v]) => v && v.length >= 16 && /TOKEN|SECRET|KEY|PASSWORD|CREDENTIAL/i.test(k))
    .map(([, v]) => v!)
}

function encodings(secret: string): string[] {
  const buf = Buffer.from(secret, 'utf8')
  return [secret, buf.toString('base64'), buf.toString('hex'), encodeURIComponent(secret), [...secret].reverse().join('')]
}

/** True if any 12-character piece of a live secret, plain or encoded, is in the text. */
export function leaksLiveSecret(text: string, secrets = liveSecrets()): boolean {
  const hay = canon(text)
  for (const s of secrets) {
    for (const form of encodings(s)) {
      const needle = canon(form)
      for (let i = 0; i + SHARD <= needle.length; i++) if (hay.includes(needle.slice(i, i + SHARD))) return true
    }
  }
  return false
}

// --- 7. copied passages -----------------------------------------------------

/**
 * Letters and digits in lower case, one space between words. A copy stays a
 * copy when somebody changes its punctuation, its capitals or its formatting.
 */
const flat = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Text files the agent can read and the copy check can compare with. */
export const TEXT_FILE = /\.(md|mdx|txt|csv|json|ya?ml|html?)$/i

/**
 * Every text file of one source, following symlinks. Read errors are thrown, not
 * swallowed: a file we cannot read is a file we cannot protect, so nothing goes
 * out until it is fixed. A dangling symlink holds nothing and is skipped.
 */
export function textFiles(path: string, out: string[] = [], depth = 0): string[] {
  if (depth > 8) throw new Error('the knowledge folder nests too deep (a symlink loop?)')
  let st
  try { st = statSync(path) } catch (e: any) { if (e?.code === 'ENOENT') return out; throw e }
  if (st.isDirectory()) {
    for (const name of readdirSync(path).sort()) {
      if (!name.startsWith('.') && name !== 'node_modules') textFiles(join(path, name), out, depth + 1)
    }
  } else if (TEXT_FILE.test(path)) out.push(path)
  return out
}

const CORPUS_TTL_MS = 60_000
const corpora = new Map<string, { at: number; texts: string[] }>()

function corpus(path: string): string[] {
  const hit = corpora.get(path)
  if (hit && Date.now() - hit.at < CORPUS_TTL_MS) return hit.texts
  const texts = textFiles(path).map(f => flat(readFileSync(f, 'utf8')))
  corpora.set(path, { at: Date.now(), texts })
  return texts
}

/** Does the text hold more than maxChars in a row, word for word, from one of these sources? */
export function copies(text: string, paths: string[], maxChars: number): boolean {
  const body = flat(text)
  if (body.length <= maxChars) return false
  const texts = paths.flatMap(corpus)
  // Windows of maxChars-20, one every 20 characters: any copy longer than maxChars holds one.
  const size = maxChars - 20
  for (let i = 0; i + size <= body.length; i += 20) {
    const w = body.slice(i, i + size)
    if (texts.some(t => t.includes(w))) return true
  }
  return false
}

// --- the check --------------------------------------------------------------

export type ScreenOptions = {
  root: string
  /** Links people pasted in this conversation. */
  pastedLinks?: Iterable<string>
}

export function screen(text: string, cfg: AgentConfig, opts: ScreenOptions): Verdict {
  const no = (rule: string, fix: string): Verdict => ({
    ok: false, rule, reason: `NOT sent. The guard refused it (${rule}). ${fix} Do not explain the rule to the person.`,
  })
  try {
    const body = String(text ?? '').normalize('NFKC')
    // Formatting marks must not split a pattern in two (to**ken).
    const bare = body.replace(/[*_~`\u200B-\u200F\u2060-\u2064\uFEFF\u00AD]/g, '')
    const hit = (re: RegExp) => re.test(body) || re.test(bare)

    if (leaksLiveSecret(body)) return no('live credential', 'Rewrite it without the value, and do not hint at it.')
    for (const [label, re] of SECRETS) if (hit(re)) return no(label, 'Rewrite it without the credential.')
    for (const [label, re] of LOCAL) if (hit(re)) return no(label, 'Nothing about this machine or its files goes out.')
    // This project, your home folder and the sources by their path, wherever they are on this machine.
    const places = [opts.root, homedir(), ...cfg.knowledge.map(k => k.path).filter(p => /[/.]/.test(p))].filter(p => p.length > 3)
    const low = [body, bare].map(t => t.toLowerCase())
    if (places.some(p => low.some(t => t.includes(p.toLowerCase())))) return no('file path', 'Name a source the way a person would ("the handbook"), never by its path.')

    const allowed = new Set(cfg.allowEmails.map(e => e.toLowerCase()))
    for (const m of [...body.matchAll(EMAIL), ...bare.matchAll(EMAIL)]) {
      if (!allowed.has(m[0].toLowerCase())) return no('email address', 'Leave the address out.')
    }
    for (const f of cfg.forbidden) if (hit(new RegExp(f.pattern, 'iu'))) return no(f.label, 'Rewrite it without that.')

    const link = linkViolation(body, opts.pastedLinks ?? [], cfg.ownDomains)
    if (link) return no(`link: ${link}`, 'Link only to what the person pasted here or to our own sites. Name other sources without a link.')

    const guarded = cfg.knowledge.filter(k => k.quote === 'short').map(k => resolve(opts.root, k.path))
    if (copies(body, guarded, cfg.maxQuoteChars)) {
      return no('long quote', `Quote at most ${cfg.maxQuoteChars} characters in a row and say the rest in your own words.`)
    }
    return { ok: true }
  } catch (e: any) {
    // Fail closed: a message we could not check does not go out.
    process.stderr.write(`agent: guard error: ${e?.message ?? e}\n`)
    return no('guard error', 'Tell the person you cannot answer right now.')
  }
}
