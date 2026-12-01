import { useMemo, useState } from 'react';
import {
  Activity,
  Clock3,
  Microchip,
  Search,
  Server,
  ShieldCheck,
  X,
} from 'lucide-react';
import { Select } from '../../components/ui/select';
import { Button } from '../../components/ui/button';
import { formatTime } from '../../lib/time';
import type { GPU, Node } from '../../types';
import {
  bad,
  capacityKey,
  capacityLabel,
  detectedGPUs,
  idle,
  issueLabels,
  matchesIssue,
  missingCount,
  users,
} from '../gpu/status';
import { NodeCard } from './NodeCard';

export type QueryFilters = {
  search: string;
  status: string;
  sort: string;
  free: string;
  model: string;
  capacity: string;
  tag: string;
  nodeId: string;
};

export function ResourceQuery({
  nodes,
  updated,
  filters,
  onChange,
  onClear,
  onGPU,
}: {
  nodes: Node[];
  updated: number;
  filters: QueryFilters;
  onChange: (patch: Partial<QueryFilters>) => void;
  onClear: () => void;
  onGPU: (node: Node, gpu: GPU) => void;
}) {
  const [forceExpanded, setForceExpanded] = useState<boolean | null>(null);
  const { search, status, sort, free, model, capacity, tag, nodeId } = filters;
  const hasFilters = !!(
    search ||
    model ||
    capacity ||
    tag ||
    nodeId ||
    status !== 'all' ||
    free !== '0'
  );
  const all = useMemo(
    () => nodes.flatMap((n) => detectedGPUs(n).map((g) => ({ g, n }))),
    [nodes],
  );
  const online = nodes.filter((n) => n.online).length;
  const expected = nodes.reduce(
    (sum, n) => sum + (n.expected > 0 ? n.expected : detectedGPUs(n).length),
    0,
  );
  const available = all.filter(({ g, n }) => idle(g, n)).length;
  const faults = all.filter(({ g, n }) => n.online && bad(g)).length;
  const missing = nodes.reduce((sum, n) => sum + (n.online ? missingCount(n) : 0), 0);
  const models = useMemo(() => [...new Set(all.map(({ g }) => g.name))].sort(), [all]);
  const tags = useMemo(
    () => [...new Set(nodes.flatMap((n) => n.tags || []))].sort((a, b) => a.localeCompare(b)),
    [nodes],
  );
  const capacities = useMemo(
    () =>
      [...new Set(all.map(({ g }) => capacityKey(g)))].sort((a, b) =>
        a === 'unknown' ? 1 : b === 'unknown' ? -1 : Number(a) - Number(b),
      ),
    [all],
  );
  const inventory = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);
  const filtered = useMemo(
    () =>
      nodes
        .filter((n) => !nodeId || n.id === nodeId)
        .filter((n) => !tag || n.tags?.includes(tag))
        .map((n) => ({
          ...n,
          snapshot: {
            ...n.snapshot,
            gpus: (n.snapshot.gpus || []).filter((g) => {
              const q = search.toLowerCase();
              return (
                (!q ||
                  `${n.name} ${n.snapshot.hostname} ${(n.tags || []).join(' ')} ${g.name} ${g.uuid} ${users(g).join(' ')}`
                    .toLowerCase()
                    .includes(q)) &&
                (!model || g.name === model) &&
                (!capacity || capacityKey(g) === capacity) &&
                (status === 'all' ||
                  (status === 'idle' && idle(g, n)) ||
                  (status === 'fault' && n.online && bad(g)) ||
                  (status.startsWith('issue-') && n.online && matchesIssue(g, status)) ||
                  (status === 'offline' && !n.online)) &&
                (Number(free) === 0 ||
                  (g.memory_total != null &&
                    g.memory_used != null &&
                    (g.memory_total - g.memory_used) / 1024 ** 3 >= Number(free)))
              );
            }),
          },
        }))
        .filter((n) => {
          if (n.snapshot.gpus!.length > 0) return true;
          const textMatch =
            !search ||
            `${n.name} ${n.snapshot.hostname} ${(n.tags || []).join(' ')}`
              .toLowerCase()
              .includes(search.toLowerCase());
          if (!textMatch || model || capacity || Number(free) > 0) return false;
          if (status === 'all') return true;
          if (status === 'offline' && !n.online) return true;
          if ((status === 'fault' || status === 'issue-missing') && n.online && missingCount(inventory.get(n.id)!) > 0)
            return true;
          return false;
        })
        .sort((a, b) =>
          sort === 'idle'
            ? b.snapshot.gpus!.filter((g) => idle(g, b)).length -
              a.snapshot.gpus!.filter((g) => idle(g, a)).length
            : sort === 'fault'
              ? detectedGPUs(b).filter(bad).length + missingCount(inventory.get(b.id)!) -
                (detectedGPUs(a).filter(bad).length + missingCount(inventory.get(a.id)!))
              : a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
        ),
    [nodes, inventory, search, model, capacity, status, free, sort, tag, nodeId],
  );
  const matchedGPUs = filtered.reduce((sum, n) => sum + (n.snapshot.gpus?.length || 0), 0);
  const autoExpand = !!nodeId || (hasFilters && filtered.length <= 6) || filtered.length <= 2;
  return (
    <>
      <div className="summary-grid">
        {[
          {
            title: '在线节点',
            value: online,
            unit: `/ ${nodes.length}`,
            icon: Server,
            note: '在线 / 已纳管',
            tone: 'mint',
          },
          {
            title: '已检测 GPU',
            value: all.length,
            unit: '张',
            icon: Microchip,
            note: `预期 ${expected} 张`,
            tone: 'blue',
          },
          {
            title: '空闲 GPU',
            value: available,
            unit: '张',
            icon: Activity,
            note: '无计算进程 · 算力与显存 < 5%',
            tone: 'mint',
          },
          {
            title: '异常与缺失',
            value: faults + missing,
            unit: '张',
            icon: ShieldCheck,
            note: `在场异常 ${faults} · 缺失 ${missing}`,
            tone: faults + missing > 0 ? 'amber' : 'mint',
          },
        ].map((v) => (
          <div className={'summary ' + v.tone} key={v.title}>
            <div className="summary-label">
              {v.title}
              <v.icon size={18} />
            </div>
            <div className="summary-value">
              {v.value}
              <span>{v.unit}</span>
            </div>
            <div className="summary-note">{v.note}</div>
          </div>
        ))}
      </div>
      <div className="section-line">
        <h2>
          计算节点{' '}
          <span>
            {filtered.length} / {nodes.length}
          </span>
        </h2>
        <div className="section-line-actions">
          {filtered.length > 0 && (
            <button
              type="button"
              className="dash-link"
              onClick={() =>
                setForceExpanded((prev) => {
                  const currentlyOpen = prev ?? autoExpand;
                  return !currentlyOpen;
                })
              }
            >
              {(forceExpanded ?? autoExpand) ? '全部收起' : '全部展开'}
            </button>
          )}
          <span className="muted tiny">
            <Clock3 size={13} />{' '}
            {updated ? `更新于 ${formatTime(updated, true)}` : '等待上报'} · 每 5 秒
          </span>
        </div>
      </div>
      <div className="filters">
        {nodeId && (
          <Button variant="outline" size="sm" onClick={() => onChange({ nodeId: '' })}>
            节点：{nodes.find((n) => n.id === nodeId)?.name || nodeId} <X size={14} />
          </Button>
        )}
        <Select
          aria-label="节点标签筛选"
          value={tag}
          onChange={(e) => onChange({ tag: e.target.value })}
        >
          <option value="">全部标签</option>
          {tags.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
          {tag && !tags.includes(tag) && <option value={tag}>{tag}（已移除）</option>}
        </Select>
        <label className="search">
          <Search size={16} />
          <input
            id="query-search-input"
            aria-label="搜索节点或用户"
            placeholder="搜索节点、标签、GPU、UUID 或使用者… ( / )"
            value={search}
            onChange={(e) => onChange({ search: e.target.value })}
          />
        </label>
        <Select
          aria-label="GPU 型号"
          value={model}
          onChange={(e) => onChange({ model: e.target.value })}
        >
          <option value="">全部型号</option>
          {models.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </Select>
        <Select
          aria-label="显存容量"
          value={capacity}
          onChange={(e) => onChange({ capacity: e.target.value })}
        >
          <option value="">全部显存容量</option>
          {capacities.map((c) => (
            <option key={c} value={c}>
              {capacityLabel(c)}
            </option>
          ))}
        </Select>
        <Select
          aria-label="状态筛选"
          value={status}
          onChange={(e) => onChange({ status: e.target.value })}
        >
          <option value="all">全部状态</option>
          <option value="idle">空闲</option>
          <option value="fault">采集或健康异常</option>
          <option value="offline">节点离线</option>
          {Object.entries(issueLabels).map(([key, text]) => (
            <option key={key} value={'issue-' + key}>
              {text}
            </option>
          ))}
        </Select>
        <Select
          aria-label="剩余显存筛选"
          value={free}
          onChange={(e) => onChange({ free: e.target.value })}
        >
          <option value="0">不限剩余显存</option>
          {[4, 8, 16, 24, 40, 80].map((v) => (
            <option key={v} value={v}>
              剩余 ≥ {v} GiB
            </option>
          ))}
        </Select>
        <Select aria-label="排序" value={sort} onChange={(e) => onChange({ sort: e.target.value })}>
          <option value="name">按名称排序</option>
          <option value="idle">空闲优先</option>
          <option value="fault">异常优先</option>
        </Select>
      </div>
      {hasFilters && (
        <div className="filter-result" role="status">
          <span>
            命中 <strong>{filtered.length}</strong> 个节点 · <strong>{matchedGPUs}</strong> 条 GPU
            记录（节点容量仍按完整数据统计）
          </span>
          <button type="button" className="dash-link" onClick={onClear}>
            清除全部筛选
          </button>
        </div>
      )}
      <div className="node-list">
        {filtered.map((n) => (
          <NodeCard
            key={`${n.id}-${autoExpand ? 'open' : 'closed'}`}
            initiallyExpanded={autoExpand}
            forceExpanded={forceExpanded}
            node={n}
            fullNode={nodes.find((v) => v.id === n.id)!}
            onGPU={(g) => onGPU(nodes.find((v) => v.id === n.id)!, g)}
          />
        ))}
        {!filtered.length && (
          <div className="empty">
            <Server size={34} />
            <h3>{nodes.length ? '没有符合条件的 GPU' : '开始连接第一台服务器'}</h3>
            <p>
              {nodes.length
                ? '调整或清除筛选条件，查看其他资源。'
                : '添加节点后，使用普通用户在服务器运行客户端即可。'}
            </p>
            {hasFilters && (
              <Button variant="outline" size="sm" onClick={onClear}>
                清除全部筛选
              </Button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
