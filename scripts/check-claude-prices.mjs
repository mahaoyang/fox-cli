import { execFileSync, spawn } from 'node:child_process';
import { claudeControl } from '../server/infrastructure/providers/claude-control.mjs';
import { claudeModelPrice } from '../public/components/model-pricing/claude-pricing.js';

const errors = new Set();
const url = 'https://platform.claude.com/docs/en/about-claude/pricing.md';
let markdown;
try {
  markdown = execFileSync('curl', ['-fsSL', '--max-time', '15', url], { encoding: 'utf8' });
} catch {
  console.warn('无法读取 Claude 官方价格，跳过在线比对');
}
if (markdown !== undefined) {
  // Only the standard table. Batch and fast mode repeat the same model names.
  const table = markdown.match(/^\| Model \| Base input tokens \|.*\n((?:\|.*\n)+)/m)?.[1] || '';
  const checked = new Set();
  for (const line of table.split('\n')) {
    const [, name, input, , , hit, output] = line.split('|').map(cell => cell.trim());
    if (!name?.startsWith('Claude ') || name.includes('for prompts over')) continue;
    const id = name.split(' (')[0].toLowerCase().replace(/[ .]/g, '-');
    const expected = [input, output, hit].map(cell => Number(cell?.match(/^\$([\d.]+) \/ MTok(?:<sup>\d+<\/sup>)?$/)?.[1]));
    if (!expected.every(Number.isFinite)) throw new Error('无法解析 Claude 标准价格行 ' + line);
    const actual = claudeModelPrice({ value: id });
    if (!actual || expected.some((price, i) => price !== actual[i])) errors.add(id + ' 官方价格 ' + JSON.stringify(expected) + '，本地 ' + JSON.stringify(actual));
    checked.add(id);
  }
  if (!checked.size) throw new Error('未找到 Claude 标准价格表，请检查 ' + url);
  console.log('已比对 Claude 官方标准价格，共 ' + checked.size + ' 个模型');
}

try {
  const child = spawn('claude', ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence']);
  const { models } = await claudeControl(child, 'initialize');
  if (!models?.length) throw new Error('模型列表为空');
  for (const model of models) {
    const id = model.resolvedModel || model.value;
    if (/^claude-.*\d/i.test(id) && !claudeModelPrice(model)) errors.add(id + ' 缺少 CLI 模型价格');
  }
  console.log('已检查 Claude Code 返回的 ' + models.length + ' 个选项');
} catch (error) {
  console.warn('无法检查本机 Claude Code 模型列表，' + error.message);
}
if (errors.size) throw new Error('请更新 public/components/model-pricing/claude-pricing.js\n' + [...errors].join('\n'));
