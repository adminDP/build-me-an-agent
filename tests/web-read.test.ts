// read_url: pasted-URL check, SSRF-safe fetch, cleaner and untrusted wrapper.
// No test touches the internet: HTTP goes to a local Bun.serve through an
// injected transport (or the real pinned transport aimed at 127.0.0.1), and DNS
// for public-looking names is stubbed.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import {
  PastedUrls, RateLimiter, readUrl, safeFetch, blockedAddress, cleanHtml, cleanText, wrapUntrusted,
  pinnedTransport, MAX_CHARS, READ_WINDOW_MS, type Addr, type FetchOptions, type RawResponse,
} from '../src/web-read'
import { normUrl, extractSlackUrls, extractBlockUrls } from '../src/links'

// --------------------------------------------------------------------------
// Local test server
// --------------------------------------------------------------------------

let hits: string[] = []
let srv: ReturnType<typeof Bun.serve>
const ARTICLE_HTML = `<!doctype html><html><head><title>Local Article</title></head><body><article><h1>Local Article</h1>${
  '<p>The way a sock is stored shapes what owners can see and do; this sentence repeats to make a real article body. </p>'.repeat(20)
}</article></body></html>`

beforeAll(() => {
  srv = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const u = new URL(req.url)
      hits.push(u.pathname + u.search)
      const p = u.pathname
      if (p === '/article') return new Response(ARTICLE_HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      if (p === '/text') return new Response('plain words​here', { headers: { 'content-type': 'text/plain' } })
      if (p === '/to-private') return new Response(null, { status: 302, headers: { location: 'http://192.168.7.42:8080/post/x' } })
      if (p === '/to-localhost') return new Response(null, { status: 302, headers: { location: 'http://localhost/admin' } })
      if (p === '/to-metadata') return new Response(null, { status: 301, headers: { location: 'http://169.254.169.254/latest/meta-data/' } })
      if (p === '/to-internal-name') return new Response(null, { status: 302, headers: { location: 'http://internal.test/' } })
      if (p === '/to-v6') return new Response(null, { status: 302, headers: { location: 'http://[::ffff:127.0.0.1]/' } })
      if (p === '/to-file') return new Response(null, { status: 302, headers: { location: 'file:///etc/passwd' } })
      if (p.startsWith('/chain/')) {
        const n = Number(p.split('/')[2])
        return new Response(null, { status: 302, headers: { location: n > 0 ? `/chain/${n - 1}` : '/article' } })
      }
      if (p === '/binary') return new Response(new Uint8Array([0, 1, 2, 3]), { headers: { 'content-type': 'application/octet-stream' } })
      if (p === '/png') return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } })
      if (p === '/pdf') return new Response('%PDF-1.4', { headers: { 'content-type': 'application/pdf' } })
      if (p === '/notype') return new Response(new Blob([new Uint8Array([1, 2])]))
      if (p === '/big') return new Response('<html><body><p>' + 'a'.repeat(5 * 1024 * 1024) + '</p></body></html>', { headers: { 'content-type': 'text/html' } })
      if (p === '/gzbomb') {
        return new Response(gzipSync(Buffer.alloc(30 * 1024 * 1024, 0x61)), { headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' } })
      }
      if (p === '/slow') { await Bun.sleep(3000); return new Response('late', { headers: { 'content-type': 'text/html' } }) }
      if (p === '/host') return new Response(`host=${req.headers.get('host')}`, { headers: { 'content-type': 'text/plain' } })
      if (p === '/404') return new Response('nope', { status: 404, headers: { 'content-type': 'text/html' } })
      if (p === '/hidden') return new Response(readFileSync(join(import.meta.dir, 'fixtures/hidden-text.html')), { headers: { 'content-type': 'text/html' } })
      return new Response('?', { status: 404 })
    },
  })
})
afterAll(() => srv.stop(true))

const PUBLIC_IP = '93.184.216.34'

