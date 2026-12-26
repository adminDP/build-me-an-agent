/** Stands in for Slack or Telegram during an eval. What is "sent" ends up in the message log only. */

import type { Platform } from './platform'

export class EvalPlatform implements Platform {
  readonly name = 'slack' as const
  readonly maxChars = 3500
  private n = 0
  async start() {}
  async send() { return { id: `eval-${++this.n}` } }
  async edit() {}
  async react() {}
  async typing() {}
  async download(): Promise<Buffer> { throw new Error('no files in an eval') }
  async privateChat() { return 'owner' }
  profileUrl() { return undefined }
}
