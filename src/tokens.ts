/**
 * The tokens of the chat app. They live in <state folder>/.env, outside the
 * project. The server is the only process that reads them.
 */

import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const NAMES = {
  slack: { bot: 'SLACK_BOT_TOKEN', app: 'SLACK_APP_TOKEN' },
  telegram: { bot: 'TELEGRAM_BOT_TOKEN', app: undefined },
} as const

export function loadTokens(platform: 'slack' | 'telegram', dir: string): { bot: string; app?: string } {
  const file = join(dir, '.env')
  if (existsSync(file)) {
    chmodSync(file, 0o600)
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*(\w+)\s*=\s*"?([^"\s]+)"?\s*$/)
      // Kept in the environment of this process, where the guard finds them too.
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]
    }
  }
  const { bot, app } = NAMES[platform]
  const missing = [bot, app].filter((n): n is NonNullable<typeof n> => !!n && !process.env[n])
  if (missing.length) throw new Error(`missing ${missing.join(' and ')}. Put ${missing.length > 1 ? 'them' : 'it'} into ${file}`)
  return { bot: process.env[bot]!, app: app && process.env[app] }
}
