import assert from 'node:assert/strict';
import { searchTabs } from '../public/features/navigation/tab-search.js';

const names = ['优化侧边栏界面', '修复登录超时问题', 'Fox 搜索目标', '发布 1.0.119', '音乐频道头像同步', 'Refactor queue runner', '会话 12', '重庆旅行攻略', '后端代码大整理', '前端代码大整理'];
const items = names.map(title => ({ title, hints: ['Claude 主号', 'fox-cli'] }));
const find = (query, list = items) => searchTabs(query, list).map(item => item.title);
const top = (query, name) => assert.equal(find(query)[0], name, `${query}: ${JSON.stringify(find(query))}`);

assert.deepEqual(find('  '), names);
for (const [query, name] of [
  // Any order, gaps, and words that were never in the name.
  ['界面优化', names[0]], ['优化界面', names[0]], ['登录修复', names[1]], ['修一下登录的问题', names[1]], ['目标 fox', names[2]], ['登入 超时', names[1]], ['头像 频道', names[4]],
  // Homophones, full pinyin, initials, mixtures, and either reading of a character.
  ['登陆', names[1]], ['sousuo', names[2]], ['ssmb', names[2]], ['dengl', names[1]], ['yhjm', names[0]], ['mubiao sousuo', names[2]], ['chongqing', names[7]], ['头像tongbu', names[4]],
  // Typos and partial words.
  ['refcator', names[5]], ['runer', names[5]], ['sosuo', names[2]], ['queue ref', names[5]], ['1.0.119', names[3]], ['119', names[3]],
]) top(query, name);

// A clear match comes first; near ones follow it, and equal ones keep their usual order.
assert.deepEqual(find('前端代码'), [names[9], names[8]]);
assert.deepEqual(find('代码大整理'), [names[8], names[9]]);
assert.deepEqual(find('fox'), [names[2]], 'a name beats the folder');
assert.deepEqual(find('claude'), names, 'the account is found when no name matches');
for (const query of ['视频剪辑', 'zzzz', 'kubernetes', '栏目', '!!!', '13']) assert.deepEqual(find(query), [], query);
// Fuller coverage of the name wins, whatever the list order.
assert.deepEqual(find('搜索', [{ title: '搜索框样式再调整' }, { title: '搜索' }]), ['搜索', '搜索框样式再调整']);

const many = Array.from({ length: 300 }, (_, i) => ({ title: `${names[i % 10]} ${names[(i * 7 + 3) % 10]} ${i}`, hints: ['Claude 主号', 'fox-cli'] }));
const started = performance.now();
for (const query of ['sousuomubiao', 'refcatorqueue', '修一下登录的问题']) searchTabs(query, many);
console.log('search 300 names ×3:', Math.round(performance.now() - started), 'ms');
