/**
 * bun run unanswered [hours]: who wrote to the agent and got nothing back?
 *
 * The reply check catches a forgotten answer inside a turn. This one catches
 * the rest: a crash, a closed laptop, a session that hung. Run it from cron.
 * Exit code 1 means somebody is waiting.
 */

import { resolve } from 'node:path'
import { Store, type Row } from '../src/store'

export function unanswered(rows: Row[], since: number): Row[] {
  // An emoji on the message counts as an answer, like it does in the reply check. The note to the owner and the line about a saved setting do not.
  const done = new Set(rows.filter(r => r.dir === 'out' && !r.blocked && r.kind !== 'owner_note' && r.kind !== 'notice').map(r => r.ref))
  return rows.filter(r => r.dir === 'in' && r.addressed && Date.parse(r.at) >= since && !done.has(r.ref))
}

if (import.meta.main) {
  const hours = Number(process.argv[2] ?? 24)
  const open = unanswered(new Store(resolve(import.meta.dir, '..')).rows(), Date.now() - hours * 3600_000)
  for (const r of open) console.log(`${r.at}  ${r.userName}  ${r.chatName ?? 'private chat'}: ${String(r.text).slice(0, 100)}`)
  console.log(open.length ? `${open.length} without an answer` : `everybody got an answer in the last ${hours} hours`)
  process.exit(open.length ? 1 : 0)
}
