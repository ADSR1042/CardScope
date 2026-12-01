import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { formatDateTime } from '../../lib/time';
import type { Node } from '../../types';
import { label } from '../gpu/status';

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
}: {
  nodes: Node[];
  onGPU: (node: string, uuid: string) => void;
}) {
  const [node, setNode] = useState(''),
    [active, setActive] = useState('all');
  const [pages, setPages] = useState<number[]>([]),
    [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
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
        const data = await api<Result>('/incidents?' + q);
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
  }, [node, active, before]);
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
          aria-label="日志状态"
          value={active}
          onChange={(e) => {
            setPages([]);
            setActive(e.target.value);
          }}
        >
          <option value="all">全部状态</option>
          <option value="open">尚未解除</option>
        </Select>
      </div>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="table-wrap">
        <table className="user-stats-table">
          <thead>
            <tr>
              <th>首次记录</th>
              <th>节点 / GPU</th>
              <th>异常原因</th>
              <th>解除时间</th>
            </tr>
          </thead>
          <tbody>
            {result?.entries.map((e) => (
              <tr key={e.id}>
                <td>
                  {formatDateTime(e.opened)}
                  {e.prior && <small>首次观测时已存在</small>}
                </td>
                <td>
                  {nodes
                    .find((n) => n.id === e.node)
                    ?.snapshot.gpus?.some((g) => g.uuid === e.uuid) ? (
                    <button className="dash-link" onClick={() => onGPU(e.node, e.uuid)}>
                      {e.name} · GPU {e.index} ↗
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
                <td>{reason(e)}</td>
                <td>
                  {e.ended ? (
                    formatDateTime(e.ended)
                  ) : (
                    <span className="incident-open">尚未解除</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!error && !result && <p role="status">正在读取异常日志…</p>}
      {result?.entries.length === 0 && <p className="table-empty">没有符合条件的异常记录</p>}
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
