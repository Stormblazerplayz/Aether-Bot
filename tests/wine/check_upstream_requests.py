"""Checks the requests upstream_computer_test.exe sent to fake_computer_api.py (requests.jsonl in OUTDIR)."""
import json
import sys

reqs = [json.loads(l) for l in open(sys.argv[1] + "/requests.jsonl")]
ok = True


def check(name, cond):
    global ok
    ok = ok and cond
    print(("PASS " if cond else "FAIL ") + name)


def tool_types(r):
    return [t.get("type") or t.get("name") for t in r.get("tools", [])]


plain = [r for r in reqs if "[plain]" in str(r["messages"][0]["content"])]
comp = [r for r in reqs if "[computer] do it" in str(r["messages"][0]["content"])]
bg = [r for r in reqs if "[computer] background" in str(r["messages"][0]["content"])]
again = [r for r in reqs if "[computer] again" in str(r["messages"][0]["content"])]
check("1 plain request, then 7 rounds each (6 calls and an answer) for computer, background and off", (len(plain), len(comp), len(bg), len(again)) == (1, 7, 7, 7))
check("off by default: no computer tool offered", "computer_toolset_20260801" not in tool_types(plain[0]))
check("off by default: the system prompt is untouched", plain[0]["system"] == "You are Aether.")
first = comp[0]
check("on: the computer toolset is offered as Claude's own definition",
      {"type": "computer_toolset_20260801"} in first["tools"])
check("on: the toolset entry has no name or size fields", all(set(t) == {"type"} for t in first["tools"] if t.get("type") == "computer_toolset_20260801"))
check("on: the system prompt says how to behave and keeps the original text",
      first["system"].startswith("You are Aether.") and "Stop" in first["system"] and "40 actions" in first["system"])
check("no internal flags leak to the API", all("aetherNoComputer" not in r and "aetherToolsOnly" not in r for r in reqs))

second = comp[1]
assistant = second["messages"][1]
tu = [b for b in assistant["content"] if b["type"] == "tool_use"][0]
check("the model's call is sent back as it was (name + toolset_name + input)",
      tu["name"] == "left_click" and tu["toolset_name"] == "computer" and tu["input"] == {"coordinate": [5, 6]})
res = second["messages"][2]["content"][0]
check("the result carries toolset_name and the tool_use id", res["type"] == "tool_result" and res["toolset_name"] == "computer" and res["tool_use_id"] == "toolu_0")
check("the result has text and a base64 JPEG picture",
      [c["type"] for c in res["content"]] == ["text", "image"] and res["content"][1]["source"]["media_type"] == "image/jpeg" and res["content"][1]["source"]["type"] == "base64")
check("no is_error on a good result", "is_error" not in res)

last = comp[-1]
import base64
kept = []
images = 0
removed = 0
for m in last["messages"]:
    if m["role"] == "user" and isinstance(m["content"], list):
        for b in m["content"]:
            if b["type"] == "tool_result" and isinstance(b["content"], list):
                for c in b["content"]:
                    images += c["type"] == "image"
                    if c["type"] == "image":
                        kept.append(base64.b64decode(c["source"]["data"]).decode())
                    removed += c["type"] == "text" and "older screenshot" in c["text"]
check("the last request keeps only the newest 3 pictures", images == 3)
check("and the 3 older ones were replaced by a note", removed == 3)
check("the pictures kept are the newest three, in order", kept == ["FAKEJPEG-4", "FAKEJPEG-5", "FAKEJPEG-6"])

for name, group in (("background step", bg), ("switched off again", again)):
    check(name + ": the computer tool is never offered", all("computer_toolset_20260801" not in tool_types(r) for r in group))
    check(name + ": the system note is not added", all(r["system"] == "You are Aether." for r in group))
    refused = [b for m in group[1]["messages"] if m["role"] == "user" and isinstance(m["content"], list) for b in m["content"] if b["type"] == "tool_result"]
    check(name + ": the model's calls get 'not available' errors", refused and all(b.get("is_error") and "not available" in b["content"] for b in refused))
sys.exit(0 if ok else 1)
