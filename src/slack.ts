/**
 * Slack, through Socket Mode: the agent opens a connection out to Slack, so it
 * needs no public address, no tunnel and no open port.
 *
 * @slack/socket-mode is pinned to v2 on purpose. v3 keeps the connection alive
 * with a call that Bun does not have.
 */

import { SocketModeClient } from '@slack/socket-mode'
import { WebClient } from '@slack/web-api'
import { decodeSlackEntities, extractBlockUrls, extractSlackUrls } from './links'
import { renderMarkdown, type Emoji, type Inbound, type Platform, type Sent } from './platform'

const EMOJI_NAME: Record<Emoji, string> = { '👍': '+1', '❤️': 'heart', '👀': 'eyes', '🎉': 'tada', '🤔': 'thinking_face', '👏': 'clap' }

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

/**
 * Where to download a file from. The download carries the bot token, so it goes
 * to Slack's own servers only. A file that is merely linked into Slack (a Google
 * Doc, for instance) has an address somewhere else and is not fetched.
 */
export function slackFileUrl(file: any): string {
  const url = String(file?.url_private_download ?? file?.url_private ?? '')
  if (!url) throw new Error('the file has no download address')
  let host = ''
  try { const u = new URL(url); if (u.protocol === 'https:') host = u.hostname.toLowerCase() } catch {}
  if (!/(^|\.)slack(-gov)?\.com$/.test(host)) throw new Error('the file is not stored in Slack itself. Ask the person to upload it')
  return url
}

// Subtypes that are new content. Edits, deletions, joins and bot posts are not.
const CONTENT_SUBTYPES = new Set(['file_share', 'thread_broadcast'])

export class Slack implements Platform {
  readonly name = 'slack' as const
  readonly maxChars = 3500
  private readonly web: WebClient
  private readonly socket: SocketModeClient
  private self = ''
  private teamUrl = ''
  private readonly people = new Map<string, string>()
  private readonly chats = new Map<string, string | undefined>()
  private typingFailures = 0

  constructor(private readonly botToken: string, appToken: string) {
    // SLACK_API_URL is for tests against a fake Slack.
    const opts = process.env.SLACK_API_URL ? { slackApiUrl: process.env.SLACK_API_URL } : {}
    this.web = new WebClient(botToken, opts)
    this.socket = new SocketModeClient({ appToken, clientOptions: opts })
  }

  async start(onMessage: (m: Inbound) => Promise<void>) {
    const auth: any = await this.web.auth.test()
    this.self = auth.user_id
    this.teamUrl = String(auth.url ?? '').replace(/\/$/, '')
    const handle = async ({ event, ack }: any) => {
      await ack()
      const m = await this.parse(event)
      if (m) await onMessage(m)
    }
    const safe = (h: any) => handle(h).catch(e => process.stderr.write(`agent: message failed: ${e?.data?.error ?? e?.message ?? e}\n`))
    this.socket.on('message', safe)
    this.socket.on('app_mention', safe)
    await this.socket.start()
    process.stderr.write(`agent: connected to Slack as ${auth.user} in ${auth.team}\n`)
  }

  private async parse(e: any): Promise<Inbound | undefined> {
    if (!e?.user || !e.channel || e.bot_id || e.user === this.self) return
    if (e.subtype && !CONTENT_SUBTYPES.has(e.subtype)) return
    const raw = String(e.text ?? '')
    const isDM = e.channel_type === 'im' || String(e.channel).startsWith('D')
    // Slack delivers a mention twice, as "message" and as "app_mention", in any
    // order. So the mention is read from the text and not from the event type.
    const mentioned = e.type === 'app_mention' || raw.includes(`<@${this.self}>`)
    return {
      id: String(e.ts),
      chat: e.channel,
      // In a channel the answer opens a thread. A private chat stays flat.
      thread: e.thread_ts ? String(e.thread_ts) : isDM ? undefined : String(e.ts),
      isDM, mentioned,
      userId: e.user,
      userName: await this.person(e.user),
      chatName: isDM ? undefined : await this.chatName(e.channel),
      text: fromSlack(raw.replaceAll(`<@${this.self}>`, '').trim()),
      links: [...extractSlackUrls(raw), ...extractBlockUrls(e.blocks)],
      files: (Array.isArray(e.files) ? e.files : []).slice(0, 10).map((f: any) => ({ id: f.id, name: String(f.name ?? f.id), mime: f.mimetype, size: f.size })),
      context: e.thread_ts ? () => this.threadBefore(e.channel, String(e.thread_ts), String(e.ts)) : undefined,
    }
  }

