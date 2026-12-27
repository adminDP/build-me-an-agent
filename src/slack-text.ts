/** Slack's text format, in and out. Apart from src/slack.ts, so that cloud/worker.ts can use it without the Slack SDK. */

import { decodeSlackEntities } from './links'
import { renderMarkdown } from './platform'

/** Markdown to Slack's own format. Everything is escaped first, so no answer can carry <!channel> or <@somebody>. */
export function toSlack(md: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return renderMarkdown(md, {
    escape: s => esc(s).replace(/^&gt; /gm, '> '),
    bold: s => `*${s}*`, italic: s => `_${s}_`, strike: s => `~${s}~`,
    code: s => `\`${s}\``, block: s => `\`\`\`\n${s}\`\`\``,
    link: (label, url) => `<${esc(url)}|${label}>`,
  })
}

/** Slack's format to plain text: <url|label> becomes "label (url)", entities are decoded. */
export function fromSlack(text: string): string {
  return decodeSlackEntities(
    text
      .replace(/<(https?:\/\/[^|>\s]+)\|([^>]*)>/g, (_, url, label) => (url.includes(label) ? url : `${label} (${url})`))
      .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
      .replace(/<#[A-Z0-9]+\|([^>]+)>/g, '#$1')
      .replace(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g, '@$1'),
  )
}
