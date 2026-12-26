import { describe, expect, test } from 'bun:test'
import { extractSlackUrls, linkViolation, normUrl, outboundLinks } from '../src/links'
import cases from './link-cases.json'

const pasted = extractSlackUrls(cases.pasted).map(u => normUrl(u)!).filter(Boolean)

describe('links in an answer', () => {
  for (const c of cases.cases) {
    test(`${c.allow ? 'allows' : 'refuses'}: ${c.text}`, () => {
      expect(linkViolation(c.text, pasted, ['example-shop.com']) === null).toBe(c.allow)
    })
  }
  test('nothing pasted, no sites of our own: no links at all', () => {
    expect(linkViolation('see https://example.com/a?b=1')).toContain('nobody pasted')
  })
  test('finds links in every form, but no file names', () => {
    expect(outboundLinks('a <https://x.io/a|b> c www.y.com d z.org/p e Node.js f CLAUDE.md')).toEqual(['https://x.io/a', 'www.y.com', 'z.org/p'])
  })
})
