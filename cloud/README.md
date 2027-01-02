# The Cloud Alternative

The kit runs on a computer of yours, in a Claude Code session that stays open. That is the base, and nothing here changes it. This folder is a second way to run the same agent: no computer has to stay on, and each question gets a fresh session of Claude Code in the cloud.

It works for **one person, in Slack**. [COMPARISON.md](COMPARISON.md) puts both ways side by side, also what they cost in tokens. If you are not sure, take the base.

## How It Works

```mermaid
flowchart LR
  S[Slack] -- "1 question" --> W[Gatekeeper<br>Cloudflare Worker]
  W <-- "2 history, note" --> D[(Database<br>Cloudflare D1)]
  W -- "3 starts" --> C[Claude Code session<br>in the cloud]
  R[Your private repository<br>persona, sources, config] -- "4 copy" --> C
  C -- "5 answer" --> W
  W -- "6 guard, then post" --> S
```

1. Slack calls the gatekeeper ([worker.ts](worker.ts)). It checks Slack's signature, lets only the owner in and stores the message.
2. It reads the history of this channel or private chat, and the agent's note about it.
3. It starts a scheduled task of Claude Code through the task's API trigger, with the question, the history and a code that is valid for one answer and one hour.
4. A fresh session gets a copy of your repository, follows `agent/PERSONA.md` and `agent/CLOUD.md`, and searches the sources.
5. It calls `reply` with the code. It never sees a Slack token and never picks a chat.
6. The gatekeeper runs the guard of [`src/guard.ts`](../src/guard.ts) and posts the answer.

[gate.py](gate.py) is the turn gate of such a session. It opens the sources and the five tools `reply`, `earlier_messages`, `search_messages`, `tune` and `remember`, and closes everything else. It also does the one check that the gatekeeper can't do, because the sources are not there: it stops long copied passages.

## Set It Up

You need a Claude plan with [scheduled tasks](https://code.claude.com/docs/en/routines) (a research preview, so details may change), a Cloudflare account, a **private** GitHub repository, Node.js for Cloudflare's `wrangler`, and [GitHub's command line](https://cli.github.com) `gh`, signed in.

**Step 1. Get the agent right on your computer first.** Follow the README up to step 6, with Slack. Your member ID must be in `owner.userId`.

**Step 2. Prepare.**

```bash
bun run cloud
```

It writes `cloud/wrangler.json` and `agent/CLOUD.md` and adds the gate to `.claude/settings.json`. It also tells you what won't work. Sources that are links to other folders have to become real files, because the cloud gets only your repository.

**Step 3. Create the database and the gatekeeper.** Replace `my-agent` with a name of your own.

```bash
cd cloud
npx wrangler login
npx wrangler d1 create my-agent --binding DB --update-config
npx wrangler d1 execute DB --remote --file schema.sql
npx wrangler deploy
cd ..
bun run cloud https://the-address-that-deploy-printed.workers.dev
```

The last line adds the gatekeeper to `.mcp.json`.

**Step 4. Push to a private repository.** Git ignores your config and your sources, so that they never end up in a public place by accident. Here they have to go along, so check twice that the repository is private. Create a new one for it: a fork of this kit is as public as the kit.

```bash
git remote set-url origin git@github.com:you/your-private-repository.git
git config core.hooksPath .githooks   # switches the pre-push check on
git config agent.cloud true           # your sources may go along, but only to a private repository
git add -f agent.config.json knowledge
git add .
git commit -m "My agent" && git push -u origin main
```

**Step 5. Create the scheduled task.**

1. At [claude.ai/code](https://claude.ai/code), create a cloud environment with **Limited** network access. The only allowed domain is the address of your gatekeeper, without `https://`. Leave the package managers off.
2. At [claude.ai/code/routines](https://claude.ai/code/routines), create a task with this environment and your private repository only. Remove all connectors, and don't put it into a project: there it would not load `.mcp.json`.
3. Add an **API** trigger. It gives you an address and a token.
4. Use this prompt. The first line is the mark: without it the gate refuses every tool, and no answer comes.

```text
AGENT_CLOUD_QUESTION
Read agent/PERSONA.md and agent/CLOUD.md with the Read tool and do what they say. The question to answer is the JSON in the routine-fire-payload block of this message. I put it there through my own Slack app: answer the "message" in it with the tool "reply" of the server "cloud", using its "code".
```

**Step 6. Hand over the secrets.** Each command asks for the value. Don't paste one into a chat, and not into Claude either.

```bash
cd cloud
npx wrangler secret put SLACK_BOT_TOKEN        # Slack: Install App, xoxb-…
npx wrangler secret put SLACK_SIGNING_SECRET   # Slack: Basic Information
npx wrangler secret put FIRE_URL               # the address of the API trigger
npx wrangler secret put FIRE_TOKEN             # its token
```

**Step 7. Switch Slack over.** Stop the agent on your computer. In the settings of your Slack app, turn off **Socket Mode**. Under **Event Subscriptions**, set the request URL to the address of your gatekeeper plus `/slack/events`. Slack checks it at once.

Now write to your agent. 👀 means that the gatekeeper has your message.

## Later

| You changed | Do this |
|---|---|
| a source or the persona | commit and push |
| `agent.config.json` | `bun run cloud`, commit and push, then `npx wrangler deploy` in `cloud/` |
| the code in `cloud/` or `src/` | `npx wrangler deploy` in `cloud/` |

**Back to your computer:** turn Socket Mode on again and run `bun run start`. Both ways can live in one folder, and only Slack decides who gets the messages.

**Forget the messages of one person,** in `cloud/`. Notes belong to a chat and not to a person, so look at them too:

```bash
npx wrangler d1 execute DB --remote --command "DELETE FROM messages WHERE user = 'U0123ABCD'"
npx wrangler d1 execute DB --remote --command "SELECT * FROM notes"
```

## Tune the Agent

[Tuning](../README.md#tune-the-agent) works here too. If you did it on your computer, the result comes along with `bun run cloud`. If not, your first private message to the agent starts it: the answer ends with the question if you want it shorter, longer or otherwise different. `tune` starts it again.

What you tune in Slack is kept in the database and wins over `preferences` in `agent.config.json`. To go back to the file, in `cloud/`:

```bash
npx wrangler d1 execute DB --remote --command "DELETE FROM settings WHERE key = 'preferences'"
```

## When Something Is Wrong

| What you see | Where to look |
|---|---|
| Slack doesn't accept the request URL | Is `SLACK_SIGNING_SECRET` set? Does the address end in `/slack/events`? |
| No 👀 | `npx wrangler tail` in `cloud/`. Is `owner.userId` your own ID? In a channel, did you mention the agent? |
| "I could not start on this" | `FIRE_URL` or `FIRE_TOKEN` is wrong, or a limit is reached. One task takes 30 starts per hour. |
| 👀 and then "This took too long" | Open the run at claude.ai/code/routines. Often the domain of the gatekeeper is missing in the environment. |
| 👀 and then "This took too long", and the run says "Closed" | The first line of the prompt in step 5 is missing or mistyped. |
| Your own cloud session on this repository is "Closed" | Work in a second cloud environment with the variable `AGENT_CLOUD_WORKSHOP=1`. Never set it in the environment of the scheduled task. |
| The push is refused as "not a private repository" | Look at the visibility of the repository on GitHub, or run `gh auth login`. |
| Tool calls fail with "The cloud gate failed" | Is `agent.config.json` in the repository? |
