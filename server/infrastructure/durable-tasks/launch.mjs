// Invoke with a Fox-issued socket and capability, passing the task declaration on stdin.
import http from 'node:http';

const expert = process.argv[4] === '--expert';
if (expert && process.argv.at(-1) === '--help') {
  console.log('从 stdin 传 JSON。用 {"action":"help"} 查目录，传 topic 查参数、示例和相关操作。');
  process.exit(0);
}
if (process.argv.at(-1) === '--help') {
  console.log(`用于 Fox 托管后台任务，退出 Fox 时一并停止。
在 Bash 前台运行启动命令，去掉 --help，保留原有参数。
从 stdin 传 JSON，字段为 requestId（UUID，重试沿用）、toolId、kind（render|preview|job）、title、command、args[]。
依赖即时结果、凭据或交互的步骤沿用普通执行。预览在宿主内前台常驻，用独立且有时限的探测确认就绪。
登记后由 Fox 面板跟踪，避免重复启动。该任务完成时不会自动唤起新一轮。`);
  process.exit(0);
}

try {
  const [socketPath, capability] = process.argv.slice(2);
  if (!socketPath || !capability) throw new Error('缺少 Fox 会话启动凭据');
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 256 * 1024) throw new Error(expert ? '专家请求超过 256 KiB，请分批发送' : '任务声明过长');
    chunks.push(chunk);
  }
  const result = await new Promise((resolve, reject) => {
    const req = http.request({ socketPath: '\0' + socketPath, method: 'POST', headers: { authorization: capability } }, async response => {
      try {
        response.setEncoding('utf8');
        let raw = '';
        for await (const chunk of response) raw += chunk;
        const data = JSON.parse(raw);
        if (response.statusCode !== 200) return reject(new Error(data.error));
        resolve(data);
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.setTimeout(expert ? 60000 : 15000, () => req.destroy(new Error(expert
      ? '专家操作结果未确认，请先查询当前状态，勿重复提交'
      : 'Fox 确认超时，请使用相同 requestId 核对登记')));
    req.end(Buffer.concat(chunks));
  });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
