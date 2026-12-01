import type { GPU, Node } from '../../types';
import {
  bad,
  idle,
  capacityKey,
  detectedGPUs,
  missingCount,
  faultReason,
  issueTone,
} from '../gpu/status';

export type GPUState = 'idle' | 'busy' | 'critical' | 'warning' | 'unknown' | 'offline';
export const stateLabels: Record<GPUState, string> = {
  idle: '空闲',
  busy: '使用中',
  critical: '严重异常',
  warning: '告警',
  unknown: '信息不完整',
  offline: '离线',
};
export function gpuState(g: GPU, n: Node): GPUState {
  if (!n.online) return 'offline';
  if (bad(g)) return issueTone(g) === 'red' ? 'critical' : 'warning';
  if (idle(g, n)) return 'idle';
  if (g.process_status !== 'ok' || g.util == null || g.memory_used == null || !g.memory_total)
    return 'unknown';
  return 'busy';
}
export function summarize(nodes: Node[]) {
  const counts: Record<GPUState, number> = {
    idle: 0,
    busy: 0,
    critical: 0,
    warning: 0,
    unknown: 0,
    offline: 0,
  };
  const models = new Map<
    string,
    { key: string; name: string; capacity: string; total: number; idle: number; faults: number }
  >();
  const issues: {
    key: string;
    title: string;
    detail: string;
    node: Node;
    gpu?: GPU;
    tone: 'red' | 'amber';
  }[] = [];
  let detected = 0,
    expected = 0,
    missing = 0,
    utilSum = 0,
    utilCount = 0,
    occupiedCount = 0,
    occupancyCount = 0;
  for (const n of nodes) {
    const gpus = detectedGPUs(n);
    expected += n.expected > 0 ? n.expected : gpus.length;
    if (!n.online)
      issues.push({
        key: n.id,
        title: n.enrolled ? '节点离线' : '等待节点接入',
        detail: n.name,
        node: n,
        tone: 'amber',
      });
    else if (n.snapshot.gpu_status && n.snapshot.gpu_status !== 'ok')
      issues.push({
        key: `${n.id}-collect`,
        title: 'GPU 采集受限',
        detail: n.name,
        node: n,
        tone: 'amber',
      });
    const absent = n.online ? missingCount(n) : 0;
    missing += absent;
    if (absent && n.online)
      issues.push({
        key: `${n.id}-missing`,
        title: `未检测到 ${absent} 张 GPU`,
        detail: `${n.name} · 预期 ${n.expected} 张`,
        node: n,
        tone: 'amber',
      });
    for (const g of gpus) {
      detected++;
      const state = gpuState(g, n);
      counts[state]++;
      const capacity = capacityKey(g);
      const key = JSON.stringify([g.name, capacity]);
      const m = models.get(key) || {
        key,
        capacity,
        name: g.name,
        total: 0,
        idle: 0,
        faults: 0,
      };
      m.total++;
      if (state === 'idle') m.idle++;
      if (state === 'critical' || state === 'warning') m.faults++;
      models.set(key, m);
      if (n.online && g.status === 'ok' && g.util != null) {
        utilSum += g.util;
        utilCount++;
      }
      if (n.online && g.status === 'ok' && g.process_status === 'ok') {
        occupancyCount++;
        if (g.processes?.length) occupiedCount++;
      }
      if (state === 'critical' || state === 'warning' || state === 'unknown')
        issues.push({
          key: `${n.id}-${g.uuid}`,
          node: n,
          gpu: g,
          title: state === 'unknown' ? '采集信息不完整' : faultReason(g),
          detail: `${n.name} · GPU ${g.index}`,
          tone: state === 'critical' ? 'red' : 'amber',
        });
    }
  }
  issues.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'red' ? -1 : 1));
  return {
    counts,
    detected,
    expected,
    missing,
    totalSlots: detected + missing,
    issues,
    models: [...models.values()].sort((a, b) => b.idle - a.idle || a.name.localeCompare(b.name)),
    online: nodes.filter((n) => n.online).length,
    util: utilCount ? utilSum / utilCount : null,
    utilCount,
    occupiedCount,
    occupancyCount,
    occupancy: occupancyCount ? (occupiedCount / occupancyCount) * 100 : null,
  };
}
