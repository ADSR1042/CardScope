import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformWithOxc } from 'vite';

// Run the production selectors without adding a browser or test-runner dependency.
async function moduleURL(path, replacements = {}) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of Object.entries(replacements)) source = source.replace(from, to);
  const { code: outputText } = await transformWithOxc(source, path, { target: 'es2022' });
  return `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`;
}
const statusURL = await moduleURL('../src/features/gpu/status.ts');
const { summarize, gpuState } = await import(
  await moduleURL('../src/features/dashboard/summary.ts', { '../gpu/status': statusURL })
);
const { idle, capacityKey, bad, faultReason, matchesIssue, issueTone, issueDetails } = await import(statusURL);
const gpu = (changes = {}) => ({
  uuid: 'gpu',
  name: 'GPU model',
  index: 0,
  status: 'ok',
  process_status: 'ok',
  processes: [],
  util: 0,
  memory_used: 0,
  memory_total: 24 * 1024 ** 3,
  temperature: 35,
  fields: {},
  ...changes,
});
const node = (gpus, changes = {}) => ({
  id: 'node',
  name: 'node',
  online: true,
  enrolled: true,
  expected: gpus.length,
  snapshot: { gpus, gpu_status: 'ok' },
  ...changes,
});

test('heterogeneous nodes count actual GPUs and report missing cards separately', () => {
  const nodes = [1, 2, 4, 8, 12].map((count, i) =>
    node(
      Array.from({ length: count }, (_, j) => gpu({ uuid: `${i}-${j}`, index: j })),
      { id: `${i}`, expected: i === 0 ? 2 : count },
    ),
  );
  const result = summarize(nodes);
  assert.equal(result.detected, 27);
  assert.equal(result.counts.idle, 27);
  assert.equal(result.missing, 1);
  assert.equal(result.issues[0].title, '未检测到 1 张 GPU');
});
test('offline, unknown and unhealthy cards are never offered as available', () => {
  for (const card of [
    gpu({ temperature: 90 }),
    gpu({ fields: { health: 'ecc' } }),
    gpu({ status: 'timeout' }),
    gpu({ process_status: 'unknown' }),
    gpu({ util: null }),
  ]) {
    const n = node([card]);
    assert.notEqual(gpuState(card, n), 'idle');
    assert.equal(idle(card, n), false);
  }
  const offline = node([gpu()], { online: false });
  assert.equal(summarize([offline]).counts.offline, 1);
  assert.equal(summarize([offline]).util, null);
});
test('state categories partition detected cards and model counts include mixed models', () => {
  const n = node([
    gpu(),
    gpu({ name: 'Other', processes: [{ user: 'alice' }] }),
    gpu({ status: 'timeout' }),
    gpu({ process_status: 'unknown' }),
  ]);
  const result = summarize([n]);
  assert.equal(
    Object.values(result.counts).reduce((a, b) => a + b, 0),
    result.detected,
  );
  assert.equal(result.models.length, 2);
  assert.equal(result.models[0].idle, 1);
  assert.equal(result.models[0].total, 3);
});
test('missing inventory and detected cards requiring reset are counted separately', () => {
  const reset = gpu({ fields: { health: 'reset_required' }, process_status: 'unsupported' });
  const missing = gpu({ uuid: 'missing', status: 'not_detected' });
  const result = summarize([node([gpu(), reset, missing])]);
  assert.equal(result.detected, 2);
  assert.equal(result.missing, 1);
  assert.equal(result.models[0].total, 2);
  assert.equal(result.counts.critical, 1);
  assert.equal(result.counts.idle, 1);
  assert.deepEqual(result.issues.map((issue) => issue.title), ['驱动要求重置 GPU', '未检测到 1 张 GPU']);
});

test('actionable health reasons agree with filtering and state, even with partial metrics', () => {
  for (const [index, [changes, reason]] of [
    [{ fields: { memory: 'gpu_lost' } }, '驱动报告丢失'],
    [{ fields: { util: 'uncorrectable_ecc' } }, '不可纠正的 ECC 错误'],
    [{ ecc: 5 }, '检测到 ECC 错误'],
    [{ fields: { health: 'bus_reset' } }, '驱动要求重置 PCIe 总线'],
    [{ fields: { health: 'recover_imex' } }, '驱动要求恢复 IMEX 域'],
    [{ temperature: 85 }, '温度偏高 · 85°C'],
    [{ status: 'permission_denied' }, '权限不足'],
  ].entries()) {
    const card = gpu(changes);
    assert.equal(bad(card), true);
    assert.equal(gpuState(card, node([card])), [0, 1, 3, 4].includes(index) ? 'critical' : 'warning');
    assert.equal(faultReason(card), reason);
    assert.equal(idle(card, node([card])), false);
  }
  const limited = gpu({ process_status: 'unsupported', fields: { power: 'unsupported' } });
  assert.equal(bad(limited), false);
  assert.equal(gpuState(limited, node([limited])), 'unknown');
});

