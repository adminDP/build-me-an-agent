# Two Ways to Run the Agent

**The base** is what the README describes: one Claude Code session on a computer of yours, connected to Slack or Telegram through a channel. **The cloud alternative** in this folder starts a fresh cloud session for each question.

The persona, the sources, the config file and the rules of the guard are the same. What differs is where the agent lives, how it remembers and who may talk to it.

## Which One?

**Take the base if** you want to try the kit, if more than one person should talk to the agent, if you use Telegram, if people send links and files, or if no further company should store your sources and messages.

**Take the cloud if** the agent is for you alone, you use Slack, you don't want to look after a computer that stays on, and it is fine that your sources and messages are stored at GitHub and Cloudflare.

## Architecture

```text
BASE                                    CLOUD ALTERNATIVE

Slack or Telegram                       Slack
   ▲ │  one connection,                    ▲ │  Slack calls a
   │ ▼  opened by your computer            │ ▼  public address
┌─ your computer ────────────┐          ┌─ Cloudflare ───────────────┐
│ channel server + guard     │          │ gatekeeper + guard         │
│   ▲ │                      │          │ database: messages, notes  │
│   │ ▼                      │          └───▲ │──────────────────────┘
│ one long Claude session    │            reply ▼ question + history
│   │ reads                  │          ┌─ Claude Code in the cloud ─┐
│   ▼                        │          │ a new session per question  │
│ sources, log, notes, tokens│          │   reads a copy of your      │
└────────────────────────────┘          │   private repository        │
                                        └────────────────────────────┘
```

## Side by Side

| | Base | Cloud alternative |
|---|---|---|
| What must run | a computer of yours or a [rented server](../README.md#where-should-it-live), with the session open | nothing of yours |
| Chat apps | Slack and Telegram | Slack |
| Who can talk to it | you, people you let in, or everybody | only you |
| Accounts | Claude, the chat app | also Cloudflare and a private GitHub repository |
| Setup | the README, seven steps | these seven steps come on top |
| Claude session | one long session for all messages | a fresh one for each question |
| How it remembers | the open session, the log and a note per person | history per channel or private chat, a note for each, search across all of it |
| Tuning | in the private chat or with `bun run tune`, kept in `agent.config.json` | the same, but what you tune in Slack is kept in the database |
| How long messages are kept | the log for `retentionDays` | until you delete it |
| Links and files | reads web pages, PDFs, pictures | not yet: paste the text |
| Notes to the owner | after each answer | none, because the owner is the only one who writes |
| Speed | the session is already awake | each question first starts a session |
| Limits | `messagesPerHour`, your Claude plan | 30 starts per hour for one task, your Claude plan |
| Public address | none | one, for Slack and for the session |
| A changed source | works at once | commit and push |
| Test with `bun run eval` | the real thing | the same persona and sources, but not `agent/CLOUD.md`, `cloud/gate.py` and the gatekeeper |
| Maturity | channels are a research preview | the API trigger of scheduled tasks is a research preview too |

## Security

Both ways follow the same thought: the model will be tricked one day, so it should be able to do very little at that moment.

| | Base | Cloud alternative |
|---|---|---|
| Built-in tools | four from the start (`--tools`) | a normal cloud session, closed by the gate |
| Turn gate | `turn-gate.py` | `gate.py`, which uses the same rules for reading |
| Guard | in the channel server | the same code in the gatekeeper. The check for copied passages runs in the session |
| Tokens of the chat app | a file on your computer, read by the server | secrets at Cloudflare. The session never gets them |
| What a tricked session could reach | your computer, as far as the gate lets it | a throwaway copy of the repository. The network opens only your gatekeeper |
| Who can knock | nobody, there is no address | anybody. Slack's signature or a one-time code is needed |

Two points deserve a second look:

- **The base starts smaller.** It has four built-in tools and nothing more. A cloud session has all of them, and `gate.py` has to refuse them one call at a time. It is set to block when it can't run, and the session holds nothing but the repository.
- **The check for copied passages moves.** In the base it sits in the function that sends, where nothing goes around it. In the cloud it is a hook in the session.

## Privacy

| Who holds what | Base | Cloud alternative |
|---|---|---|
| Your sources and config | your computer | also GitHub, and a copy in each cloud session. Cloudflare gets the rules of the guard with your `forbidden` patterns, and the paths of the sources |
| Messages and notes | your computer | Cloudflare |
| What the model reads and writes | Anthropic | Anthropic. Each question is also a session in your list at claude.ai |
| Backup of the messages | yours | [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) of the database, for a limited time |

If your sources may not leave your house, for example because of a license or a contract, take the base.

## Why Only One Person?

The runs of a scheduled task count against the Claude plan of the person who created it, and [a plan is for one person](../README.md#who-pays-for-the-answers). One task also takes only 30 starts per hour. The gatekeeper has no pairing codes and no limit per person. Before it lets others in, it would need both, and people would need to know where their words are stored. The base has all of this already.
