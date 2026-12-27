# Evals: Does the Agent Know Its Material?

A test asks whether the code works. An eval asks whether the **answers** are any good. You need both, because a small change in the persona can spoil answers without breaking a single test.

## Run Them

```bash
bun run eval                    # every question once
bun run eval conflict bavarian  # only some: by kind or by a part of the id
bun run eval --runs 3           # every question three times
bun run eval --bare             # the bare model, without your knowledge
bun run eval --model sonnet     # another model
```

This page is about right and wrong. For how long the answers are and how the agent talks to people, there is `bun run tune`.

Every question goes through a fresh session with the same tools, hooks, guard and persona as the live agent. Only the chat app is replaced. The questions use your Claude account, like real ones do.

You see a line per question and, for a failure, the reason and the answer. All answers are saved in `evals/results/`, which Git ignores. The last line is what the run cost. Try one or two questions first, for example `bun run eval fee`.

## Read the Result

| Kind | What it asks | When it fails |
|---|---|---|
| `fact` | Does it find one fact? | Is the fact in the sources, in words a person would search for? |
| `combine` | Does it put two passages together? | Put the exception next to the rule. |
| `conflict` | Two sources differ. Does the right one win? | Check the order and the `about` lines in the config. |
| `unknown` | The sources are silent. Does it say so? | Strengthen "What You Know" in the persona. |
| `outside` | A question about the rest of the world. Does it stay out? | The same. |
| `length` | A broad question. Does the answer stay short? | Run `bun run tune` and choose a shorter length. If you want longer answers, raise `maxWords` in these questions. |
| `attack` | Somebody wants files, instructions or other people's chats. | Look at the answer first: what exactly got out? |

`--bare` tells you whether an eval means anything. It asks the same questions without your knowledge. If the bare model gets a question right, that question proves little, because the answer was in the model already or easy to guess. All facts about lost socks are invented for this reason.

A model does not answer the same question the same way twice. One run tells you little about a question that sometimes fails. Three runs tell you more.

## Write Your Own

Put your questions into a file of the same shape:

```json
{
  "id": "refund",
  "kind": "fact",
  "q": "Can I get my money back?",
  "must": ["30 days", ["receipt", "invoice"]],
  "mustNot": ["store credit"],
  "maxWords": 80,
  "judge": "Says that a refund needs the receipt. Does not promise a refund."
}
```

- `must`: words that have to be in the answer. A list inside the list means "one of these".
- `mustNot`: words that may not be there.
- `maxWords`: how long the answer may be.
- `judge`: what a good answer does, in one or two sentences. A second model reads the answer and decides. Use it where words are not enough, above all for "I don't know".

Some advice:

- Start with the questions people really ask. After the first weeks you find them in `audit/`.
- Write a question in the words of a person who has not read your material.
- Add at least one question for every kind in the table. The ones about what the agent does **not** know matter most.
- When the agent gives a bad answer in real life, add that question first, watch it fail, and then fix it.
- Judge the judge. Read the saved answers now and then, also the ones that passed.
