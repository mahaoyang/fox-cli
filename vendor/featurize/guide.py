"""Read the installed Featurize kit's context or selected guide sections."""

import argparse
import json
import os
from pathlib import Path
import pwd
import re
import shlex
import subprocess
import sys


TOPICS = {
    "rent": ("开一台机器",),
    "ssh": ("连上去 / 跑命令",),
    "release": ("关机 / 退还", "定时退还"),
    "renew": ("续费（仅长租）",),
    "ports": ("端口开到公网",),
    "dataset": ("数据集",),
    "errors": ("出错时",),
}


def select_sections(markdown, topic):
    parts = re.split(r"^##[ \t]+([^\r\n]+)\r?\n", markdown, flags=re.MULTILINE)
    sections = dict(zip((title.strip() for title in parts[1::2]), parts[2::2]))
    titles = ("红线", *TOPICS[topic])
    if any(title not in sections for title in titles):
        raise ValueError("官方指南章节已变化。请用 fz guide 核对所需章节。")
    return "\n\n".join(f"## {title}\n{sections[title].strip()}" for title in titles)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("topic", choices=("context", *TOPICS))
    topic = parser.parse_args().topic
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    cli = home / ".agents/skills/featurize/scripts/fz.py"
    if not cli.is_file():
        parser.exit(1, "请先在 WSL 安装并连接 Featurize 官方技能。\n")

    command = "context" if topic == "context" else "guide"
    try:
        result = subprocess.run(
            [sys.executable, str(cli), command, "--json"],
            env={**os.environ, "HOME": str(home)},
            capture_output=True, text=True, check=True, timeout=30,
        )
        if topic == "context":
            print(result.stdout, end="")
            return
        guide = json.loads(result.stdout)
        markdown = guide["markdown"]
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        parser.exit(1, f"无法读取 Featurize {command}，请检查连接或用官方 fz 核对。\n")

    try:
        sections = select_sections(markdown, topic)
    except (TypeError, ValueError):
        parser.exit(1, "无法识别所选官方指南章节，请用 fz guide 核对。\n")
    source = "本地缓存" if guide.get("source") == "cache" else "服务端"
    cli_command = f"python3 {shlex.quote(str(cli))}"
    print(f"官方指南来源：{source}\n在以下示例中，fz 指 {cli_command}\n\n{sections}")


if __name__ == "__main__":
    main()
