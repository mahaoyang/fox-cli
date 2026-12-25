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
print("PASS: bundled channel-bridge read commands and refresh options")
PY