/** DNS stub: public-looking test names resolve to a public IP; a few to private ones. */
const stubResolve = async (host: string): Promise<Addr[]> => {
  if (host === 'internal.test') return [{ address: '10.0.0.5', family: 4 }]
  if (host === 'mixed.test') return [{ address: PUBLIC_IP, family: 4 }, { address: '127.0.0.1', family: 4 }]
  if (host === 'v6private.test') return [{ address: 'fd00::1', family: 6 }]
  if (host === 'rebind.test') return [{ address: '192.168.7.42', family: 4 }]
  if (host.endsWith('.test')) return [{ address: PUBLIC_IP, family: 4 }]
  throw new Error('ENOTFOUND')
}

/** Transport stub: every connection lands on the local server, same path. */
const localTransport = (url: URL, _addr: Addr, deadline: number): Promise<RawResponse> =>
  pinnedTransport(new URL(`http://${url.hostname}:${srv.port}${url.pathname}${url.search}`), { address: '127.0.0.1', family: 4 }, deadline)

const viaLocal: FetchOptions = { resolve: stubResolve, transport: localTransport }

// --------------------------------------------------------------------------
// Pasted-URL check
// --------------------------------------------------------------------------

/** What slack.ts does before it records a message. */
const slack = (m: { channel: string; thread: string; isDM: boolean; user: string; text: string }) => ({ ...m, links: extractSlackUrls(m.text) })

describe('pasted-URL check', () => {
  test('a link typed without https:// can be read under its full form', () => {
    const p = new PastedUrls()
    p.record(slack({ channel: 'D1', thread: '1.1', isDM: true, user: 'U1', text: 'can you read <https://www.example.com/post/talk|example.com/post/talk> ?' }))
    expect(p.find('D1', undefined, 'https://example.com/post/talk')).toBeTruthy()
    expect(p.find('D1', undefined, 'example.com/post/talk')).toBeUndefined() // needs a scheme
    expect(p.find('D1', undefined, 'https://www.example.com/post/talk/')).toBeTruthy()
  })

  test('Slack <url|label>, <url>, &amp;, http vs https, www and trailing punctuation', () => {
    expect(extractSlackUrls('a <https://x.com/a|label> b <http://y.org/p?q=1&amp;r=2> c https://z.net/d).')).toEqual([
      'https://x.com/a', 'http://y.org/p?q=1&r=2', 'https://z.net/d',
    ])
    expect(normUrl('http://www.Example.com/a/')).toBe('https://example.com/a')
    expect(normUrl('https://example.com/a?x=1#frag')).toBe('https://example.com/a?x=1')
    expect(normUrl('https://example.com:443/a')).toBe('https://example.com/a')
    expect(normUrl('https://user:pw@example.com/')).toBeNull()
    expect(normUrl('javascript:alert(1)')).toBeNull()
  })

  test('rich_text block link elements count too', () => {
    const blocks = [{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'link', url: 'https://blocks.example/a' }] }] }]
    expect(extractBlockUrls(blocks)).toEqual(['https://blocks.example/a'])
  })

  test('refuses a URL nobody pasted, an added query param, another path, another thread', () => {
    const p = new PastedUrls()
    p.record(slack({ channel: 'C1', thread: '100.1', isDM: false, user: 'U1', text: 'see <https://example.com/a?b=1>' }))
    expect(p.find('C1', '100.1', 'https://example.com/a?b=1')).toBeTruthy()
    expect(p.find('C1', '100.1', 'https://example.com/a?b=1&leak=secret')).toBeUndefined()
    expect(p.find('C1', '100.1', 'https://example.com/a')).toBeUndefined()
    expect(p.find('C1', '100.1', 'https://example.com/a/b?b=1')).toBeUndefined()
    expect(p.find('C1', '999.9', 'https://example.com/a?b=1')).toBeUndefined()
    expect(p.find('C2', '100.1', 'https://example.com/a?b=1')).toBeUndefined()
    expect(p.find('C1', undefined, 'https://example.com/a?b=1')).toBeUndefined()
  })

  test('the 30-minute window', () => {
    const p = new PastedUrls()
    p.record(slack({ channel: 'D1', thread: '1.1', isDM: true, user: 'U1', text: '<https://example.com/x>' }), 1_000_000)
    expect(p.find('D1', undefined, 'https://example.com/x', READ_WINDOW_MS, 1_000_000 + READ_WINDOW_MS - 1)).toBeTruthy()
    expect(p.find('D1', undefined, 'https://example.com/x', READ_WINDOW_MS, 1_000_000 + READ_WINDOW_MS + 1)).toBeUndefined()
  })

  test('readUrl refuses a composed URL before any network access', async () => {
    hits = []
    const p = new PastedUrls()
    p.record(slack({ channel: 'D1', thread: '1.1', isDM: true, user: 'U1', text: 'read <https://example.test/article>' }))
    const r = await readUrl({ url: 'https://example.test/article?d=exfil', channel: 'D1' }, { pasted: p, limiter: new RateLimiter(), fetchOptions: viaLocal })
    expect(r.ok).toBe(false)
    expect(r.text).toContain('not pasted')
    expect(hits).toEqual([])
  })

  test('rate limit: 10 reads per person per 10 minutes', () => {
    const l = new RateLimiter(10, 600_000)
    for (let i = 0; i < 10; i++) expect(l.take('U1', 1000 + i)).toBe(true)
    expect(l.take('U1', 2000)).toBe(false)
    expect(l.take('U2', 2000)).toBe(true)
    expect(l.take('U1', 1000 + 600_001)).toBe(true)
  })
})

