#!/usr/bin/env python3
"""
The gate of the cloud alternative (cloud/README.md): what a session may do that
was started for one question from Slack.

`bun run cloud` adds this file to .claude/settings.json, next to the turn gate
and not in its place. Without the mark below in the session it does nothing.

A session with the mark answers a stranger's words from its first to its last
turn, so it stays closed for good. Open are:

  - reading the sources listed in agent.config.json, the persona and the task
  - the tools of the gatekeeper: reply, earlier_messages, search_messages,
    tune, remember

It runs before every tool call, and again when the session wants to end: that is
not possible before the answer is sent.
"""

import importlib.util
import json
import os
import re
import sys
import unicodedata

HERE = os.path.dirname(os.path.realpath(__file__))
spec = importlib.util.spec_from_file_location("turn_gate", os.path.join(HERE, "..", ".claude", "hooks", "turn-gate.py"))
turn_gate = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(turn_gate)
deny, text_of = turn_gate.deny, turn_gate.text_of

MARK = "AGENT_CLOUD_QUESTION"  # in the saved prompt of the scheduled task
TOOLS = "mcp__cloud__"
FILES = ["agent/PERSONA.md", "agent/CLOUD.md"]
TEXT_FILE = re.compile(r"\.(md|mdx|txt|csv|json|ya?ml|html?)$", re.I)  # as in src/guard.ts


def session(payload):
    path = payload.get("transcript_path")
    rows = []
    if path and os.path.exists(path):
        with open(path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    continue
    return rows


def for_a_question(rows):
    """True when the session was started for a question, None when no prompt is written down yet."""
    prompts = []
    for r in rows:
        if r.get("type") == "user":
            prompts.append(text_of((r.get("message") or {}).get("content")))
        elif r.get("type") == "attachment":
            prompts.append(text_of((r.get("attachment") or {}).get("prompt")))
    if any(MARK in p for p in prompts):
        return True
    return False if any(p.strip() for p in prompts) else None


def flat(text):
    """Like flat() in src/guard.ts: a copy stays a copy without its punctuation."""
    return re.sub(r"[\W_]+", " ", unicodedata.normalize("NFKC", text).lower()).strip()


def copied(text, sources, limit):
    """More than limit characters in a row from a source? The same windows as copies() in src/guard.ts."""
    body = flat(text)
    if len(body) <= limit:
        return False
    size = limit - 20
    windows = [body[i:i + size] for i in range(0, len(body) - size + 1, 20)]
    for source in sources:
        files = [source] if os.path.isfile(source) else [os.path.join(d, f) for d, _, fs in os.walk(source) for f in fs]
        for file in files:
            if TEXT_FILE.search(file):
                with open(file, encoding="utf-8") as fh:
                    page = flat(fh.read())
                if any(w in page for w in windows):
                    return True
    return False


def before_tool(tool, args, root):
    with open(os.path.join(root, "agent.config.json"), encoding="utf-8") as fh:
        cfg = json.load(fh)
    if tool == TOOLS + "reply":
        # The gatekeeper checks everything else. It does not have the sources, so this check is here.
        short = [os.path.join(root, k["path"]) for k in cfg["knowledge"] if k.get("quote") == "short"]
        if not all(os.path.exists(p) for p in short):
            deny("NOT sent: a source is missing, so nobody can check for copied passages.")
        limit = int(cfg.get("maxQuoteChars", 220))
        if copied(str(args.get("text") or ""), short, limit):
            deny("NOT sent: it copies a long passage. Quote at most %d characters in a row and say the rest in your own words." % limit)
    elif tool in turn_gate.READS:
        own = [os.path.realpath(os.path.join(root, f)) for f in FILES]
        if tool == "Read" and turn_gate.inside(os.path.join(root, str(args.get("file_path") or "")), own):
            return
        turn_gate.check_read(tool, args, root, cfg, set())
    elif tool not in turn_gate.ALWAYS and not tool.startswith(TOOLS):
        deny("%s is closed while you answer a question. Use Read, Grep and Glob on the sources, and the tools of the server cloud." % tool)


def answered(rows):
    sent, good = set(), set()
    for r in rows:
        content = (r.get("message") or {}).get("content")
        for b in content if isinstance(content, list) else []:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "tool_use" and b.get("name") == TOOLS + "reply":
                sent.add(b.get("id"))
            if b.get("type") == "tool_result" and not b.get("is_error"):
                good.add(b.get("tool_use_id"))
    return bool(sent & good)


def main():
    payload = json.load(sys.stdin)
    rows = session(payload)
    ours = for_a_question(rows)
    if payload.get("hook_event_name") == "Stop":
        # Once. A reminder and not a wall, like reply-check.py.
        if ours and not payload.get("stop_hook_active") and not answered(rows):
            sys.stderr.write("Nobody has seen an answer yet. Send it with the reply tool, also when the answer is no.\n")
            sys.exit(2)
        return
    if ours is None and os.environ.get("CLAUDE_CODE_REMOTE") == "true":
        deny("The session file is not written yet, so nobody can tell who asked. Try again.")
    if ours:
        root = os.environ.get("CLAUDE_PROJECT_DIR") or payload.get("cwd") or os.getcwd()
        before_tool(str(payload.get("tool_name") or ""), payload.get("tool_input") or {}, root)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:
        deny("The cloud gate failed (%s: %s), so this call is refused. Tell the person who runs you." % (type(e).__name__, e))
