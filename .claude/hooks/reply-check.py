#!/usr/bin/env python3
"""
Reply check (Stop hook): no message to the agent stays without an answer.

A model sometimes writes a good answer and then forgets to send it. On your
screen it looks finished; the person in the chat sees nothing. This hook runs
when the agent wants to end its turn and holds it back once if

  - a message addressed to it got no reply and no reaction, or
  - it wrote something about a message it only listened to, without sending it
    and without saying "Staying quiet".

This is a reminder and not a wall, so when it fails, it lets the turn end.
"""

import json
import os
import re
import sys

ANSWER = re.compile(r"^mcp__agent__(reply|react)$")
CHANNEL = '<channel source="agent"'
ATTR = re.compile(r'(\w+)="([^"]*)"')


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(str(b.get("text", "")) for b in content if isinstance(b, dict) and b.get("type") == "text")
    return ""


def blocks(content, kind):
    return [b for b in content if isinstance(b, dict) and b.get("type") == kind] if isinstance(content, list) else []


def messages_in(text):
    """The opening tags of the channel messages in a prompt, as dictionaries."""
    out = []
    for part in text.split(CHANNEL)[1:]:
        tag = dict(ATTR.findall(part.split(">\n", 1)[0]))
        if tag.get("message_id"):
            out.append(tag)
    return out


def missing(payload):
    path, pid = payload.get("transcript_path"), payload.get("prompt_id")
    if not path or not os.path.exists(path):
        return None
    rows = []
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue

    start = next((i for i, r in enumerate(rows) if pid and r.get("type") == "user" and r.get("promptId") == pid), None)
    if start is None:
        return None
    waiting, calls, failed, last_text = {}, {}, set(), ""
    for r in rows[start:]:
        if r.get("isSidechain"):
            continue
        content = (r.get("message") or {}).get("content")
        if r.get("type") == "attachment" and (r.get("attachment") or {}).get("type") == "queued_command":
            for t in messages_in(text_of(r["attachment"].get("prompt"))):
                waiting[t["message_id"]] = t
        elif r.get("type") == "user":
            failed |= {b.get("tool_use_id") for b in blocks(content, "tool_result") if b.get("is_error")}
            text = text_of(content)
            if text.lstrip().startswith(CHANNEL):
                for t in messages_in(text):
                    waiting[t["message_id"]] = t
        elif r.get("type") == "assistant":
            for b in blocks(content, "tool_use"):
                if ANSWER.match(b.get("name", "")):
                    calls[b.get("id")] = str((b.get("input") or {}).get("message_id"))
            last_text = text_of(content).strip() or last_text

    answered = {ref for call, ref in calls.items() if call not in failed}
    open_ones = [t for ref, t in waiting.items() if ref not in answered]
    addressed = [t for t in open_ones if t.get("addressed") == "true"]
    if addressed:
        names = ", ".join("%s (%s)" % (t["message_id"], t.get("user", "?")) for t in addressed)
        why = " Your last try failed: read the error and fix the call." if failed & set(calls) else ""
        return "Nobody has seen an answer to: %s. Send it with the reply tool, also when the answer is no.%s" % (names, why)
    if open_ones and not answered and last_text and not last_text.lower().startswith("staying quiet"):
        return 'You wrote an answer but did not send it. Send it with the reply tool, or say "Staying quiet".'
    return None


if __name__ == "__main__":
    try:
        data = json.load(sys.stdin)
        reason = None if data.get("stop_hook_active") else missing(data)
    except Exception as e:
        sys.stderr.write("reply-check failed (%s), letting the turn end\n" % e)
        sys.exit(0)
    if reason:
        print(json.dumps({"decision": "block", "reason": reason}), flush=True)
        sys.stderr.write(reason + "\n")
        sys.exit(2)