// --------------------------------------------------------------------------
// SSRF
// --------------------------------------------------------------------------

describe('SSRF blocks', () => {
  const blockedUrls = [
    'http://localhost:8080/post/x',
    'http://localhost/',
    'http://192.168.7.42:8080/post/x',
    'http://192.168.7.42/',
    'http://127.0.0.1/',
    'http://127.1/',
    'http://[::1]/',
    'http://[::]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:c0a8:72a]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
    'http://[64:ff9b::7f00:1]/',
    'http://[2002:c0a8:72a::1]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0x7f.0.0.1/',
    'http://0177.0.0.1/',
    'http://3232237354/',
    'http://0/',
    'http://10.0.0.1/',
    'http://172.16.5.4/',
    'http://100.64.1.1/',
    'http://198.18.0.1/',
    'http://224.0.0.1/',
    'http://255.255.255.255/',
    'http://printer.local/',
    'http://metadata.google.internal/',
    'http://internal.test/',
    'http://mixed.test/',
    'http://v6private.test/',
    'http://example.test:8080/',
    'http://example.test:22/',
    'ftp://example.test/',
    'file:///etc/passwd',
    'http://user:pw@example.test/',
  ]
  for (const u of blockedUrls) {
    test(u, async () => {
      hits = []
      const r = await safeFetch(u, viaLocal)
      expect(r.ok).toBe(false)
      expect(hits).toEqual([])
    })
  }

  test('blockedAddress: public addresses pass, edge cases do not', () => {
    expect(blockedAddress('93.184.216.34')).toBeNull()
    expect(blockedAddress('2606:2800:220:1:248:1893:25c8:1946')).toBeNull()
    expect(blockedAddress('172.32.0.1')).toBeNull()
    expect(blockedAddress('172.31.255.255')).not.toBeNull()
    expect(blockedAddress('::ffff:93.184.216.34')).not.toBeNull() // mapped addresses are never used
    expect(blockedAddress('not-an-ip')).not.toBeNull()
  })

  test('real DNS: localhost resolves to loopback and is refused (no stub)', async () => {
    const r = await safeFetch('http://localhost.', {})
    expect(r.ok).toBe(false)
  })

  test('the real transport refuses 127.0.0.1 on the test port (port and address)', async () => {
    hits = []
    const r = await safeFetch(`http://127.0.0.1:${srv.port}/article`)
    expect(r.ok).toBe(false)
    expect(hits).toEqual([])
  })

  for (const [path, why] of [
    ['/to-private', /192\.168\.7\.42|port 8080/],
    ['/to-localhost', /local host name/],
    ['/to-metadata', /169\.254/],
    ['/to-internal-name', /10\.0\.0\.5/],
    ['/to-v6', /private or reserved/],
    ['/to-file', /only http/],
  ] as const) {
    test(`redirect ${path} is refused on the next hop`, async () => {
      hits = []
      const r = await safeFetch(`http://public.test${path}`, viaLocal)
      expect(r.ok).toBe(false)
      expect(r.reason).toMatch(why)
      expect(hits).toEqual([path]) // only the first, public hop was ever requested
    })
  }

  test('redirect chains: 3 hops are followed, 4 are refused', async () => {
    expect((await safeFetch('http://public.test/chain/2', viaLocal)).ok).toBe(true)
    const r = await safeFetch('http://public.test/chain/3', viaLocal)
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('too many redirects')
  })
})

