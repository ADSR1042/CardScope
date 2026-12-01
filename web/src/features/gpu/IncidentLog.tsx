import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { durationLabel } from '../../lib/format';
import { formatDateTime } from '../../lib/time';
import type { Node } from '../../types';
import { issueKind, issueLabels, label, reasonTone } from '../gpu/status';

type Entry = {
  id: number;
  node: string;
  name: string;
  uuid: string;
  index: number;
  reason: string;
  opened: number;
  ended: number | null;
  prior: boolean;
  temp: number | null;
  ecc: number | null;
};
type Result = { entries: Entry[]; more: boolean };

function reason(e: Entry) {
  if (e.reason === 'high_temperature') return `温度告警 · ${e.temp}°C（告警线 85°C）`;
  if (e.reason === 'ecc_errors_observed' && e.ecc != null) return `不可纠正 ECC 累计 ${e.ecc} 次`;
  return label(e.reason);
}

export function IncidentLog({
  nodes,
  onGPU,
  initialNode = '',
  onNode,
}: {
  nodes: Node[];
  onGPU: (node: string, uuid: string) => void;
  initialNode?: string;
  onNode?: (nodeId: string) => void;
}) {
  const [node, setNode] = useState(initialNode),
    [active, setActive] = useState('all'),
    [kind, setKind] = useState('all');
  const [pages, setPages] = useState<number[]>([]),
    [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (initialNode !== undefined) {
      setNode(initialNode);
      setPages([]);
    }
  }, [initialNode]);
  const before = pages.at(-1);
  useEffect(() => {
    let stopped = false,
      timer: ReturnType<typeof setTimeout>;
    setResult(null);
    setError('');
    async function refresh() {
      const q = new URLSearchParams({ node, active: active === 'open' ? '1' : '0' });
      if (before) q.set('before', String(before));
      try {
        let data = await api<Result>('/incidents?' + q);
        if (kind !== 'all' || active === 'closed') {
          const matches = (e: Entry) => (kind === 'all' || issueKind(e.reason) === kind) && (active !== 'closed' || e.ended != null);
          const entries = data.entries.filter(matches);
          while (!stopped && data.more && data.entries.length && entries.length <= 100) {
            q.set('before', String(data.entries[data.entries.length - 1].id));
            data = await api<Result>('/incidents?' + q);
            entries.push(...data.entries.filter(matches));
          }
          data = {entries: entries.slice(0, 100), more: entries.length > 100};
        }
        if (!stopped) {
          setResult(data);
          setError('');
        }
      } catch (e) {
        if (!stopped) setError((e as Error).message);
      } finally {
        if (!stopped) timer = setTimeout(refresh, 10000);
      }
    }
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [node, active, before, kind]);
  const visible = useMemo(() => {
    const entries = result?.entries || [];
    if (kind === 'all') return entries;
    return entries.filter((e) => issueKind(e.reason) === kind);
  }, [result, kind]);
  const openEvents = visible.filter((e) => !e.ended);
  const affectedCards = new Set(visible.map((e) => `${e.node}/${e.uuid}`)).size;
  const now = Date.now();
  return (
    <>
      <div className="filters stats-filters">
        <Select
          aria-label="日志节点"
          value={node}
          onChange={(e) => {
            setPages([]);
            setNode(e.target.value);
          }}
        >
          <option value="">全部节点</option>
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="异常原因筛选"
          value={kind}
          onChange={(e) => {setPages([]);setKind(e.target.value);}}
        >
          <option value="all">全部异常原因</option>
          {Object.entries(issueLabels).map(([k, text]) => (
            <option key={k} value={k}>
              {text}
            </option>
          ))}
        </Select>
        <Select
          aria-label="日志状态"
          value={active}
          onChange={(e) => {
            setPages([]);
            setActive(e.target.value);
          }}
        >
          <option value="all">全部状态</option>
          <option value="open">尚未解除</option><option value="closed">已解除</option>
        </Select>
        {(node || active !== 'all' || kind !== 'all') && (
          <button
            type="button"
            className="dash-link"
            onClick={() => {
              setNode('');
              setActive('all');
              setKind('all');
              setPages([]);
            }}
          >
            清除筛选
          </button>
        )}
      </div>
      {result && (
        <div className="card-total incidents-summary">
          <span>
            当前页事件 <strong>{visible.length}</strong> 条
          </span>
          <span>
            尚未解除事件 <strong className={openEvents.length ? 'fault-count' : undefined}>{openEvents.length}</strong> 条
          </span>
          <span>
            涉及 GPU <strong>{affectedCards}</strong> 张（同一张卡可有多条不同原因事件）
          </span>
        </div>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="table-wrap">
        <table className="incidents-table">
          <thead>
            <tr>
              <th>首次记录</th>
              <th>节点 / GPU</th>
              <th>异常原因</th>
              <th>状态 / 解除时间</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((e) => {
              const hasCard = nodes
                .find((n) => n.id === e.node)
                ?.snapshot.gpus?.some((g) => g.uuid === e.uuid);
              const tone = reasonTone(e.reason);
              return (
                <tr key={e.id}>
                  <td>
                    <span className="tabular">{formatDateTime(e.opened)}</span>
                    {e.prior && <small>首次观测时已存在</small>}
                  </td>
                  <td>
                    {hasCard ? (
                      <button className="dash-link" onClick={() => onGPU(e.node, e.uuid)}>
                        {e.name} · GPU {e.index} ↗
                      </button>
                    ) : onNode ? (
                      <button className="dash-link" onClick={() => onNode(e.node)}>
                        {e.name} · GPU {e.index}（当前不在场）
                      </button>
                    ) : (
                      <span>
                        {e.name} · GPU {e.index}
                      </span>
                    )}
                    <small className="mono" title={e.uuid}>
                      {e.uuid}
                    </small>
                  </td>
                  <td>
                    <div className="incident-reason-cell">
                      <Badge tone={tone}>{issueLabels[issueKind(e.reason)]}</Badge>
                      <span>{reason(e)}</span>
                    </div>
                  </td>
                  <td>
                    {e.ended ? (
                      <div className="incident-ended">
                        <span className="tabular">{formatDateTime(e.ended)}</span>
                        <small>持续 {durationLabel(e.ended - e.opened)}</small>
                      </div>
                    ) : (
                      <div className="incident-ongoing">
                        <span className={`incident-open ${tone}`}>尚未解除</span>
                        <small>已持续 {durationLabel(now - e.opened)}</small>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!error && !result && <p role="status">正在读取异常日志…</p>}
      {result && visible.length === 0 && <p className="table-empty">没有符合条件的异常记录</p>}
      <div className="section-line">
        {pages.length > 0 && (
          <Button onClick={() => setPages((p) => p.slice(0, -1))}>上一页</Button>
        )}
        {result?.more && (
          <Button
            onClick={() => setPages((p) => [...p, result.entries[result.entries.length - 1].id])}
          >
            下一页
          </Button>
        )}
      </div>
    </>
  );
}
