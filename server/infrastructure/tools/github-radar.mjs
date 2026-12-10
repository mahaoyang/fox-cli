import fs from 'node:fs';
import path from 'node:path';

const toolId = 'local:github-radar';
const contract = directory => `# github-radar 趋势雷达（本机项目）

目录：\`${directory}\`。命令都在该目录下用 \`python3\` 执行。用途只有两类：更新数据、读取数据。

## 读取（默认先读，不联网）

| 主题 | 数据库（只读打开） | 报告 |
| --- | --- | --- |
| GitHub 仓库 | github/radar.sqlite3，另有 github/index.data.json | github/report.md |
| YouTube | youtube/yt.sqlite3，另有 youtube/index.data.json | youtube/report.md |
| Hugging Face | huggingface/hf_radar.sqlite3 | huggingface/report.md |
| 模型榜单 | leaderboards/lb_radar.sqlite3 | leaderboards/report.md |
| 上游信号 | signals/signals.sqlite3 | signals/report.md |
| 科技媒体 | media/media.sqlite3 | 无 |
| 全球事件 | news/news_radar.db | news/report.md |

回答时说明数据的采集时间。

## 更新（仅在用户要求，或数据过旧影响结论时）

只跑需要的主题：

- \`python3 github/radar.py --daily --html github/index.html --output github/report.md\`（另有定时任务，每天两次）
- \`python3 youtube/radar.py\`（消耗 YouTube API 配额，不要重复跑）
- \`python3 huggingface/radar.py\`、\`leaderboards/radar.py\`、\`signals/radar.py\`、\`media/radar.py\`、\`news/radar.py\`
- 只重建页面、不联网：\`python3 render_all.py\`

密钥由脚本自行读取，不要打开或输出 \`API-KEYS/\` 与 \`.env\`。
`;

export function createGithubRadarComponent({ DATA, directory }) {
  const contractPath = path.join(DATA, 'github-radar', 'CONTRACT.md');
  const content = contract(directory);
  if (!fs.existsSync(contractPath) || fs.readFileSync(contractPath, 'utf8') !== content) {
    fs.mkdirSync(path.dirname(contractPath), { recursive: true });
    fs.writeFileSync(contractPath, content, 'utf8');
  }
  return {
    id: toolId,
    describe: () => {
      if (!fs.existsSync(path.join(directory, 'github', 'radar.py')) || !fs.existsSync(contractPath)) return null;
      return {
        id: toolId,
        name: 'github-radar',
        displayName: '趋势雷达',
        path: directory,
        description: '本机趋势雷达：更新采集与读取数据',
        contractPath,
        exists: true,
        detected: true,
      };
    },
  };
}