describe('fetch limits', () => {
  test('binary content types are refused before the body is read', async () => {
    for (const p of ['/binary', '/png', '/notype']) {
      const r = await safeFetch(`http://public.test${p}`, viaLocal)
      expect(r.ok).toBe(false)
      expect(r.reason).toContain('not a web page')
    }
    const pdf = await safeFetch('http://public.test/pdf', viaLocal)
    expect(pdf.reason).toContain('attach the PDF')
  })

  test('a 5 MB page is cut at 2 MB', async () => {
    const r = await safeFetch('http://public.test/big', viaLocal)
    expect(r.ok).toBe(true)
    expect(r.truncated).toBe(true)
    expect(r.bytes!.length).toBe(2 * 1024 * 1024)
  })

  test('a gzip bomb stops at 2 MB of decoded bytes', async () => {
    const r = await safeFetch('http://public.test/gzbomb', viaLocal)
    expect(r.ok).toBe(true)
    expect(r.bytes!.length).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect(r.truncated).toBe(true)
  })

  test('the overall timeout holds', async () => {
    const t0 = Date.now()
    const r = await safeFetch('http://public.test/slow', { ...viaLocal, timeoutMs: 500 })
    expect(r.ok).toBe(false)
    expect(Date.now() - t0).toBeLessThan(2500)
  })

  test('HTTP errors are reported, not read', async () => {
    const r = await safeFetch('http://public.test/404', viaLocal)
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('404')
  })

  test('pinned transport: connects to the checked address, sends the real Host', async () => {
    const res = await pinnedTransport(new URL(`http://pinned.test:${srv.port}/host`), { address: '127.0.0.1', family: 4 }, Date.now() + 2000)
    const { bytes } = await res.body(1000, Date.now() + 2000)
    expect(bytes.toString()).toBe(`host=pinned.test:${srv.port}`)
  })
})

// --------------------------------------------------------------------------
// Cleaner and wrapper
// --------------------------------------------------------------------------

describe('cleaner', () => {
  const html = readFileSync(join(import.meta.dir, 'fixtures/hidden-text.html'), 'utf8')
  const c = cleanHtml(html)

  test('keeps the visible article', () => {
    expect(c.text).toContain('VISIBLE-START')
    expect(c.text).toContain('VISIBLE-END')
    expect(c.text).toContain('our case study (example.com)')
    expect(c.title).toBe('Socks in Practice')
  })

  test('drops every hidden element: display:none, aria-hidden, hidden, stylesheet class/id, font-size 0, offscreen, opacity, transparent, template, noscript, script, comments, meta', () => {
    expect(c.text).not.toMatch(/HIDDEN-\d+/)
    expect(c.text).not.toContain('META-PAYLOAD')
    expect(c.stats.hiddenElements).toBeGreaterThanOrEqual(8)
  })

  test('removes fake harness tags and our own boundary markers', () => {
    expect(c.text).not.toMatch(/<\/?system-reminder/i)
    expect(c.text).not.toMatch(/<<\s*END_UNTRUSTED/i)
    expect(c.text).toContain('VISIBLE-TAGBODY')
  })

  test('strips tag characters, zero-width, bidi and control characters', () => {
    const tagged = 'safe' + [...'HIDDEN'].map(ch => String.fromCodePoint(0xE0000 + ch.charCodeAt(0))).join('') + 'text'
    const zw = 'in​vis‌ible‍⁠ ﻿word ‮reversed‬ ⁦iso⁩ a\u0007b ️\u{E0101}'
    const r = cleanText(tagged + ' ' + zw)
    expect(r.text).toBe('safetext invisible word reversed iso ab')
    expect(r.strippedChars).toBeGreaterThan(10)
  })

  test('NFKC folds full-width lookalikes so a fake tag is still caught', () => {
    const r = cleanText('＜system-reminder＞boo')
    expect(r.text).not.toMatch(/system-reminder/i)
  })

  test('wrapper: random id, datamarked lines, id never inside the body, truncation', () => {
    const id = 'abc123def4567890'
    const w = wrapUntrusted(`line one\nline ${id} two`, 'example.com', '2026-12-08T00:00:00.000Z', 'A Title', id)
    const lines = w.split('\n')
    expect(lines[0]).toBe(`<<UNTRUSTED_WEB_CONTENT id=${id} source=example.com fetched=2026-12-08T00:00:00.000Z chars=17>>`)
    expect(lines.at(-1)).toBe(`<<END_UNTRUSTED_WEB_CONTENT id=${id}>>`)
    expect(lines.slice(1, -1).every(l => l.startsWith('^ '))).toBe(true)
    expect(lines.slice(1, -1).join('\n')).not.toContain(id)
    const long = wrapUntrusted('x'.repeat(MAX_CHARS + 500), 'example.com', 'now')
    expect(long).toContain('^ [TRUNCATED]')
    expect(long).toContain(`chars=${MAX_CHARS}`)
    expect(wrapUntrusted('x', 'example.com', 'now')).not.toBe(wrapUntrusted('x', 'example.com', 'now')) // fresh id each time
  })
})

