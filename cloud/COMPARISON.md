# Two Ways to Run the Agent

**The base** is what the README describes: one Claude Code session on a computer of yours, connected to Slack or Telegram through a channel. **The cloud alternative** in this folder starts a fresh cloud session for each question.

The persona, the sources, the config file and the rules of the guard are the same. What differs is where the agent lives, how it remembers and who may talk to it.

## Which One?

**Take the base if** you want to try the kit, if more than one person should talk to the agent, if you use Telegram, if people send links and files, or if no further company should store your sources and messages.

**Take the cloud if** the agent is for you alone, you use Slack, you don't want to look after a computer that stays on, and it is fine that your sources and messages are stored at GitHub and Cloudflare.

## Architecture

**Base.** One session on your computer answers everything, and its conversation grows with every message.

```mermaid
flowchart LR
  P[People in Slack<br>or Telegram] <--> CH
  subgraph PC[Your computer]
    CH[Channel server<br>and guard] <--> S[One long<br>Claude session]
    S -- reads --> K[Sources, log, notes]
  end
```

**Cloud alternative.** Nothing runs between two questions. What must last is in the database.

```mermaid
flowchart LR
  P[You in Slack] <--> G
  subgraph CF[Cloudflare]
    G[Gatekeeper<br>and guard] <--> D[(Messages<br>and notes)]
  end
  subgraph CC[Claude Code in the cloud]
    S[A new session<br>for each question] -- reads --> K[Copy of your<br>private repository]
  end
  G -- question and history --> S
  S -- answer --> G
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
| Tokens | less for questions in a row | less with many breaks of more than an hour, see [Tokens](#tokens) |
| Speed | the session is already awake | each question first starts a session |
| Limits | `messagesPerHour`, your Claude plan | 30 starts per hour for one task, your Claude plan |
| Public address | none | one, for Slack and for the session |
| A changed source | works at once | commit and push |
| Test with `bun run eval` | the real thing | the same persona and sources, but not `agent/CLOUD.md`, `cloud/gate.py` and the gatekeeper |
| Maturity | channels are a research preview | the API trigger of scheduled tasks is a research preview too |

## Tokens

**Which one uses less depends on the breaks between your questions.** For questions in a row, the base uses less. With many breaks of more than an hour, the cloud does, because it doesn't carry the old conversation along. For two or three questions a day it hardly matters.

Claude reads its whole context again with every request, and one answer takes several requests: search, read, reply. So the size of the context counts, and whether it is still in the [prompt cache](https://code.claude.com/docs/en/prompt-caching). Within the usage of a Claude plan, the cache of the main conversation lasts one hour, and each use starts the hour again. Reading from it is cheap, writing to it is not.

```mermaid
flowchart TB
  Q[A question arrives] --> B[Base: the open session]
  Q --> C[Cloud: a new session]
  B --> H{Last question less<br>than an hour ago?}
  H -- yes --> W[Whole conversation is<br>read from the cache: cheap]
  H -- no --> X[Whole conversation is<br>written again: expensive,<br>and more with every question]
  C --> F[Start and recent history are<br>written: always about the same]
  W --> N[Search and read the sources, then answer:<br>about the same in both]
  X --> N
  F --> N
```

### Measured

One agent with a large library ran both ways, with Opus 5.6. The six messages were not the same ones, so read this as a rough picture and not as a race.

| Six messages each | Base, all within 20 minutes | Cloud |
|---|---|---|
| Context at the start | 13,000 tokens | 56,000 to 60,000 tokens, in every session |
| Context at the end | 125,000 tokens | starts again |
| Requests | 18 | 27 |
| New: written to the cache | 116,000 tokens | 307,000 tokens |
| Read from the cache | 1,431,000 tokens | 1,543,000 tokens |
| Output | 9,700 tokens | 7,700 tokens |
| Weighted, see below | 176,000, or 29,000 per message | 365,000, or 61,000 per message |

A cloud session starts bigger because it brings all built-in tools and what is installed in your account, such as plugins and skills. About 33,000 tokens of the start were written anew each time, also when two sessions started a minute apart.

### Three Kinds of Tokens

One total would mislead, because a token read from the cache counts far less than a new one:

| Kind | What it is | Weight |
|---|---|---|
| New | read for the first time and written to the cache: passages, or a whole conversation whose cache has expired | 1 |
| Read from the cache | what Claude has seen before in this session | 1/40 |
| Output | what Claude writes | 2.5 |

The weights are the ratios of the API prices of Opus 5.6 with a one-hour cache. "Weighted" below is the sum with these weights.

### Estimated for a Whole Day

This is a calculation and not a measurement. It takes the start sizes from above and assumes for every question five requests, 20,000 new tokens from the sources and 1,500 tokens of output. The blue bars are the cloud, the red line is the base.

**Questions in a row.** The cache stays warm, so the base has few new tokens. What it reads from the cache grows with the conversation.

```mermaid
---
config:
  themeVariables:
    xyChart:
      plotColorPalette: "#9ec5e8, #d1495b"
