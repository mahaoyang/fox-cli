// Invoke with a Fox-issued socket and capability, passing the task declaration on stdin.
import http from 'node:http';

if (process.argv.at(-1) === '--help') {
  console.log(`用于 Fox 托管后台任务，可跨退出继续运行。
在 Bash 前台运行启动命令，去掉 --help，保留原有参数。
从 stdin 传 JSON，字段为 requestId（UUID，重试沿用）、toolId、kind（render|preview|job）、title、command、args[]。
依赖即时结果、凭据或交互的步骤沿用普通执行。预览在宿主内前台常驻，用独立且有时限的探测确认就绪。
登记后由 Fox 面板跟踪，避免重复启动。该任务完成时不会自动唤起新一轮。`);
  process.exit(0);
}

try {
  const [socketPath = process.env.FOX_BACKGROUND_SOCKET, capability = process.env.FOX_BACKGROUND_CAPABILITY] = process.argv.slice(2);
  if (!socketPath || !capability) throw new Error('缺少 Fox 会话启动凭据');
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 32768) throw new Error('任务声明过长');
    chunks.push(chunk);
  }
  const result = await new Promise((resolve, reject) => {
    const req = http.request({ socketPath: '\0' + socketPath, method: 'POST', headers: { authorization: capability } }, async response => {
      try {
        let raw = '';
        for await (const chunk of response) raw += chunk;
        const data = JSON.parse(raw);
        if (response.statusCode !== 200) return reject(new Error(data.error));
        resolve(data);
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('Fox 确认超时，请使用相同 requestId 核对登记')));
    req.end(Buffer.concat(chunks));
  });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
