// CLI command catalogs, reviewed 2026-10-28. Keep provider entries separate.
// Sources: https://learn.chatgpt.com/docs/developer-commands?surface=cli
//          https://kiro.dev/docs/reference/slash-commands/
// This is completion metadata; CLI-native commands still depend on the active transport.
const entries = text => text.trim().split('\n').map(line => {
  const [name, description] = line.split('|');
  return { name: '/' + name, description };
});
const catalogs = {
  codex: entries(`
model|切换模型和推理深度
permissions|调整执行权限
approve|审批执行请求
agents|查看代理和子代理
status|查看会话状态
ide|选择 IDE 连接
keymap|查看快捷键
vim|切换 Vim 编辑模式
setup-default-sandbox|配置默认沙箱
apps|管理应用连接
plugins|浏览和管理插件
hooks|管理执行钩子
rename|重命名会话
archive|归档会话
delete|删除会话
compact|压缩上下文
diff|查看代码差异
copy|复制最近回复
quit|退出 CLI
exit|退出 CLI
experimental|管理实验功能
memories|管理记忆
skills|查看可用技能
import|导入会话
feedback|提交反馈
init|生成 AGENTS.md 项目说明
logout|退出登录
mcp|查看 MCP 工具和连接
mention|引用文件或资源
plan|切换规划模式
goal|管理持续任务目标
ps|查看后台任务
stop|停止任务
fork|分叉当前会话
app|打开桌面应用
side|开启旁支会话
btw|发起旁支提问
resume|恢复历史会话
new|新建会话
review|启动代码审查
usage|查看用量
statusline|配置状态栏
context|查看上下文
limits|查看额度限制
theme|切换主题
pets|管理宠物
export|导出会话
recap|回顾会话
cd|切换工作目录
pwd|查看当前目录
worktree|管理 Git 工作树
warnings|查看警告
raw|切换原始输出
config|查看配置
`),
  kiro: entries(`
context|管理上下文文件
quit|退出 CLI
exit|退出 CLI
q|退出 CLI
model|选择模型
settings|管理 CLI 设置
agent|管理自定义代理
agents|查看代理
upgrade-agent|升级代理配置
spawn|启动子代理
chat|管理和恢复聊天
fullscreen|切换全屏模式
sessions|管理会话历史
session-id|查看会话 ID
save|保存会话
load|加载会话
editor|在外部编辑器编写消息
reply|回复指定内容
checkpoint|管理工作区检查点
plan|规划任务
spec|管理规格任务
guide|查看使用指南
knowledge|管理知识库
compact|压缩上下文
paste|粘贴内容
tools|查看和管理工具
acceptall|信任所有工具
prompts|管理自定义提示词
hooks|管理上下文钩子
usage|查看用量
mcp|管理 MCP 服务器
config|管理配置与技能
powers|管理 Powers 扩展
theme|切换主题
title|设置会话标题
copy|复制最近回复
transcript|查看或导出对话记录
code|管理代码智能
lsp-logs|查看语言服务日志
experiment|管理实验功能
tangent|开启或合并旁支会话
todos|查看待办事项
todo|管理待办事项
issue|报告问题
logdump|导出诊断日志
autonomous|切换自主执行模式
sandbox|管理沙箱
effort|设置推理深度
workflow|运行和管理工作流
goal|管理持续任务目标
rewind|回退对话
changelog|查看更新记录
skills|查看可用技能
`),
};
export function cliCommands({ provider = 'kiro', compact = false, modes = [], advertised = [] } = {}) {
  const commands = new Map();
  const add = command => {
    const name = '/' + String(command.name || '').trim().replace(/^\/+/, '');
    if (name === '/') return;
    const previous = commands.get(name);
    commands.set(name, { name, description: command.description || previous?.description || '' });
  };
  [
    { name: '/help', description: '查看命令' },
    { name: '/clear', description: '归档当前对话并新建会话' },
    { name: '/model', description: '切换模型' },
    ...(catalogs[provider] || []),
    ...(compact ? [{ name: '/compact', description: '压缩上下文' }] : []),
    ...modes.map(m => ({ name: `/mode ${m.id}`, description: m.name || '' })),
    ...advertised,
  ].forEach(add);
  return [...commands.values()];
}
export function searchCommands(commands, query, limit = 5) {
  const q = query.replace(/^\//, '').toLowerCase().trim();
  return commands.map((command, index) => {
    const name = command.name.slice(1).toLowerCase();
    const rank = !q || name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : command.description.toLowerCase().includes(q) ? 3 : 4;
    return { command, rank, index };
  }).filter(c => c.rank < 4).sort((a, b) => a.rank - b.rank || a.index - b.index).slice(0, limit).map(c => c.command);
}
export function initSlashSearch({ input, commands, providerName }) {
  const menu = document.createElement('div');
  menu.id = 'slash-search'; menu.className = 'slash-search hidden';
  input.closest('.composer').append(menu);
  input.setAttribute('aria-controls', 'slash-options');
  input.setAttribute('aria-autocomplete', 'list');
  let candidates = [], active = 0;
  function close() {
    menu.classList.add('hidden'); input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
  }
  function choose(index) {
    if (!candidates[index]) return;
    input.value = candidates[index].name + ' ';
    input.focus(); input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new Event('input', { bubbles: true })); close();
  }
  function paint() {
    menu.replaceChildren();
    const heading = document.createElement('div'); heading.className = 'slash-heading';
    heading.textContent = `${providerName()} 命令`;
    const hint = document.createElement('span'); hint.textContent = '↑↓ 选择 · Enter / Tab 补全'; heading.append(hint); menu.append(heading);
    const list = document.createElement('div'); list.id = 'slash-options'; list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', '快捷命令'); menu.append(list);
    candidates.forEach((command, i) => {
      const row = document.createElement('button'); row.type = 'button'; row.id = `slash-option-${i}`;
      row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(i === active));
      const name = document.createElement('b'); name.textContent = command.name;
      const description = document.createElement('span'); description.textContent = command.description;
      row.append(name, description); row.onpointerdown = event => { event.preventDefault(); choose(i); }; list.append(row);
    });
    if (!candidates.length) { const empty = document.createElement('p'); empty.textContent = '没有匹配的命令'; list.append(empty); }
    menu.classList.remove('hidden'); input.setAttribute('aria-expanded', 'true');
    if (candidates.length) input.setAttribute('aria-activedescendant', `slash-option-${active}`);
    else input.removeAttribute('aria-activedescendant');
  }
  function refresh() {
    if (document.activeElement !== input || input.disabled || !/^\/[^\n]*$/.test(input.value) || /\s$/.test(input.value) || input.selectionStart !== input.value.length) return close();
    candidates = searchCommands(commands(), input.value); active = 0; paint();
  }
  input.addEventListener('input', event => { if (!event.isComposing) refresh(); });
  input.addEventListener('compositionstart', close);
  input.addEventListener('compositionend', refresh);
  input.addEventListener('focus', refresh);
  input.addEventListener('click', refresh);
  input.addEventListener('blur', close);
  input.addEventListener('keydown', event => {
    if (event.isComposing || menu.classList.contains('hidden') || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) return;
    if (!candidates.length && event.key !== 'Escape') return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.key === 'Escape') close();
    else if (event.key === 'Enter' || event.key === 'Tab') choose(active);
    else { active = (active + (event.key === 'ArrowDown' ? 1 : -1) + candidates.length) % candidates.length; paint(); }
  }, true);
  return { refresh, close };
}