---
xychart-beta
  title "In a row: NEW tokens per question"
  x-axis "Question" 1 --> 12
  y-axis "Thousand tokens" 0 --> 220
  bar [53, 53, 53, 53, 53, 53, 53, 53, 53, 53, 53, 53]
  line [33, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20]
```

```mermaid
---
config:
  themeVariables:
    xyChart:
      plotColorPalette: "#9ec5e8, #d1495b"
---
xychart-beta
  title "In a row: tokens READ FROM THE CACHE per question"
  x-axis "Question" 1 --> 12
  y-axis "Thousand tokens" 0 --> 1500
  bar [332, 332, 332, 332, 332, 332, 332, 332, 332, 332, 332, 332]
  line [132, 252, 360, 468, 575, 682, 790, 898, 1005, 1112, 1220, 1328]
```

**Long breaks.** Each time, the base has to write its whole conversation again.

```mermaid
---
config:
  themeVariables:
    xyChart:
      plotColorPalette: "#9ec5e8, #d1495b"
---
xychart-beta
  title "More than an hour apart: NEW tokens per question"
  x-axis "Question" 1 --> 12
  y-axis "Thousand tokens" 0 --> 240
  bar [53, 53, 53, 53, 53, 53, 53, 53, 53, 53, 53, 53]
  line [33, 54, 76, 98, 119, 140, 162, 184, 205, 36, 58, 79]
```

| Your day | Way | New | Read from the cache | Output | Weighted |
|---|---|---|---|---|---|
| 12 questions in a row | Base | 253,000 | 8.8 million | 18,000 | **519,000** |
|  | Cloud | 636,000 | 4.0 million | 18,000 | **781,000** |
| 3 questions, more than an hour apart | Base | 164,000 | 654,000 | 5,000 | **191,000** |
|  | Cloud | 159,000 | 996,000 | 5,000 | **195,000** |
| 12 questions, each more than an hour apart | Base | 1.2 million | 5.2 million | 21,000 | **1.4 million** |
|  | Cloud | 636,000 | 4.0 million | 18,000 | **781,000** |

In a row, the base uses less. With three questions hours apart, both use about the same. With many long breaks, the cloud uses less.

As a rule of thumb: after a break of more than an hour, the cloud uses less once the conversation of the base is longer than about 35,000 tokens. Without breaks that takes about 300,000 tokens.

The drop in the last red line is [idle compaction](https://code.claude.com/docs/en/settings-reference#idlecompaction): after about an hour without a message, Claude Code replaces a conversation of 200,000 tokens or more with a summary, shortly before the cache expires. The calculation assumes a summary of 3,000 tokens. It only happens while the computer is awake. Without it, the line keeps rising until [about 367,000 tokens](https://code.claude.com/docs/en/model-config#default-auto-compact-thresholds), where Claude Code compacts in any case.

### What to Know Beside the Numbers

- **On a Pro or Max plan, both ways draw on the same usage limits.** [Scheduled tasks count like interactive sessions](https://code.claude.com/docs/en/routines#usage-and-limits). Your plan may weigh the three kinds of tokens differently, so take the weighted figures as a pattern and not as a forecast of your limit.
- **The hour holds only [within the usage your plan includes](https://code.claude.com/docs/en/prompt-caching#which-ttl-each-request-gets).** On paid usage credits beyond it, and with an API key, the cache lasts five minutes unless you set it to an hour. For the base, a coffee break is then already a long break.
- **The base can have the best of both:** restart it before the first question after a long break. The log and the notes stay, the conversation of the session goes.
- **The cloud remembers less by itself.** It gets up to 40,000 characters of recent history and has to search for the rest. The base still has the passages it read an hour ago, so a follow-up question may need no search at all.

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