test('issue categories retain independent evidence while counting a card once', () => {
  const multi = gpu({ temperature: 91, ecc: 3, fields: { health: 'reset_required' } });
  for (const kind of ['thermal', 'ecc', 'recovery']) assert.equal(matchesIssue(multi, 'issue-' + kind), true);
  assert.equal(summarize([node([multi])]).counts.critical, 1);
  assert.equal(issueDetails(multi).length, 3);
  assert.equal(issueTone(gpu({temperature:85})), 'amber');
  assert.equal(issueTone(multi), 'red');
  const timeout = gpu({status:'timeout'});
  assert.equal(matchesIssue(timeout, 'issue-unresponsive'), true);
  assert.equal(matchesIssue(timeout, 'issue-recovery'), false);
  assert.match(issueDetails(timeout)[0].evidence, /尚未确认/);
  const lost = gpu({status:'gpu_lost'});
  assert.equal(matchesIssue(lost, 'issue-driver_lost'), true);
  assert.equal(matchesIssue(lost, 'issue-missing'), false);
});

test('empty clusters have no fabricated utilization or capacity', () => {
  const result = summarize([]);
  assert.equal(result.detected, 0);
  assert.equal(result.util, null);
  assert.deepEqual(result.models, []);
  assert.deepEqual(result.issues, []);
});

test('same-name 4090 cards split by total VRAM with shared query keys', () => {
  const cards = [
    gpu({ name: 'NVIDIA RTX 4090', memory_total: 24 * 1024 ** 3 }),
    gpu({ name: 'NVIDIA RTX 4090', memory_total: 24 * 1024 ** 3 - 256 * 1024 ** 2 }),
    gpu({ name: 'NVIDIA RTX 4090', memory_total: 48 * 1024 ** 3 }),
    gpu({
      name: 'NVIDIA RTX 4090',
      memory_total: 48 * 1024 ** 3 - 128 * 1024 ** 2,
      processes: [{ user: 'alice' }],
    }),
    gpu({ name: 'NVIDIA RTX 4090', memory_total: null }),
  ];
  const result = summarize([node(cards)]);
  assert.equal(result.models.length, 3);
  assert.deepEqual(
    result.models.map((m) => [m.capacity, m.total, m.idle]),
    [
      ['24', 2, 2],
      ['48', 2, 1],
      ['unknown', 1, 0],
    ],
  );
  for (const group of result.models) {
    assert.equal(
      cards.filter((g) => g.name === group.name && capacityKey(g) === group.capacity).length,
      group.total,
    );
  }
  assert.equal(new Set(result.models.map((m) => m.key)).size, 3);
});

test('occupancy counts cards with compute processes independently of utilization and users', () => {
  const result = summarize([
    node([
      gpu({ util: 0, processes: [{ user: 'alice' }, { user: 'bob' }] }),
      gpu({ util: null, memory_used: null, processes: [{ user: '' }] }),
      gpu({ util: 99, memory_used: 12 * 1024 ** 3 }),
      gpu({ process_status: 'unknown', processes: [{ user: 'alice' }] }),
      gpu({ status: 'error', processes: [{ user: 'alice' }] }),
    ]),
    node([gpu({ processes: [{ user: 'alice' }] })], { online: false }),
  ]);
  assert.equal(result.occupiedCount, 2);
  assert.equal(result.occupancyCount, 3);
  assert.ok(Math.abs(result.occupancy - 200 / 3) < 1e-10);
});

test('occupancy distinguishes observed idle from unknown or empty clusters', () => {
  assert.equal(summarize([node([gpu()])]).occupancy, 0);
  for (const nodes of [
    [],
    [node([gpu()], { online: false })],
    [node([gpu({ process_status: 'unknown' })])],
  ]) {
    const result = summarize(nodes);
    assert.equal(result.occupancy, null);
    assert.equal(result.occupancyCount, 0);
  }
});

test('40902 and 40906 keep inventory separate from filtered fault rows', () => {
  const makeCard = (index, extra = {}) => gpu({ index, uuid: 'fixture-' + index, ...extra });
  const first = node(Array.from({ length: 5 }, (_, index) =>
    makeCard(index, index === 2 ? { fields: { health: 'reset_required' } } : {})),
    { name: '40902', id: '40902', expected: 5 });
  const second = node([makeCard(0), makeCard(1, { status: 'not_detected' })],
    { name: '40906', id: '40906', expected: 2 });
  const both = summarize([first, second]);
  assert.deepEqual([both.detected, both.missing, both.counts.critical + both.counts.warning], [6, 1, 1]);
  for (const [n, detected, missing, filter] of [
    [first, 5, 0, 'issue-recovery'], [second, 1, 1, 'issue-missing'],
  ]) {
    const matches = n.snapshot.gpus.filter(g => matchesIssue(g, filter));
    assert.equal(matches.length, 1);
    assert.equal(summarize([n]).detected, detected);
    assert.equal(summarize([n]).missing, missing);
  }
});