  private async threadBefore(channel: string, ts: string, before: string) {
    const r: any = await this.web.conversations.replies({ channel, ts, limit: 60 })
    const lines: string[] = []
    const links: string[] = []
    for (const m of (r.messages ?? []).filter((m: any) => String(m.ts) !== before).slice(-40)) {
      const own = m.user === this.self
      if (!own && !m.bot_id) links.push(...extractSlackUrls(String(m.text ?? '')), ...extractBlockUrls(m.blocks))
      const who = own ? 'you' : m.user ? await this.person(m.user) : 'a bot'
      if (m.text) lines.push(`${who}: ${fromSlack(String(m.text))}`)
    }
    return { text: lines.join('\n').slice(-6000), links }
  }

  private async person(id: string): Promise<string> {
    const hit = this.people.get(id)
    if (hit) return hit
    try {
      const r: any = await this.web.users.info({ user: id })
      const name = r.user?.profile?.real_name || r.user?.real_name || r.user?.profile?.display_name || id
      this.people.set(id, name)
      return name
    } catch { return id }
  }

  private async chatName(channel: string): Promise<string | undefined> {
    if (this.chats.has(channel)) return this.chats.get(channel)
    try {
      const r: any = await this.web.conversations.info({ channel })
      const name = r.channel?.is_mpim ? 'group chat' : r.channel?.name ? `#${r.channel.name}` : undefined
      this.chats.set(channel, name)
      return name
    } catch { return undefined }
  }

  async send(chat: string, thread: string | undefined, markdown: string): Promise<Sent> {
    const r: any = await this.web.chat.postMessage({
      channel: chat, thread_ts: thread, text: toSlack(markdown),
      // Slack fetches a link to draw its preview, so a preview alone could carry data out.
      unfurl_links: false, unfurl_media: false,
    })
    let link: string | undefined
    try { link = ((await this.web.chat.getPermalink({ channel: chat, message_ts: r.ts })) as any).permalink } catch {}
    return { id: String(r.ts), link }
  }

  async edit(chat: string, id: string, markdown: string) {
    await this.web.chat.update({ channel: chat, ts: id, text: toSlack(markdown) })
  }

  async react(chat: string, id: string, emoji: Emoji) {
    try { await this.web.reactions.add({ channel: chat, timestamp: id, name: EMOJI_NAME[emoji] }) }
    catch (e: any) { if (e?.data?.error !== 'already_reacted') throw e }
  }

  /** "is thinking..." below the thread. Slack bots have no real typing sign. */
  async typing(chat: string, thread: string | undefined, on: boolean) {
    if (!thread || this.typingFailures >= 3) return
    try {
      await this.web.apiCall('assistant.threads.setStatus', { channel_id: chat, thread_ts: thread, status: on ? 'is thinking...' : '' })
      this.typingFailures = 0
    } catch { this.typingFailures++ }
  }

  async download(fileId: string, maxBytes: number): Promise<Buffer> {
    const f = ((await this.web.files.info({ file: fileId })) as any).file
    if (Number(f?.size) > maxBytes) throw new Error(`the file is larger than ${Math.round(maxBytes / 1048576)} MB`)
    const res = await fetch(slackFileUrl(f), { headers: { Authorization: `Bearer ${this.botToken}` } })
    if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`)
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > maxBytes) throw new Error('the file is too large')
    return buf
  }

  async privateChat(userId: string): Promise<string> {
    return ((await this.web.conversations.open({ users: userId })) as any).channel.id
  }

  profileUrl(userId: string) { return this.teamUrl ? `${this.teamUrl}/team/${userId}` : undefined }
}
