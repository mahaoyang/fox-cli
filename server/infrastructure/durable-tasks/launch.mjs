// Invoke with a Fox-issued socket and capability, passing the task declaration on stdin.
import http from 'node:http';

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
