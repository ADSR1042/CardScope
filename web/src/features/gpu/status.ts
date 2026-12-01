import type { GPU, Node } from '../../types';

// Bucket observed total VRAM to whole GiB; small driver reservations must not
// split otherwise identical cards. Unknown capacity remains its own group.
export const capacityKey = (g: GPU) =>
  g.memory_total != null && Number.isFinite(g.memory_total) && g.memory_total > 0
    ? String(Math.max(1, Math.round(g.memory_total / 1024 ** 3)))
    : 'unknown';
export const capacityLabel = (key: string) => (key === 'unknown' ? '显存未知' : `${key} GiB`);

export const users = (g: GPU) => [...new Set((g.processes || []).map((p) => p.user || '未知'))];
export const idle = (g: GPU, n: Node) =>
  n.online &&
  g.status === 'ok' &&
  !bad(g) &&
  g.process_status === 'ok' &&
  !(g.processes || []).length &&
  g.util != null &&
  g.util < 5 &&
  g.memory_used != null &&
  g.memory_total != null &&
  g.memory_total > 0 &&
  g.memory_used / g.memory_total < 0.05;
// Optional metrics may be unsupported on healthy cards. Promote only explicit
// device errors; process attribution and telemetry completeness are separate.
const deviceErrors = new Set(['gpu_lost', 'reset_required', 'uncorrectable_ecc']);
function faultCodes(g: GPU) {
  const codes = new Set<string>();
  if (g.status !== 'ok') codes.add(g.status);
  if (g.status === 'not_detected') return codes;
  if (g.fields?.health) codes.add(g.fields.health);
  for (const value of Object.values(g.fields || {})) {
    if (deviceErrors.has(value)) codes.add(value);
  }
  if ((g.ecc ?? 0) > 0) codes.add('ecc_errors_observed');
  if ((g.temperature ?? 0) >= 85) codes.add('high_temperature');
  return codes;
}
export const issueLabels = {
  thermal: '温度告警',
  ecc: 'ECC 内存错误',
  driver_lost: '驱动报告掉卡',
  missing: '设备未检测到',
  recovery: '驱动要求恢复',
  unresponsive: '查询无响应',
  collection: '其他采集或健康异常',
} as const;
type IssueKind = keyof typeof issueLabels;
const categories: Record<string, IssueKind> = {
  high_temperature: 'thermal',
  ecc_errors_observed: 'ecc',
  uncorrectable_ecc: 'ecc',
  gpu_lost: 'driver_lost',
  not_detected: 'missing',
  timeout: 'unresponsive',
  reset_required: 'recovery',
  reboot_required: 'recovery',
  drain_p2p: 'recovery',
  drain_reset: 'recovery',
  recover_imex: 'recovery',
  bus_reset: 'recovery',
  system_reboot: 'recovery',
  recovery_required: 'recovery',
};
export function issueKind(code: string): IssueKind {
  return categories[code] || 'collection';
}
export function reasonTone(code: string): 'red' | 'amber' {
  return code === 'uncorrectable_ecc' ||
    ['missing', 'driver_lost', 'recovery'].includes(issueKind(code))
    ? 'red'
    : 'amber';
}
export function matchesIssue(g: GPU, filter: string) {
  return [...faultCodes(g)].some((code) => 'issue-' + issueKind(code) === filter);
}
export function issueTone(g: GPU) {
  const critical = [...faultCodes(g)].some((code) => reasonTone(code) === 'red');
  return critical ? 'red' : 'amber';
}
export function issueDetails(g: GPU) {
  return [...faultCodes(g)].map((code) => {
    let evidence = label(code);
    if (code === 'high_temperature') evidence = `本次温度 ${g.temperature}°C，面板告警线 85°C`;
    if (code === 'ecc_errors_observed')
      evidence = `驱动累计报告不可纠正 ECC 错误${g.ecc != null ? ' ' + g.ecc + ' 次' : ''}，本轮新增次数未知`;
    if (code === 'gpu_lost') evidence = '驱动返回 GPU_IS_LOST，当前设备句柄已无法访问';
    if (code === 'not_detected') evidence = '设备清单中已找不到这个 UUID，保留最后观测记录';
    if (code === 'timeout') evidence = '采集查询在截止时间内未返回，驱动是否卡死尚未确认';
    return { code, category: issueLabels[issueKind(code)], evidence };
  });
}
export const bad = (g: GPU) => faultCodes(g).size > 0;
export const detectedGPUs = (n: Node) =>
  (n.snapshot.gpus || []).filter((g) => g.status !== 'not_detected');
export function missingCount(n: Node) {
  const detected = detectedGPUs(n).length;
  return Math.max((n.snapshot.gpus || []).length, n.expected) - detected;
}
export const faultReason = (g: GPU) =>
  [...faultCodes(g)]
    .map((code) => (code === 'high_temperature' ? `温度偏高 · ${g.temperature}°C` : label(code)))
    .join('；');
const labels: Record<string, string> = {
  ok: '正常',
  unsupported: '不支持',
  permission_denied: '权限不足',
  query_failed: '采集失败',
  timeout: '查询超时',
  not_detected: '设备未检测到',
  reset_required: '驱动要求重置 GPU',
  reboot_required: '驱动要求重启节点',
  drain_p2p: '驱动要求停止 P2P 通信',
  drain_reset: '驱动要求停止通信并重置 GPU',
  recover_imex: '驱动要求恢复 IMEX 域',
  bus_reset: '驱动要求重置 PCIe 总线',
  system_reboot: '驱动要求重启系统',
  uncorrectable_ecc: '不可纠正的 ECC 错误',
  recovery_required: '驱动要求恢复操作',
  ecc_errors_observed: '检测到 ECC 错误',
  gpu_lost: '驱动报告丢失',
  unknown: '未知',
  wsl_limited: 'WSL 进程信息受限',
  mig_unsupported: 'MIG 归属暂不支持',
  mps_unsupported: 'MPS 归属暂不支持',
  partial: '用户归属不完整',
};
export const label = (s: string) => labels[s] || s || '未知';
const fieldLabels: Record<string, string> = {
  health: '设备健康检查',
  util: '算力利用率采集',
  memory: '显存指标采集',
  temperature: '温度传感器',
  power: '功耗传感器',
  ecc: 'ECC 错误计数',
  processes: '进程归属采集',
  pci: 'PCIe 总线信息',
};
export const fieldLabel = (key: string) => fieldLabels[key] || key;
