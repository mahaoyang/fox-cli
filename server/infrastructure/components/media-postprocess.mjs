import fs from 'node:fs';
import path from 'node:path';
import { createWheelRuntime } from './shared/python-venv.mjs';

const toolId = 'builtin:media-postprocess';

function buildMediaPostprocessContract(binPath) {
  return `# media-postprocess (Fox CLI 内置运行时)

图像、音频、视频的元数据剥离、抗 AI 水印扰动与重编码导出工具（Protocol v1.0，由 Fox CLI 内置托管）。

## 1. 调用方式（必须严格遵守）

所有命令必须使用 Fox CLI 托管的虚拟环境，**不要**依赖系统 PATH：

- **可执行文件**：\`${binPath}\`
- **推荐统一加 \`--envelope\`**（或设置 \`MEDIA_POSTPROCESS_ENVELOPE=1\`）：stdout 仅输出结构化 JSON（\`{ ok, protocol, data | error }\`）。

## 2. 环境变量

| 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| \`MEDIA_POSTPROCESS_FFMPEG\` | \`ffmpeg\` 可执行文件路径覆盖 | \`ffmpeg\` |
| \`MEDIA_POSTPROCESS_FFPROBE\` | \`ffprobe\` 可执行文件路径覆盖 | \`ffprobe\` |
| \`MEDIA_POSTPROCESS_OUTPUT_DIR\` | 未指定 \`-o/--output\` 时的默认输出目录 | 输入文件所在目录 |
| \`MEDIA_POSTPROCESS_ENVELOPE\` | 设为 \`1\` 时默认启用统一 JSON 信封输出 | \`0\` |

## 3. 子命令速查

- **能力探测**：
  \`\`\`bash
  "${binPath}" --envelope manifest
  \`\`\`
- **媒体流信息探测**：
  \`\`\`bash
  "${binPath}" --envelope probe <input_file>
  \`\`\`
- **图像后处理**（保留原尺寸和构图，去元数据并导出 JPEG）：
  \`\`\`bash
  "${binPath}" --envelope image <input_image> [-o <output.jpg>] [--edge-pixels 4]
  \`\`\`
  默认保留原边缘。指定边缘宽度后，从相邻画面镜像填补四边，保持原画布。
- **音频后处理**（auto/speech/music 分流、rubberband 变速变调、声学/M/S 扰动、2-pass loudnorm、转 pcm_s24le WAV）：
  \`\`\`bash
  "${binPath}" --envelope audio <input_audio> [-o <output.wav>]
  \`\`\`
- **视频后处理**（时空扰动 + lenscorrection + 条件 hqdn3d + fps=24 + 预设滤镜 + H.264/AAC MP4 导出）：
  \`\`\`bash
  "${binPath}" --envelope video <input_video> [-o <output.mp4>]
  \`\`\`

## 4. 退出码约定

- \`0\` (\`OK\`)：成功
- \`2\` (\`INVALID_ARGS\`)：参数不合法或不支持的文件扩展名
- \`10\` (\`INPUT_NOT_FOUND\`)：输入文件不存在
- \`11\` (\`FFMPEG_MISSING\`)：缺少 \`ffmpeg\`、\`ffprobe\` 或 H.264 编码器
- \`12\` (\`FFMPEG_FAILED\`)：FFmpeg / FFprobe 执行失败
- \`1\` (\`INTERNAL_ERROR\`)：其他内部错误

> 提示：任意子命令均可执行 \`"${binPath}" <subcommand> --help\` 查看完整参数。
`;
}

export function createMediaPostprocessComponent({ ROOT, DATA }) {
  const homeDir = path.join(DATA, 'media-postprocess');
  const contractPath = path.join(homeDir, 'CONTRACT.md');
  const runtime = createWheelRuntime({
    wheelDir: path.join(ROOT, 'vendor', 'media-postprocess'), venvDir: path.join(homeDir, 'venv'),
    command: 'media-postprocess', pipArgs: ['--no-deps'],
  });

  try {
    fs.mkdirSync(homeDir, { recursive: true });
    const content = buildMediaPostprocessContract(runtime.binary);
    if (!fs.existsSync(contractPath) || fs.readFileSync(contractPath, 'utf8') !== content) {
      fs.writeFileSync(contractPath, content, 'utf8');
    }
  } catch {
    // ignore write errors
  }
  // A missing Python only leaves the tool unavailable.
  void runtime.ensureInstalled().catch(() => {});

  return {
    id: toolId,
    describe() {
      const ready = fs.existsSync(runtime.binary);
      return {
        id: toolId,
        name: 'media-postprocess',
        displayName: '媒体后处理',
        path: homeDir,
        description: ready
          ? 'Fox 内置媒体后处理工具（图像/音频/视频去元数据、扰动与重编码）'
          : 'Fox 内置媒体后处理工具（正在后台初始化…）',
        contractPath: fs.existsSync(contractPath) ? contractPath : '',
        exists: ready,
        builtin: true,
      };
    },
  };
}