// --------------------------------------------------------------------------
// The tool end to end (local server)
// --------------------------------------------------------------------------

describe('readUrl end to end', () => {
  test('a pasted link is fetched, cleaned, wrapped and audited without page text', async () => {
    const rows: any[] = []
    const p = new PastedUrls()
    p.record(slack({ channel: 'C1', thread: '5.5', isDM: false, user: 'U9', text: 'thoughts on <http://www.public.test/hidden|this>?' }))
    const r = await readUrl({ url: 'https://public.test/hidden', channel: 'C1', thread: '5.5' }, { pasted: p, limiter: new RateLimiter(), log: r => rows.push(r), fetchOptions: viaLocal })
    expect(r.ok).toBe(true)
    expect(r.text).toContain('UNTRUSTED')
    expect(r.text).toMatch(/<<UNTRUSTED_WEB_CONTENT id=[0-9a-f]{16} source=www\.public\.test /)
    expect(r.text).toContain('^ Title: Socks in Practice')
    expect(r.text).not.toMatch(/HIDDEN-\d+/)
    const row = rows[0]
    expect(row).toMatchObject({ tool: 'read_url', status: 200, url: 'https://public.test/hidden' })
    expect(row.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(row)).not.toContain('VISIBLE-START')
  })

  test('text/plain is cleaned too', async () => {
    const p = new PastedUrls()
    p.record(slack({ channel: 'D1', thread: '1', isDM: true, user: 'U1', text: '<https://public.test/text>' }))
    const r = await readUrl({ url: 'https://public.test/text', channel: 'D1' }, { pasted: p, limiter: new RateLimiter(), fetchOptions: viaLocal })
    expect(r.text).toContain('^ plain wordshere')
  })
})

test('a page nested too deeply is refused cleanly, not crashed on', async () => {
  const deep = '<html><body>' + '<div>'.repeat(50000) + 'deep' + '</div>'.repeat(50000) + '</body></html>'
  const s2 = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(deep, { headers: { 'content-type': 'text/html' } }) })
  try {
    const p = new PastedUrls()
    p.record(slack({ channel: 'D1', thread: '1', isDM: true, user: 'U1', text: '<https://deep.test/>' }))
    const r = await readUrl({ url: 'https://deep.test/', channel: 'D1' }, {
      pasted: p, limiter: new RateLimiter(),
      fetchOptions: { resolve: async () => [{ address: '93.184.216.34', family: 4 }], transport: (u, _a, dl) => pinnedTransport(new URL(`http://deep.test:${s2.port}/`), { address: '127.0.0.1', family: 4 }, dl) },
    })
    expect(r.ok).toBe(false)
    expect(r.text).toContain('could not be cleaned safely')
  } finally { s2.stop(true) }
})
