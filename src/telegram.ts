/**
 * Telegram, through the Bot API with long polling: the agent asks Telegram for
 * news, so it needs no public address either. No library, only fetch.
 *
 * Telegram lets one process poll a bot. Start the agent twice with the same
 * token and both copies miss messages.
 */

import { renderMarkdown, type Emoji, type Inbound, type InboundFile, type Platform, type Sent } from './platform'

/** Markdown to Telegram HTML. */
export function toTelegram(md: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return renderMarkdown(md, {
    escape: esc,
    bold: s => `<b>${s}</b>`, italic: s => `<i>${s}</i>`, strike: s => `<s>${s}</s>`,
    code: s => `<code>${s}</code>`, block: s => `<pre>${s}</pre>`,
    link: (label, url) => `<a href="${esc(url).replace(/"/g, '&quot;')}">${label}</a>`,
  })
}

/** Links in a message, from Telegram's own markup (offsets are UTF-16, like JavaScript strings). */
export function telegramLinks(text: string, entities: any[] = []): string[] {
  const out: string[] = []
  for (const e of entities) {
    if (e.type === 'text_link' && /^https?:/i.test(e.url ?? '')) out.push(e.url)
    if (e.type === 'url') {
      const raw = text.slice(e.offset, e.offset + e.length)
      out.push(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    }
  }
  return out
}

const personName = (u: any) => [u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.username || String(u?.id)

export class Telegram implements Platform {
  readonly name = 'telegram' as const
  readonly maxChars = 3500 // the limit is 4096, and formatting takes room
  private readonly api: string
  private readonly fileApi: string
  private self = { id: 0, username: '' }

  constructor(private readonly token: string) {
    // TELEGRAM_API_URL is for tests against a fake Telegram.
    const base = process.env.TELEGRAM_API_URL ?? 'https://api.telegram.org'
    this.api = `${base}/bot${token}`
    this.fileApi = `${base}/file/bot${token}`
  }

  private async call(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<any> {
    let res: any
    try {
      const r = await fetch(`${this.api}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      })
      res = await r.json()
    } catch (e: any) {
      // The address holds the token, and fetch errors may quote the address.
      throw new Error(`Telegram ${method}: ${String(e?.message ?? e).replaceAll(this.token, '[token]')}`)
    }
    if (!res.ok) throw Object.assign(new Error(`Telegram ${method}: ${res.description}`), { code: res.error_code, retryAfter: res.parameters?.retry_after })
    return res.result
  }

  async start(onMessage: (m: Inbound) => Promise<void>) {
    this.self = await this.call('getMe')
    process.stderr.write(`agent: connected to Telegram as @${this.self.username}\n`)
    void this.poll(onMessage)
  }

  private async poll(onMessage: (m: Inbound) => Promise<void>) {
    let offset = 0
    for (;;) {
      try {
        const updates = await this.call('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] }, 40_000)
        for (const u of updates) {
          offset = u.update_id + 1
          const m = this.parse(u.message)
          if (m) await onMessage(m).catch(e => process.stderr.write(`agent: message failed: ${e?.message ?? e}\n`))
        }
      } catch (e: any) {
        if (e?.code === 409) process.stderr.write('agent: another process polls this bot. Stop it, or use a second bot.\n')
        else process.stderr.write(`agent: ${e?.message ?? e}\n`)
        await Bun.sleep((e?.retryAfter ?? 5) * 1000)
      }
    }
  }

  private parse(m: any): Inbound | undefined {
    if (!m?.from || m.from.is_bot || !m.chat) return
    const text = String(m.text ?? m.caption ?? '')
    const entities: any[] = m.entities ?? m.caption_entities ?? []
    const files: InboundFile[] = []
    if (m.photo?.length) files.push({ id: m.photo.at(-1).file_id, name: 'photo.jpg', mime: 'image/jpeg', size: m.photo.at(-1).file_size })
    if (m.document) files.push({ id: m.document.file_id, name: m.document.file_name ?? 'document', mime: m.document.mime_type, size: m.document.file_size })
    if (!text && !files.length) return // a sticker, a join, a voice message

    const at = `@${this.self.username}`.toLowerCase()
    const reply = m.reply_to_message
    const mentioned = reply?.from?.id === this.self.id
      || entities.some(e => e.type === 'mention' && text.slice(e.offset, e.offset + e.length).toLowerCase() === at)
      || entities.some(e => e.type === 'text_mention' && e.user?.id === this.self.id)
    const quoted = reply ? String(reply.text ?? reply.caption ?? '') : ''
    return {
      id: String(m.message_id),
      chat: String(m.chat.id),
      thread: m.is_topic_message ? String(m.message_thread_id) : undefined,
      isDM: m.chat.type === 'private',
      mentioned,
      userId: String(m.from.id),
      userName: personName(m.from),
      chatName: m.chat.title,
      text: text.replace(new RegExp(`@${this.self.username}\\b`, 'gi'), '').trim(),
      links: telegramLinks(text, entities),
      files,
      context: quoted ? async () => ({
        text: `${reply.from?.id === this.self.id ? 'you' : personName(reply.from)}: ${quoted}`.slice(0, 6000),
        links: reply.from?.is_bot ? [] : telegramLinks(quoted, reply.entities ?? reply.caption_entities),
      }) : undefined,
    }
  }

  async send(chat: string, thread: string | undefined, markdown: string): Promise<Sent> {
    const r = await this.call('sendMessage', {
      chat_id: chat, message_thread_id: thread ? Number(thread) : undefined,
      text: toTelegram(markdown), parse_mode: 'HTML', link_preview_options: { is_disabled: true },
    })
    return { id: String(r.message_id), link: r.chat?.username ? `https://t.me/${r.chat.username}/${r.message_id}` : undefined }
  }

  async edit(chat: string, id: string, markdown: string) {
    await this.call('editMessageText', { chat_id: chat, message_id: Number(id), text: toTelegram(markdown), parse_mode: 'HTML', link_preview_options: { is_disabled: true } })
  }

  async react(chat: string, id: string, emoji: Emoji) {
    // Telegram wants the heart without its variation mark.
    await this.call('setMessageReaction', { chat_id: chat, message_id: Number(id), reaction: [{ type: 'emoji', emoji: emoji.replace('\uFE0F', '') }] })
  }

  async typing(chat: string, thread: string | undefined, on: boolean) {
    if (on) await this.call('sendChatAction', { chat_id: chat, message_thread_id: thread ? Number(thread) : undefined, action: 'typing' }).catch(() => {})
  }

  async download(fileId: string, maxBytes: number): Promise<Buffer> {
    const f = await this.call('getFile', { file_id: fileId })
    if (Number(f.file_size) > maxBytes) throw new Error(`the file is larger than ${Math.round(maxBytes / 1048576)} MB`)
    let res: Response
    try { res = await fetch(`${this.fileApi}/${f.file_path}`) } catch { throw new Error('download failed') }
    if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`)
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > maxBytes) throw new Error('the file is too large')
    return buf
  }

  /** On Telegram the private chat with a person has that person's id. */
  async privateChat(userId: string) { return userId }
  profileUrl(userId: string) { return `tg://user?id=${userId}` }
}
