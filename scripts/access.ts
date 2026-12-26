/**
 * bun run access: who may talk to the agent. Only from the terminal.
 *
 *   bun run access                     show the list
 *   bun run access pair CODE           let in the person who got this code
 *   bun run access add USER_ID         let somebody in
 *   bun run access remove USER_ID      and out again
 *   bun run access everyone on|off     the whole workspace (Telegram: anybody who finds the bot)
 *   bun run access pairing on|off      give codes to unknown people, or stay silent
 *   bun run access listen CHAT_ID      hear every message in this chat, not only mentions
 *   bun run access unlisten CHAT_ID
 */

import { resolve } from 'node:path'
import { AccessList } from '../src/access'
import { loadConfig, stateDir } from '../src/config'

const list = new AccessList(stateDir(loadConfig(resolve(import.meta.dir, '..'))))
const [cmd, arg] = process.argv.slice(2)
let a
try { a = list.load() } catch (e: any) { console.error(`✘ ${e.message}`); process.exit(1) }
const need = () => { if (!arg) { console.error(`${cmd}: what?`); process.exit(2) } return arg }
const onOff = () => { if (arg !== 'on' && arg !== 'off') { console.error(`${cmd}: on or off?`); process.exit(2) } return arg === 'on' }

switch (cmd) {
  case undefined: break
  case 'pair': {
    const p = list.pair(need())
    if (!p) { console.error('No open request with this code. Codes last 24 hours.'); process.exit(1) }
    console.log(`${p.name} (${p.userId}) is in.\n`)
    break
  }
  case 'add': if (!a.allow.includes(need())) a.allow.push(arg); list.save(a); break
  case 'remove': need(); a.allow = a.allow.filter(u => u !== arg); list.save(a); break
  case 'everyone': a.everyone = onOff(); list.save(a); break
  case 'pairing': a.pairing = onOff(); list.save(a); break
  case 'listen': if (!a.listen.includes(need())) a.listen.push(arg); list.save(a); break
  case 'unlisten': need(); a.listen = a.listen.filter(c => c !== arg); list.save(a); break
  default: console.error(`Unknown command "${cmd}". See the top of scripts/access.ts.`); process.exit(2)
}

const now = list.load()
console.log(`Everyone:  ${now.everyone ? 'yes' : 'no'}`)
console.log(`Allowed:   ${now.allow.join(', ') || 'nobody besides you'}`)
console.log(`Pairing:   ${now.pairing ? 'unknown people get a code' : 'unknown people get no answer'}`)
console.log(`Listens:   ${now.listen.join(', ') || 'only when addressed'}`)
for (const [code, p] of Object.entries(now.pending)) console.log(`Waiting:   ${code}  ${p.name} (${p.userId})`)
