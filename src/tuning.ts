/**
 * Tuning the agent: the owner asks a question, reads the answer and says
 * "shorter", "longer" or what else the agent should do differently, until it is
 * right. That can be the tone, the language, the greeting, what it asks back,
 * or when it passes somebody on to a human.
 *
 * The result is saved as "preferences" in agent.config.json and goes to the model
 * with every message, so it also survives a restart and a long session.
 *
 * Two ways to get here: in the private chat of the owner (the server offers it
 * on the first start, and "tune" starts it again), and `bun run tune` in the
 * terminal, which needs no chat app.
 *
 * This is the only setting that can be changed from a chat. That is safe because
 * it can only change how the agent talks to people: the guard, the gate, the sources and
 * the list of people are not in here.
 */

import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseConfig, type AgentConfig, type Preferences, type Length } from './config'

/** What each length means. "short" is also what applies when nothing was tuned. */
export const LENGTH_RULES: Record<Length, string> = {
  'very short': 'one or two sentences, 40 words at most, also for a broad question. Give the one thing the person needs first and offer in a few words to say more',
  short: 'the answer first, in two to five sentences. For a broad question or a procedure, at most about 120 words: the main points or a numbered list with one short line per step. '
    + 'Mention an exception only when it changes the answer for this person',
  medium: 'the answer first, then the reasons and the exceptions that matter. About 80 to 150 words, at most about 220 for a broad question or a procedure',
  detailed: 'the whole picture: the answer first, then the steps, the reasons, the exceptions and an example from the sources. About 200 to 400 words, in short paragraphs or lists',
}

/** Read fresh, so that a change in the terminal works at once in the running agent. Undefined: never tuned. */
export function loadPreferences(root: string): Preferences | undefined {
  return parseConfig(JSON.parse(readFileSync(join(root, 'agent.config.json'), 'utf8')), root).preferences
}

/** Write "preferences" and nothing else into agent.config.json. A result that is not a valid config is never written. */
export function savePreferences(root: string, preferences: Preferences | undefined): void {
  // The real file, in case agent.config.json is a link.
  const file = realpathSync(join(root, 'agent.config.json'))
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  delete raw.answers // the first name of this setting
  if (preferences) raw.preferences = preferences
  else delete raw.preferences
  parseConfig(raw, root)
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n', { mode: statSync(file).mode & 0o777 })
  renameSync(tmp, file)
}

/** The field "preferences" next to each message: the length in full words, and the wishes. */
export const preferencesLine = (a: Preferences) => [`${a.length} answers: ${LENGTH_RULES[a.length]}`, ...a.wishes.map(w => `wish: ${w}`)].join('; ')

/** The field "tuning" next to a message of the owner. It travels with the message, so it is there also after a long session. */
export const tuningLine = (cfg: AgentConfig) => `${cfg.owner.name} is tuning you. `
  + 'If this is a question: answer it exactly as you would answer anybody, then add one short line: shorter, longer, or fine? In that line also name one other thing to change that has not come up yet: your tone, your language, how you greet people, what you ask back, when you pass somebody on to a human. '
  + 'If it is a wish about how you answer or treat people: call tune first (length: one step at a time), then answer the same question again in the new way and add the line again. '
  + 'If it is fine, or about something else: call tune with done=true and reply without the line.'

/** For a person to read. */
export const describe = (a: Preferences) => `${a.length} answers${a.wishes.length ? `. Wishes: ${a.wishes.map(w => w.replace(/[.;]\s*$/, '')).join('; ')}` : ''}`

export const START = /^\s*\/?tune(\s+(the\s+agent|yourself|(your\s+|the\s+)?answers?))?\s*[.!]?\s*$/i

export function offer(cfg: AgentConfig, first: boolean): string {
  return [
    first ? `Hi ${cfg.owner.name}, this is ${cfg.name}. Before other people write to me, let's find out how you want me to be.` : "Let's tune me.",
    '',
    'Ask me a question, the way one of your people would ask it. I answer, and you tell me: **shorter**, **longer**, or what else I should do differently. We repeat that until you say it is fine.',
    '',
    'You can change more than the length: my tone, the language, how I greet people, what I ask back, or when I pass somebody on to a human.',
    ...(first ? ['', 'You can do this again at any time: write **tune**.'] : []),
  ].join('\n')
}

/** Is a tuning going on? Kept in memory/, so that a restart in the middle does not end it. */
export class TuningState {
  /** After so many messages of the owner a tuning ends by itself, so that nobody is asked for ever. */
  static readonly ROUNDS = 12
  private readonly file: string
  constructor(memoryDir: string) { this.file = join(memoryDir, 'tuning.json') }

  private read(): { offered: boolean; left: number } {
    if (!existsSync(this.file)) return { offered: false, left: 0 }
    try {
      const s = JSON.parse(readFileSync(this.file, 'utf8'))
      return { offered: s.offered === true, left: Number.isInteger(s.left) ? s.left : 0 }
    } catch { return { offered: true, left: 0 } }
  }
  private write(left: number) { writeFileSync(this.file, JSON.stringify({ offered: true, left }) + '\n', { mode: 0o600 }) }

  get offered() { return this.read().offered }
  get active() { return this.read().left > 0 }
  start() { this.write(TuningState.ROUNDS) }
  end() { this.write(0) }
  /** One message of the owner. True while a tuning is going on. */
  take(): boolean {
    const { left } = this.read()
    if (left <= 0) return false
    this.write(left - 1)
    return true
  }
}
