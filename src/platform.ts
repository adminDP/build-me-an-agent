/**
 * What a chat app has to offer to carry the agent. slack.ts and telegram.ts
 * implement it; to add Discord or Teams, write one more file like them.
 *
 * Text is plain Markdown everywhere (**bold**, [label](url), `code`). Each
 * platform turns it into its own format as the last step before sending.
 */

export type InboundFile = { id: string; name: string; mime?: string; size?: number }

export type Inbound = {
  /** The platform's own message id. */
  id: string
  chat: string
  /** Thread or topic, when there is one. */
  thread?: string
  isDM: boolean
  /** The message names the agent or answers one of its messages. */
  mentioned: boolean
  /** From the platform's own event, never from anything the text claims. */
  userId: string
  userName: string
  chatName?: string
  text: string
  /** Links in the message, from the raw event. */
  links: string[]
  files: InboundFile[]
  /** Earlier messages of the thread, fetched only when the message is accepted. */
  context?: () => Promise<{ text: string; links: string[] } | undefined>
}

export type Sent = { id: string; link?: string }

export interface Platform {
  readonly name: 'slack' | 'telegram'
  /** Longest message the platform takes well; longer answers are split. */
  readonly maxChars: number
  start(onMessage: (m: Inbound) => Promise<void>): Promise<void>
  send(chat: string, thread: string | undefined, markdown: string): Promise<Sent>
  edit(chat: string, id: string, markdown: string): Promise<void>
  react(chat: string, id: string, emoji: Emoji): Promise<void>
  /** "is typing", on or off. Must never throw. */
  typing(chat: string, thread: string | undefined, on: boolean): Promise<void>
  /** Bytes of a file someone attached, at most maxBytes. */
  download(fileId: string, maxBytes: number): Promise<Buffer>
  /** The private chat with a user, for notes to the owner. */
  privateChat(userId: string): Promise<string>
  profileUrl(userId: string): string | undefined
}

export const EMOJI = ['👍', '❤️', '👀', '🎉', '🤔', '👏'] as const
export type Emoji = (typeof EMOJI)[number]

/**
 * Split Markdown into the pieces a platform formats differently: code stays
 * untouched, everything else goes through `text` and links through `link`.
 */
export function renderMarkdown(
  md: string,
  r: { escape: (s: string) => string; bold: (s: string) => string; italic: (s: string) => string; strike: (s: string) => string; code: (s: string) => string; block: (s: string) => string; link: (label: string, url: string) => string },
): string {
  const TOKEN = /```(?:[\w-]*\n)?([\s\S]*?)```|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g
  const inline = (s: string) => {
    let t = r.escape(s)
    // Single stars first: Slack writes bold with one star, so a later italic step would eat it.
    t = t.replace(/(?<![\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])/g, (_, x) => r.italic(x))
    t = t.replace(/^[ \t]{0,3}#{1,6}[ \t]+(\S.*)$/gm, (_, x) => r.bold(String(x).replace(/\*\*/g, '')))
    t = t.replace(/\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*/g, (_, x) => r.bold(x))
    t = t.replace(/~~([^\s~](?:[^~\n]*[^\s~])?)~~/g, (_, x) => r.strike(x))
    return t
  }
  let out = ''
  let last = 0
  for (const m of md.matchAll(TOKEN)) {
    out += inline(md.slice(last, m.index))
    if (m[1] !== undefined) out += r.block(r.escape(m[1]))
    else if (m[2] !== undefined) out += r.code(r.escape(m[2]))
    else out += r.link(r.escape(m[3]), m[4])
    last = m.index! + m[0].length
  }
  return out + inline(md.slice(last))
}

/** Cut a long answer at paragraph, line or word borders. */
export function split(text: string, max: number): string[] {
  const out: string[] = []
  let rest = text.trim()
  while (rest.length > max) {
    const head = rest.slice(0, max)
    let cut = Math.max(head.lastIndexOf('\n\n'), 0)
    if (cut < max / 2) cut = head.lastIndexOf('\n')
    if (cut < max / 2) cut = head.lastIndexOf(' ')
    if (cut < max / 2) cut = max
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) out.push(rest)
  return out
}
