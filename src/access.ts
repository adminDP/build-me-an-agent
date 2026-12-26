/**
 * Who may talk to the agent.
 *
 * The list is changed only from the terminal (scripts/access.ts). It is not a
 * tool of the model on purpose: no message can talk the agent into letting
 * somebody in.
 */

import { randomInt } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type Access = {
  /** User IDs that may reach the agent. The owner is always in. */
  allow: string[]
  /** true = everybody in the workspace, or anybody on Telegram who finds the bot. */
  everyone: boolean
  /** An unknown person who writes privately gets a code to pass on to the owner. */
  pairing: boolean
  /** Chats where the agent hears every message, not only the ones addressed to it. */
  listen: string[]
  pending: Record<string, { userId: string; name: string; at: string }>
}

const DEFAULT: Access = { allow: [], everyone: false, pairing: true, listen: [], pending: {} }
const CODE_TTL_MS = 24 * 3600_000
const MAX_PENDING = 50
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export class AccessList {
  private readonly file: string
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.file = join(dir, 'access.json')
  }

  /** Read fresh every time, so a change in the terminal works at once. */
  load(): Access {
    if (!existsSync(this.file)) return structuredClone(DEFAULT)
    // A broken file throws. The caller then lets nobody in.
    const a: Access = { ...structuredClone(DEFAULT), ...JSON.parse(readFileSync(this.file, 'utf8')) }
    // Edited by hand, "everyone": "false" would be read as yes. So the shape is checked too.
    const ids = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === 'string')
    if (!ids(a.allow) || !ids(a.listen) || typeof a.everyone !== 'boolean' || typeof a.pairing !== 'boolean'
      || !a.pending || typeof a.pending !== 'object' || Array.isArray(a.pending)) {
      throw new Error('access.json has a wrong shape. Repair the file, or delete it to start with an empty list.')
    }
    return a
  }

  save(a: Access) {
    writeFileSync(this.file, JSON.stringify(a, null, 2) + '\n', { mode: 0o600 })
    chmodSync(this.file, 0o600)
  }

  /** The open code for this person, or a new one. Undefined when too many are waiting. */
  requestCode(userId: string, name: string, now = Date.now()): string | undefined {
    const a = this.load()
    for (const [c, p] of Object.entries(a.pending)) if (now - Date.parse(p.at) > CODE_TTL_MS) delete a.pending[c]
    let code = Object.entries(a.pending).find(([, p]) => p.userId === userId)?.[0]
    if (!code) {
      if (Object.keys(a.pending).length >= MAX_PENDING) return undefined
      code = Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join('')
      a.pending[code] = { userId, name, at: new Date(now).toISOString() }
      this.save(a)
    }
    return code
  }

  pair(code: string, now = Date.now()): { userId: string; name: string } | undefined {
    const a = this.load()
    const p = a.pending[code.toUpperCase()]
    if (!p || now - Date.parse(p.at) > CODE_TTL_MS) return undefined
    if (!a.allow.includes(p.userId)) a.allow.push(p.userId)
    delete a.pending[code.toUpperCase()]
    this.save(a)
    return p
  }
}
