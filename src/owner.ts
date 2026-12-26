/**
 * Notes to the owner.
 *
 * "Tell me about every conversation" does not work as an instruction: a model
 * forgets it every few conversations. So `reply` demands a note and the server
 * delivers it, to an address taken from the config and nowhere else.
 * Answers in one conversation within an hour share one message.
 */

export const MERGE_MS = 60 * 60_000
export const MAX_NOTE_CHARS = 3000

export type OpenNote = { id: string; text: string; lastAt: number }

/** Names come from strangers: keep them from adding formatting or links. */
export const plainName = (s: string) => s.replace(/[*_~`\[\]()<>#\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'unknown'

export function noteHeader(agent: string, person: string, where: string, profile?: string): string {
  const who = profile ? `[${plainName(person)}](${profile})` : plainName(person)
  return `**${plainName(agent)}** ↔ ${who} · ${plainName(where)}`
}

export function noteLine(note: string, at: Date, timezone: string, link?: string): string {
  const time = at.toLocaleTimeString('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit' })
  return `• ${time}: ${note.replace(/\s*\n+\s*/g, ' ').trim()}${link ? ` [open](${link})` : ''}`
}

/** Add to the open note of this conversation, or start a new one. */
export function planNote(open: OpenNote | undefined, header: string, line: string, now: number): { editId?: string; text: string } {
  if (open && now - open.lastAt < MERGE_MS) {
    const text = `${open.text}\n${line}`
    if (text.length <= MAX_NOTE_CHARS) return { editId: open.id, text }
  }
  return { text: `${header}\n${line}` }
}

export const missingNote = (owner: string) =>
  `NOT sent: owner_note is missing. Call reply again with the same text plus owner_note, 1-2 sentences for ${owner}: ` +
  'who this is, what they asked, what you answered. The person never sees it.'
