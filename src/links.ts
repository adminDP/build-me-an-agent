/**
 * Links, in and out.
 *
 * A link in an answer is a way to get data out: the address itself can carry
 * text, and people click. And a page the agent reads may ask it to "include this
 * link". So an answer may link only to what a person pasted in the same
 * conversation, or to the sites you listed as your own.
 */

/** Decode the three entities Slack escapes in message text. */
export function decodeSlackEntities(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

const TRAILING_PUNCT = /[.,;:!?)\]}>*_'"]+$/

/**
 * Canonical form used for "is this the link they pasted" comparisons:
 * http and https are the same, a leading www. is dropped, default ports are
 * dropped, the fragment is dropped (it never reaches the server), a trailing
 * slash is dropped. Path and query are kept exactly — an added parameter is a
 * different URL. Returns null for anything that is not an http(s) URL.
 */
export function normUrl(raw: string): string | null {
  let s = decodeSlackEntities(String(raw ?? '').trim()).replace(TRAILING_PUNCT, '')
  if (!/^https?:\/\//i.test(s)) return null
  let u: URL
  try { u = new URL(s) } catch { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  let host = u.hostname.toLowerCase()
  if (host.startsWith('www.')) host = host.slice(4)
  if (!host) return null
  const port = u.port && u.port !== '80' && u.port !== '443' ? `:${u.port}` : ''
  const path = u.pathname.replace(/\/+$/, '')
  return `https://${host}${port}${path}${u.search}`
}

/**
 * URLs a person put into a Slack message, from the RAW event text (before any
 * cleaning). Slack wraps every link as <url> or <url|label>, also a bare
 * "example.com/post/x" that somebody typed. Plain http(s) URLs outside angle
 * brackets count too, for clients that do not wrap.
 */
export function extractSlackUrls(rawText: string): string[] {
  const text = String(rawText ?? '')
  const out: string[] = []
  for (const m of text.matchAll(/<(https?:\/\/[^|>\s]+)(?:\|[^>]*)?>/gi)) out.push(decodeSlackEntities(m[1]))
  const rest = text.replace(/<[^>]*>/g, ' ')
  for (const m of rest.matchAll(/https?:\/\/[^\s<>|"'`]+/gi)) out.push(decodeSlackEntities(m[0]).replace(TRAILING_PUNCT, ''))
  return [...new Set(out)]
}

/** Link elements from Slack rich_text blocks (event.blocks). */
export function extractBlockUrls(blocks: unknown): string[] {
  const out: string[] = []
  const walk = (v: any, depth: number) => {
    if (!v || depth > 12) return
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return }
    if (typeof v !== 'object') return
    if (v.type === 'link' && typeof v.url === 'string' && /^https?:\/\//i.test(v.url)) out.push(v.url)
    for (const k of Object.keys(v)) if (typeof v[k] === 'object') walk(v[k], depth + 1)
  }
  walk(blocks, 0)
  return [...new Set(out)]
}

/** A host matches a listed domain itself or any subdomain of it. */
export function isOwnHost(host: string, ownDomains: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  return ownDomains.some(d => h === d || h.endsWith(`.${d}`))
}

// Scheme-less domains Slack turns into links on its own. A fixed TLD list keeps
// ordinary words with a dot (Node.js, e.g.) from counting as links.
const BARE_TLDS =
  'com|org|net|io|ai|co|dev|app|info|biz|me|ly|gg|tv|xyz|site|online|tech|page|link|guide|news|blog|' +
  'eu|de|uk|nl|fr|es|it|ru|ua|us|ca|au|ch|at|be|se|no|dk|fi|pl|cz|br|in|jp|cn|to|sh|so|cc|ws|pro|club|top|live|xxx'
const SCHEME_URL = /[a-z][a-z0-9+.-]*:\/\/[^\s<>|"'`]+/gi
// A bare host counts as a link when its TLD is a common one, or — with ANY
// alphabetic TLD — when a path or query follows (evil.tk/x?d=… is a link), or
// when it is a bare IPv4 address with a path.
const HOST = '(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+'
const REST = `[/?#][^\\s<>|"'\`]*`
const BARE_URL = new RegExp(
  `(?<![A-Za-z0-9_@./:-])(?:${HOST}(?:(?:${BARE_TLDS})(?![A-Za-z0-9_-])(?:${REST})?|[a-z]{2,24}(?=[/?#])${REST})|\\d{1,3}(?:\\.\\d{1,3}){3}(?::\\d+)?${REST})`,
  'gi',
)

/** Every link-like token in outbound text: scheme URLs, then bare domains. */
export function outboundLinks(text: string): string[] {
  const body = decodeSlackEntities(String(text ?? ''))
  const found: string[] = []
  const rest = body.replace(SCHEME_URL, m => { found.push(m); return ' ' })
  for (const m of rest.matchAll(BARE_URL)) found.push(m[0])
  return found
}

/**
 * The outbound link rule. Returns null when every link in `text` is either on
 * one of your own domains or is (after normUrl) one of `pasted`; otherwise a short
 * reason naming the first offending host. `pasted` holds normUrl() forms.
 */
export function linkViolation(text: string, pasted: Iterable<string> = [], ownDomains: string[] = []): string | null {
  const allowed = new Set<string>()
  for (const p of pasted) { const n = normUrl(p); if (n) allowed.add(n) }
  for (let tok of outboundLinks(text)) {
    tok = tok.replace(TRAILING_PUNCT, '').replace(/\\/g, '/')
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(tok)) tok = `https://${tok}`
    if (!/^https?:\/\//i.test(tok)) return `a non-web link (${tok.split(':')[0]}:)`
    let u: URL
    try { u = new URL(tok) } catch { return 'an unparseable link' }
    if (u.username || u.password) return `a link with embedded credentials (${u.hostname})`
    if (isOwnHost(u.hostname, ownDomains)) continue
    const n = normUrl(tok)
    if (n && allowed.has(n)) continue
    return `a link nobody pasted here (${u.hostname})`
  }
  return null
}
