import assert from 'node:assert/strict';
import { normalizeFlow, latestFlow } from '../public/modules/flow-data.js';
const graph = { nodes: [{ id: 'a', title: '开始' }, { id: 'b', title: '分支一' }, { id: 'c', title: '分支二' }, { id: 'd', title: '汇合' }], edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'd' }, { from: 'c', to: 'd' }] };
assert.deepEqual(normalizeFlow(graph).levels, [0, 1, 1, 2]);
assert.throws(() => normalizeFlow({ ...graph, edges: [...graph.edges, { from: 'd', to: 'a' }] }), /循环/);
assert.throws(() => normalizeFlow({ ...graph, edges: [{ from: 'x', to: 'a' }] }), /不存在/);
assert.throws(() => normalizeFlow({ nodes: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] }), /唯一/);
const text = '```fox-flow\n' + JSON.stringify(graph) + '\n```';
assert.equal(latestFlow([{ role: 'user', text }]), null);
assert.equal(latestFlow([{ role: 'assistant', text: '第一步，第二步' }]), null);
assert.equal(latestFlow([{ role: 'assistant', text }, { role: 'assistant', text: '```fox-flow\n{"nodes":' }]).nodes.length, 4);
assert.equal(latestFlow([{ role: 'assistant', text: text + '\n```fox-flow\n{}\n```' }]).nodes.length, 4);
console.log('PASS: flow branching, merging, invalid references, cycles and explicit complete assistant blocks');

const outputs = normalizeFlow({ nodes: [{ id: 'delivery', title: '交付', artifacts: [{ label: '追加 take', path: '/tmp/成片/君に、おやすみ (1).mp4' }] }] });
assert.equal(outputs.nodes[0].artifacts[0].path, '/tmp/成片/君に、おやすみ (1).mp4');
assert.deepEqual(normalizeFlow(graph).nodes[0].artifacts, []);
assert.throws(() => normalizeFlow({ nodes: [{ id: 'x', title: 'X', artifacts: [{ path: 'javascript:alert(1)' }] }] }), /有效的本地路径/);
assert.equal(latestFlow([{ role: 'assistant', text: '```fox-flow\n' + JSON.stringify(outputs) + '\n```' }]).nodes[0].artifacts.length, 1);
