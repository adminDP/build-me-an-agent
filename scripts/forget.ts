/**
 * bun run forget USER_ID --yes: erase one person from this machine.
 *
 * Removes their messages, the answers to them, their private chats, the notes
 * on those chats and the files they sent. It cannot remove what is stored
 * elsewhere: the messages in Slack or Telegram, the notes you got, and Claude
 * Code's own session files in ~/.claude/projects (delete the old ones there).
 */

import { resolve } from 'node:path'
import { Store } from '../src/store'

const [userId, yes] = process.argv.slice(2)
if (!userId) { console.error('Whom? Give the user ID: bun run forget USER_ID --yes'); process.exit(2) }

const store = new Store(resolve(import.meta.dir, '..'))
const mine = store.rows(1000).filter(r => r.user === userId)
if (yes !== '--yes') {
  console.log(`${mine.length} message(s) from ${mine.at(-1)?.userName ?? userId}. Add --yes to erase them. This cannot be undone.`)
  process.exit(0)
}
const r = store.forget(userId)
console.log(`Erased: ${r.rows} log rows, ${r.notes} note(s), ${r.files} file(s).`)
console.log('Still there: the chat itself, the notes sent to you, and old sessions in ~/.claude/projects.')
