#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
wheels=(vendor/channel-bridge/*.whl)
[[ ${#wheels[@]} == 1 && -f ${wheels[0]} ]] || { echo "需要唯一的 channel-bridge wheel" >&2; exit 1; }

# Test the installed artifact, not a sibling checkout. Keep all state in the fixture.
sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
export CHANNEL_BRIDGE_HOME="$sandbox/channel-bridge" CHANNEL_BRIDGE_DB_PATH="$sandbox/db.sqlite3"
export CHANNEL_BRIDGE_DATA_DIR="$CHANNEL_BRIDGE_HOME/data" CHANNEL_BRIDGE_ENVELOPE=1
unset CHANNEL_BRIDGE_USER_CONFIRMED
envdir="$CHANNEL_BRIDGE_HOME/venv"
uv --no-config venv --quiet "$envdir"
uv --no-config pip install --quiet --python "$envdir/bin/python" "${wheels[0]}"
printf '%s:sha256:%s' "$(basename "${wheels[0]}")" "$(sha256sum "${wheels[0]}" | cut -d' ' -f1)" > "$envdir/.installed-wheel"
echo fox-channel > "$CHANNEL_BRIDGE_HOME/host-managed"
"$envdir/bin/python" -I - "$sandbox" "${1:-node}" <<'PY'
import json, subprocess, sys
from pathlib import Path
from unittest.mock import patch
from channel_bridge import cli, memory, publisher, youtube_api
from channel_bridge.sync import READS

root = Path(sys.argv[1])
parser = cli.build_parser()
seen = set()
for command in ("video list ch --limit 0", "video get ch --video-id a,b", "video captions ch --video-id a",
                "playlist list ch", "playlist items ch PL"):
    args = parser.parse_args([*command.split(), "--refresh"])
    assert args.channel_id == "ch" and args.refresh
    seen.add((args.group, args.action))
assert seen == READS
for command in ("video update ch --video-id v", "playlist update ch PL"):
    assert parser.parse_args([*command.split(), "--if-revision", "rev"]).if_revision == "rev"
assert parser.parse_args("video update ch --video-id v --caption en=test.srt --preview".split()).preview
assert parser.parse_args("video publish --manifest test.json --if-language-plan p".split()).if_language_plan == "p"
assert "video update" in cli._dispatch(parser.parse_args("manifest --defaults video update".split()))["commands"]

memory.add_channel("demo", "demo", "UC", language="fr")
episode = memory.add_episode("demo", "original", youtube_video_id="old", summary="notes")
rebind = f"memory rebind demo --episode-id {episode['id']} --from-video-id old --video-id new".split()
assert cli._host_route(parser.parse_args(rebind))["channel_id"] == "demo"
replacement = {"id": "new", "snippet": {"channelId": "UC", "title": "revision", "description": "updated"},
               "status": {"privacyStatus": "private", "uploadStatus": "processed"}}
with patch.dict("os.environ", {"CHANNEL_BRIDGE_VIA_HOST": "demo"}), \
        patch.object(youtube_api, "get_access_token", return_value="mock"), \
        patch.object(youtube_api, "_read_items", return_value=[replacement]):
    assert cli._dispatch(parser.parse_args(rebind))["preview"]
    assert memory.list_episodes("demo")[0]["youtube_video_id"] == "old"
    assert cli._dispatch(parser.parse_args([*rebind, "--apply"]))["changed"]
    row, = memory.list_episodes("demo")
    assert (row["id"], row["youtube_video_id"], row["summary"]) == (episode["id"], "new", "notes")

item = {"id": "v", "snippet": {"channelId": "UC", "defaultLanguage": "zh-Hans"},
        "localizations": {"zh-Hant": {"title": "原理", "description": "简介"}}}
with patch.object(youtube_api, "get_access_token", return_value="mock"), patch.object(
        youtube_api, "video_languages", return_value=item), patch.object(youtube_api, "update_video") as update:
    plan = publisher.update_video_job("demo", "v", localizations={"zh-Hant": {"title": "原理是什麼"}},
                                      preview=True)["language_plan"]
    assert not plan["blocked"] and plan["preserved"] == {"zh-Hant": ["description"]}
    update.assert_not_called()

# One real Fox invocation covers routing, installation stamp and option forwarding.
clip = root / "clip.mp4"
clip.touch()
output = subprocess.check_output([
    sys.argv[2], "server/infrastructure/components/channel-bridge/launcher.mjs", Path.cwd(), root,
    "video", "upload", "demo", "--file", clip, "--title", "test", "--dry-run", "--no-default-lang", "--no-notify"
], timeout=20)
plan = json.loads(output)["data"]["payload"]["language_plan"]
assert not plan["actions"] and not plan["blocked"]
assert plan["decisions"]["default_language"] == {"source": "explicit", "value": None}
assert plan["decisions"]["notify_subscribers"] == {"source": "explicit", "value": False}
print("PASS: bundled channel CLI, episode rebind, targeted translation preview and Fox option forwarding")
PY
