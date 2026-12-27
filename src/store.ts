/**
 * What the agent keeps on disk:
 *
 *   audit/messages-YYYY-MM.jsonl  every message in and out, written by the server
 *   audit/tools-YYYY-MM.jsonl     links read and files opened
 *   memory/notes.json             one short note per person and chat, written by the model
 *   memory/tuning.json            whether a tuning of the answers is going on (tuning.ts)
 *   inbox/                        files people sent
 *
 * All of it holds other people's words, so all of it is in .gitignore, expires
 * after retentionDays and can be erased for one person (scripts/forget.ts).
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

export type Row = {
  at: string
  dir: 'in' | 'out'
  /** The id the model uses for this message (in) or the message it answers (out). */
  ref?: string
  chat: string
  thread?: string
  /** The platform's message id. */
  id?: string
  user?: string
  userName?: string
  chatName?: string
  dm?: boolean
  addressed?: boolean
  text?: string
  files?: number
  /** The guard refused an answer. Only the rule is logged, never the text. */
  blocked?: string
  /** Not an answer in words: the note to the owner about an answer, an emoji on the message, or a line of the server about a saved setting. */
  kind?: 'owner_note' | 'reaction' | 'notice'
}

const month = (d = new Date()) => d.toISOString().slice(0, 7)

function lines(file: string): any[] {
  const rows: any[] = []
  for (const l of readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue
    try { rows.push(JSON.parse(l)) } catch {}
  }
  return rows
}

function replaceFile(file: string, body: string) {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, body, { mode: 0o600 })
  renameSync(tmp, file)
}

export class Store {
  readonly auditDir: string
  readonly inboxDir: string
  readonly memoryDir: string
  private readonly notesFile: string

  constructor(root: string) {
    this.auditDir = join(root, 'audit')
    this.inboxDir = join(root, 'inbox')
    this.memoryDir = join(root, 'memory')
    for (const d of [this.auditDir, this.inboxDir, this.memoryDir]) mkdirSync(d, { recursive: true, mode: 0o700 })
    this.notesFile = join(this.memoryDir, 'notes.json')
  }

  private append(file: string, rec: unknown) {
    // A failed log write is reported and never breaks the conversation.
    try { appendFileSync(join(this.auditDir, file), JSON.stringify(rec) + '\n', { mode: 0o600 }) }
    catch (e: any) { process.stderr.write(`agent: log write failed: ${e?.message ?? e}\n`) }
  }

  log(row: Omit<Row, 'at'>) { this.append(`messages-${month()}.jsonl`, { at: new Date().toISOString(), ...row }) }
  logTool(rec: Record<string, unknown>) { this.append(`tools-${month()}.jsonl`, { at: new Date().toISOString(), ...rec }) }

  /** Message rows of the last `n` months, oldest first. */
  rows(n = 2): Row[] {
    const files = readdirSync(this.auditDir).filter(f => /^messages-.*\.jsonl$/.test(f)).sort().slice(-n)
    return files.flatMap(f => lines(join(this.auditDir, f)) as Row[]).sort((a, b) => a.at.localeCompare(b.at))
  }

  notes(): Record<string, string> {
    if (!existsSync(this.notesFile)) return {}
    try { return JSON.parse(readFileSync(this.notesFile, 'utf8')) } catch { return {} }
  }

  /** `key` is a private chat, or "chat:person" in a group (noteKey in channel.ts). */
  setNote(key: string, note: string) {
    const all = this.notes()
    if (note.trim()) all[key] = note.trim()
    else delete all[key]
    replaceFile(this.notesFile, JSON.stringify(all, null, 2) + '\n')
  }

  /** Files people sent, and the PDFs made from them (inbox/converted). */
  private inboxFiles(): string[] {
    return readdirSync(this.inboxDir, { recursive: true }).map(f => join(this.inboxDir, String(f))).filter(f => statSync(f).isFile())
  }

  /** Remove everything older than `days`. 0 keeps it all. */
  prune(days: number, now = Date.now()) {
    if (!days) return
    const limit = now - days * 86_400_000
    for (const f of readdirSync(this.auditDir).filter(f => f.endsWith('.jsonl'))) {
      const file = join(this.auditDir, f)
      const all = lines(file)
      const keep = all.filter(r => Date.parse(r.at) >= limit)
      if (keep.length === all.length) continue
      if (keep.length) replaceFile(file, keep.map(r => JSON.stringify(r)).join('\n') + '\n')
      else rmSync(file)
    }
    for (const file of this.inboxFiles()) if (statSync(file).mtimeMs < limit) rmSync(file)
    const alive = new Set(this.rows(1000).map(r => r.chat))
    for (const key of Object.keys(this.notes())) if (!alive.has(key.split(':')[0])) this.setNote(key, '')
  }

  /**
   * Erase one person: their messages, the answers to them and the notes to the
   * owner about those answers, their private chats with the agent, the agent's
   * own notes about them and the files they sent.
   */
  forget(userId: string): { rows: number; notes: number; files: number } {
    const mine = this.rows(1000).filter(r => r.user === userId)
    const refs = new Set(mine.map(r => r.ref).filter(Boolean))
    const chats = new Set(mine.filter(r => r.dm).map(r => r.chat))
    let rows = 0
    for (const f of readdirSync(this.auditDir).filter(f => f.endsWith('.jsonl'))) {
      const file = join(this.auditDir, f)
      const all = lines(file)
      const keep = all.filter(r => r.user !== userId && !refs.has(r.ref) && !chats.has(r.chat))
      rows += all.length - keep.length
      if (keep.length !== all.length) replaceFile(file, keep.map(r => JSON.stringify(r)).join('\n') + (keep.length ? '\n' : ''))
    }
    let notes = 0
    for (const key of Object.keys(this.notes())) if (chats.has(key) || key.endsWith(`:${userId}`)) { this.setNote(key, ''); notes++ }
    let files = 0
    for (const file of this.inboxFiles()) if (refs.has(basename(file).split('_')[0])) { rmSync(file); files++ }
    return { rows, notes, files }
  }
}
