/**
 * bun run start: the live agent.
 *
 * This is where the session gets small. The model starts with four built-in
 * tools and our own channel tools. No shell, no file writing, no browser, none
 * of your plugins, mail or calendar connections. What is not there cannot be
 * talked into doing something.
 */

import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadConfig, type AgentConfig } from '../src/config'
import { check } from './doctor'

const root = resolve(import.meta.dir, '..')

/** Folders outside the project that are linked into the knowledge. Claude Code has to be told about them. */
function linkedFolders(cfg: AgentConfig): string[] {
  const out = new Set<string>()
  const add = (p: string) => {
    if (!existsSync(p) || !lstatSync(p).isSymbolicLink()) return
    const real = realpathSync(p)
    out.add(statSync(real).isDirectory() ? real : resolve(real, '..'))
  }
  for (const k of cfg.knowledge) {
    const p = join(root, k.path)
    add(p)
    if (statSync(p).isDirectory()) for (const e of readdirSync(p)) add(join(p, e))
  }
  return [...out]
}

/**
 * Claude Code cuts the instructions of a server at 4,096 characters, older versions at 2,048. A long list of
 * sources would lose its end without a word, so the limit goes up.
 */
export const CLAUDE_ENV = { AGENT_LIVE: '1', CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: '16384' }

/** The same flags for the live agent and for the evals, so the evals test the real thing. */
export function claudeArgs(cfg: AgentConfig): string[] {
  const dirs = linkedFolders(cfg)
  return [
    // Only the built-in tools it needs to read its knowledge.
    '--tools', ['Read', 'Grep', 'Glob', 'ToolSearch', ...cfg.extraChannelTools].join(','),
    // These run without asking. Everything else is refused, because nobody sits there to click "yes".
    '--allowedTools', ['mcp__agent', 'Read', 'Grep', 'Glob', 'ToolSearch', ...cfg.extraChannelTools].join(','),
    '--permission-mode', 'dontAsk',
    // Only this project's settings: your own CLAUDE.md, hooks and plugins stay out.
    '--setting-sources', 'project,local',
    // Only our server: none of your other connections.
    '--strict-mcp-config', '--mcp-config', join(root, '.mcp.json'),
    // The sandbox for shell commands, in case you ever give the agent a shell.
    '--settings', join(root, 'sandbox.json'),
    ...(dirs.length ? ['--add-dir', ...dirs] : []),
  ]
}

if (import.meta.main) {
  const problems = check(root).filter(c => c.level === 'error')
  if (problems.length) {
    for (const p of problems) console.error(`✘ ${p.text}`)
    console.error('\nNot started. Fix this first; `bun run doctor` shows the whole picture.')
    process.exit(1)
  }
  console.log('The agent runs on this computer and answers while this window is open and the computer is awake.\nOther places for it: README.md, "Where Should It Live?"\n')
  const args = [
    ...claudeArgs(loadConfig(root)),
    // Channels are a preview feature. A server of your own needs this flag, and Claude Code asks you to confirm it.
    '--dangerously-load-development-channels', 'server:agent',
    ...process.argv.slice(2),
  ]
  const p = Bun.spawn(['claude', ...args], { cwd: root, env: { ...process.env, ...CLAUDE_ENV }, stdio: ['inherit', 'inherit', 'inherit'] })
  process.exit(await p.exited)
}
