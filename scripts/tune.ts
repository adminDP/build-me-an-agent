/**
 * bun run tune: tune the agent: how long its answers are, and how it talks to people. Needs no chat app and no tokens.
 *
 *   bun run tune                                  ask, read, say "shorter" or "longer", until it is right
 *   bun run tune --show                           what is saved now
 *   bun run tune --reset                          forget it: agent/PERSONA.md decides again
 *
 * For a coding agent, or for a script, one step at a time:
 *
 *   bun run tune --ask "What does it cost?"       one answer with what is saved now
 *   bun run tune --ask "..." --length medium      one answer with another length; nothing is saved
 *   bun run tune --length medium --wish "No lists" --wish "Call me du" --save
 *
 * --wish replaces the whole list of wishes. Each answer is a real question to the real model and costs the same.
 */

import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { LENGTHS, loadConfig, MAX_WISHES, type AgentConfig, type Preferences, type Length } from '../src/config'
import { describe, savePreferences } from '../src/tuning'
import { ask } from './eval'

const START: Preferences = { length: 'short', wishes: [] }

/** What the person typed about the last answer. Anything that is not one of the short words is a wish. */
export function next(now: Preferences, typed: string): { preferences: Preferences; done?: boolean; note?: string } {
  const t = typed.trim()
  const step = (by: number) => {
    const i = LENGTHS.indexOf(now.length) + by
    if (!LENGTHS[i]) return { preferences: now, note: `It is already "${now.length}". Say in your own words what you want, for example "at most 20 words".` }
    return { preferences: { ...now, length: LENGTHS[i] } }
  }
  if (/^(f|fine|ok|okay|good|yes|y|done)[.!]?$/i.test(t)) return { preferences: now, done: true }
  if (/^(s|shorter|less)[.!]?$/i.test(t)) return step(-1)
  if (/^(l|longer|more)[.!]?$/i.test(t)) return step(1)
  if (!t) return { preferences: now, note: 'Type shorter, longer, fine, or what should be different.' }
  if (now.wishes.length >= MAX_WISHES) return { preferences: now, note: `That would be more than ${MAX_WISHES} wishes. Edit "preferences" in agent.config.json.` }
  return { preferences: { ...now, wishes: [...now.wishes, t] } }
}

async function answer(cfg: AgentConfig, preferences: Preferences | undefined, q: string, model: string[]) {
  const r = await ask({ q }, { ...cfg, preferences }, model, false)
  if (r.error || !r.answer) throw new Error(r.error ?? 'no answer was sent')
  const text = r.answer
  return { text, words: text.trim().split(/\s+/).length, usd: r.usd }
}

async function main() {
  const root = resolve(import.meta.dir, '..')
  const argv = process.argv.slice(2)
  const flag = (n: string) => argv.includes(n) && !!argv.splice(argv.indexOf(n), 1)
  const take = (n: string) => {
    const i = argv.indexOf(n)
    if (i < 0) return undefined
    const v = argv.splice(i, 2)[1]
    if (!v || v.startsWith('--')) stop(`${n} needs a value`)
    return v
  }
  const stop = (msg: string): never => { console.error(msg); process.exit(2) }
  const cfg = loadConfig(root)
  const show = flag('--show'), reset = flag('--reset'), save = flag('--save')
  const q = take('--ask'), length = take('--length'), m = take('--model')
  const wishes: string[] = []
  for (let w = take('--wish'); w; w = take('--wish')) wishes.push(w)
  if (argv.length) stop(`I don't know "${argv[0]}". See the top of scripts/tune.ts.`)
  if (length && !LENGTHS.includes(length as Length)) stop(`--length is one of: ${LENGTHS.join(', ')}`)
  const model = m ? ['--model', m] : []
  const file = join(root, 'agent.config.json')

  if (reset) { savePreferences(root, undefined); console.log('Forgotten. agent/PERSONA.md decides again.'); return }
  if (show) { console.log(cfg.preferences ? describe(cfg.preferences) : 'Not tuned yet. agent/PERSONA.md decides.'); return }

  const changed = length || wishes.length
  const wanted: Preferences | undefined = changed
    ? { length: (length as Length) ?? cfg.preferences?.length ?? START.length, wishes: wishes.length ? wishes : cfg.preferences?.wishes ?? [] }
    : cfg.preferences
  if (q) {
    const a = await answer(cfg, wanted, q, model)
    console.log(`${a.text}\n\n(${a.words} words, about $${a.usd.toFixed(2)}, ${wanted ? describe(wanted) : 'not tuned yet'})`)
  }
  if (save) {
    const final = wanted ?? START
    savePreferences(root, final)
    console.log(`Saved in ${file}: ${describe(final)}`)
  }
  if (q || save) return
  if (changed) stop('Add --save to keep this, or --ask "a question" to try it out.')
  if (!process.stdin.isTTY) stop('This needs a terminal. From a script, use --ask, --length, --wish and --save.')

  const rl = createInterface({ input: process.stdin, output: process.stdout })
  console.log(`Let's tune ${cfg.name}. Now: ${cfg.preferences ? describe(cfg.preferences) : 'not tuned yet'}.\n`)
  let question = ''
  while (!question) question = (await rl.question('Your question, the way one of your people would ask it:\n> ')).trim()
  let now = cfg.preferences ?? START
  let usd = 0
  for (let again = true; ;) {
    if (again) {
      console.log('\n…\n')
      const a = await answer(cfg, now, question, model)
      usd += a.usd
      console.log(`${a.text}\n\n(${a.words} words)`)
    }
    const r = next(now, await rl.question('\nShorter, longer, fine, or what should be different?\n> '))
    if (r.note) console.log(r.note)
    if (r.done) break
    again = !r.note
    now = r.preferences
  }
  rl.close()
  savePreferences(root, now)
  console.log(`\nSaved: ${describe(now)}. The running agent uses it from the next message on.\nCost: about $${usd.toFixed(2)}`)
}

if (import.meta.main) await main().catch(e => { console.error(e?.message ?? e); process.exit(1) })
