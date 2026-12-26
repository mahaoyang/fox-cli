#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
wheels=(vendor/channel-bridge/*.whl)
[[ ${#wheels[@]} == 1 && -f ${wheels[0]} ]] || { echo "需要唯一的 channel-bridge wheel" >&2; exit 1; }
sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
uv --no-config venv --quiet "$sandbox/env"
uv --no-config pip install --quiet --python "$sandbox/env/bin/python" "${wheels[0]}"
"$sandbox/env/bin/python" -I - <<'PY'
from channel_bridge.cli import build_parser
from channel_bridge.write_queue import turn
from channel_bridge.sync import READS

parser = build_parser()
cases = [
    "video list ch --limit 0",
    "video get ch --video-id a,b",
    "video captions ch --video-id a",
    "playlist list ch",
    "playlist items ch PL",
]
seen = set()
for case in cases:
    args = parser.parse_args([*case.split(), "--refresh"])
    assert args.channel_id == "ch" and args.refresh, case
    seen.add((args.group, args.action))
assert seen == READS, seen ^ READS
for command in ("video update ch --video-id v", "playlist update ch PL"):
    args = parser.parse_args([*command.split(), "--title", "test", "--if-revision", "rev"])
    assert args.if_revision == "rev"
assert parser.parse_args("channel languages ch --episode-id 42".split()).episode_id == 42
assert parser.parse_args("video update ch --video-id v --caption en=test.srt --preview".split()).preview
assert parser.parse_args("video publish --manifest test.json --if-language-plan p".split()).if_language_plan == "p"
print("PASS: bundled channel-bridge read commands and refresh options")
PY

# Exercise the installed entry in an empty home. No user credentials or remote API.
export CHANNEL_BRIDGE_HOME="$sandbox/home" CHANNEL_BRIDGE_DB_PATH="$sandbox/db.sqlite3"
export CHANNEL_BRIDGE_DATA_DIR="$sandbox/home/data"
export CHANNEL_BRIDGE_ENVELOPE=1
unset CHANNEL_BRIDGE_USER_CONFIRMED
"$sandbox/env/bin/python" -I - <<'PY'
import json
import os
from pathlib import Path
import subprocess
import sys

executable = Path(sys.executable).with_name("channel-bridge")
home = Path(os.environ["CHANNEL_BRIDGE_HOME"])
home.mkdir()
(home / "host-managed").write_text("fox-channel")
def channel(*args, confirmed=False):
    env = dict(os.environ)
    if confirmed:
        env["CHANNEL_BRIDGE_USER_CONFIRMED"] = "1"
    proc = subprocess.run([executable, "channel", *args], env=env, capture_output=True, text=True, timeout=20)
    return json.loads(proc.stdout)

assert channel("add", "demo", "--name", "demo")["ok"]
state = channel("languages", "demo")["data"]
assert all(rule["mode"] == "off" and not rule["publish"] for rule in state["policy"].values())
change = ("languages", "demo", "--revision", state["revision"], "--set", '{"original":{"mode":"draft"}}')
assert not channel(*change)["ok"]
updated = channel(*change, confirmed=True)["data"]
assert updated["policy"]["original"] == {"mode": "draft", "publish": False}
assert channel(*change, confirmed=True)["error"]["code"] == "EDIT_CONFLICT"
print("PASS: isolated language defaults, host authorization and revision checks")
PY
