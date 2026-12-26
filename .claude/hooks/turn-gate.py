#!/usr/bin/env python3
"""
Turn gate (PreToolUse hook): what the agent may do while it answers a stranger.

Claude Code can run commands, write files, browse, open your mail. All of that
is fine when YOU type. It is not fine when the words came from a chat. So this
hook looks at who started the turn. When a chat message is part of it, only a
short list stays open:

  - the tools of our own channel server (reply, read_url, ...), and only for
    the messages of this turn: a chat message cannot make the agent write to
    somebody who wrote yesterday
  - reading the knowledge listed in agent.config.json, and files people sent
  - tools you add yourself under extraChannelTools

Everything else is closed, also tools that did not exist when this was written.
That is why this is a list of what is allowed and not of what is forbidden.
"""

import json
import os
import re
import sys

READS = {"Read", "Grep", "Glob"}
ALWAYS = {"ToolSearch"}  # only loads the description of a tool; using it is checked again
OURS = "mcp__agent__"
CHANNEL = '<channel source="agent"'
MESSAGE_ID = re.compile(r'\bmessage_id="([^"]*)"')


def deny(reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
    }}), flush=True)
    sys.stderr.write(reason + "\n")
    sys.exit(2)  # 2 blocks. Any other error code would let the call through.


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(str(b.get("text", "")) for b in content if isinstance(b, dict) and b.get("type") == "text")
    return ""


def message_ids(text):
    """The message_id of every channel message in a prompt. It is the first field of the tag."""
    out = set()
    for part in text.split(CHANNEL)[1:]:
        m = MESSAGE_ID.search(part.split(">", 1)[0])
        if m:
            out.add(m.group(1))
    return out


def turn_source(payload):
    """ ("channel" | "terminal" | "unknown", the message ids of this turn).

    The turn starts at the first prompt with this prompt_id. From there on one
    chat message is enough to make it a channel turn, also when it arrived while
    the agent was busy with something you asked for. Typing in between does not
    open the gate again; your next prompt does.

    The session file is written a moment after things happen. When the prompt
    of this turn is not in it yet, the answer is "unknown" and not a guess from
    the turn before.
    """
    path, pid = payload.get("transcript_path"), payload.get("prompt_id")
    if not path or not os.path.exists(path):
        return "unknown", set()
    started = False
    source = "unknown"
    last = "unknown"
    ids = set()
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if '"user"' not in line and "queued_command" not in line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if row.get("isSidechain"):
                continue
            if row.get("type") == "attachment":
                a = row.get("attachment") or {}
                if a.get("type") != "queued_command":
                    continue
                text, queued = text_of(a.get("prompt")), True
            elif row.get("type") == "user":
                text, queued = text_of((row.get("message") or {}).get("content")), False
            else:
                continue
            if not text.strip():
                continue
            channel = CHANNEL in text if queued else text.lstrip().startswith(CHANNEL)
            if row.get("isCompactSummary"):
                continue  # the summary after a compact: written by the model, typed by nobody
            if not channel and (row.get("isMeta") or row.get("turnCompanion")):
                continue  # a note of Claude Code itself, nobody typed it
            if not queued:
                last = "channel" if channel else "terminal"
            if not started and pid and row.get("promptId") == pid:
                started, source = True, "channel" if channel else "terminal"
            elif channel and (started or queued):
                source = "channel" if started else source
                last = "channel"
            if started and channel:
                ids |= message_ids(text)
    if started:
        return source, ids
    return ("unknown" if pid else last), set()


def inside(path, folders):
    real = os.path.realpath(path)
    return any(real == f or real.startswith(f + os.sep) for f in folders)


def readable(root, cfg):
    """Real paths of the knowledge. A link directly inside a source counts as part of it."""
    out = []
    for src in cfg.get("knowledge", []):
        p = os.path.join(root, src["path"])
        out.append(os.path.realpath(p))
        if os.path.isdir(p):
            out += [os.path.realpath(e.path) for e in os.scandir(p) if e.is_symlink()]
    return out


def check_read(tool, args, root, cfg, ids):
    target = args.get("file_path") if tool == "Read" else args.get("path")
    names = ", ".join(s["path"] for s in cfg.get("knowledge", []))
    if not target:
        deny("Say where to look: pass path. You may read: %s" % names)
    pattern = str(args.get("pattern") or "") if tool == "Glob" else str(args.get("glob") or "")
    # Also inside braces: {/etc/*,x} is two patterns, and one of them leaves.
    if ".." in pattern or re.search(r"(^|[{,])\s*[/~]", pattern):
        deny("The pattern leaves the folder. You may read: %s" % names)
    path = os.path.join(root, os.path.expanduser(str(target)))
    if inside(path, [os.path.realpath(os.path.join(root, "inbox"))]):
        # Files people sent: one at a time, and only those of the messages of this turn.
        # Their names start with the message_id (read_file in src/channel.ts).
        name = os.path.basename(os.path.realpath(path))
        if tool != "Read":
            deny("Open a file with Read, at the path that read_file gave you.")
        if ids and not any(name.startswith(i + "_") for i in ids):
            deny("This file came with another message. Ask the person to send it again.")
    elif not inside(path, readable(root, cfg)):
        deny("Closed while you answer a chat message. You may read: %s, and files people sent." % names)


def main():
    payload = json.load(sys.stdin)
    tool = str(payload.get("tool_name") or "")
    source, ids = turn_source(payload)
    if tool.startswith(OURS):
        # What is sent is checked in the server, where nothing can go around it.
        # Here only: a chat turn answers the messages of this turn and no older ones.
        ref = str((payload.get("tool_input") or {}).get("message_id") or "")
        if source == "channel" and ids and ref not in ids:
            deny("While you answer a chat message you can use only the message_id of this turn: %s." % ", ".join(sorted(ids)))
        return
    live = os.environ.get("AGENT_LIVE") == "1"
    # Cannot tell who started the turn: closed in the live agent, open in the
    # session where you repair things.
    if source == "terminal" or (source == "unknown" and not live):
        return

    root = os.environ.get("CLAUDE_PROJECT_DIR") or payload.get("cwd") or os.getcwd()
    with open(os.path.join(root, "agent.config.json"), encoding="utf-8") as fh:
        cfg = json.load(fh)
    if tool in READS:
        check_read(tool, payload.get("tool_input") or {}, root, cfg, ids)
    elif tool not in ALWAYS and tool not in cfg.get("extraChannelTools", []):
        deny("%s is closed while you answer a chat message. Answer from what you know, or say that you cannot do this here." % tool)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:
        deny("The turn gate failed (%s: %s), so this call is refused. Tell the person who runs you." % (type(e).__name__, e))
