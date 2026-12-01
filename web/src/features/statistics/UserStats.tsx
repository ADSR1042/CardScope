import { Select } from '../../components/ui/select';
import { formatDateTime, localDateInput } from '../../lib/time';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { ChevronRight, Download, Search, Users } from 'lucide-react';
import { Button } from '../../components/ui/button';
import type { Node, Stat } from '../../types';

type UserRow = {
  node: string;
  uid: string;
  user: string;
  hours: number;
  cards: number;
  coverage: number;
  details: Stat[];
};
type Result = { users: UserRow[]; incomplete: boolean; from: number; to: number };
const number = (v: number) => v.toLocaleString('zh-CN', { maximumFractionDigits: 2 });

export function UserStats({
  nodes,
  models,
  request,
  onGPU,
}: {
  nodes: Node[];
  models: string[];
  request: <T>(path: string) => Promise<T>;
  onGPU?: (node: string, uuid: string) => void;
}) {
  const [period, setPeriod] = useState('7'),
    [node, setNode] = useState(''),
    [model, setModel] = useState(''),
    [user, setUser] = useState(''),
    [sort, setSort] = useState('hours'),
    [groupBy, setGroupBy] = useState<'user' | 'node'>('user');
  const [start, setStart] = useState(() => localDateInput(new Date(Date.now() - 7 * 86400000))),
    [end, setEnd] = useState(() => localDateInput(new Date()));
  const [result, setResult] = useState<Result | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(true),
    [expanded, setExpanded] = useState<Set<string>>(new Set());
  // 固定本次查询的时间边界，导出使用同一范围，不在点击时重新计算“最近七天”。
  const query = useMemo(() => {
    const to = period === 'custom' ? new Date(end).getTime() : Date.now();
    const from = period === 'custom' ? new Date(start).getTime() : to - Number(period) * 86400000;
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return null;
    return new URLSearchParams({
      view: 'users',
      from: String(from),
      to: String(to),
      node,
      model,
      user,
    }).toString();
  }, [period, start, end, node, model, user]);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    setResult(null);
    setExpanded(new Set());
    if (!query) {
      setBusy(false);
      setError('结束时间须晚于开始时间');
      return;
    }
    const timer = setTimeout(() => {
      request<Result>('/stats?' + query)
        .then((data) => {
          if (active) setResult(data);
        })
        .catch((e) => {
          if (active) setError(e.message);
        })
        .finally(() => {
          if (active) setBusy(false);
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, request]);
  const rawRows = result?.users || [];
  const rows = useMemo(() => {
    if (groupBy === 'node') {
      return [...rawRows]
        .map((r) => ({
          key: `${r.node}/${r.uid}`,
          title: r.user || `UID ${r.uid}`,
          subtitle: `${nodes.find((n) => n.id === r.node)?.name || r.node} · UID ${r.uid}`,
          hours: r.hours,
          cards: r.cards,
          coverage: r.coverage,
          details: r.details,
        }))
        .sort((a, b) =>
          sort === 'name'
            ? a.title.localeCompare(b.title) || a.subtitle.localeCompare(b.subtitle)
            : b.hours - a.hours || a.title.localeCompare(b.title),
        );
    }
    const grouped = new Map<
      string,
      {
        key: string;
        title: string;
        uids: Set<string>;
        nodeIds: Set<string>;
        hours: number;
        cardKeys: Set<string>;
        occSec: number;
        expSec: number;
        details: Stat[];
      }
    >();
    for (const r of rawRows) {
      const gk = (r.user || `UID ${r.uid}`).toLowerCase();
      const entry = grouped.get(gk) || {
        key: gk,
        title: r.user || `UID ${r.uid}`,
        uids: new Set<string>(),
        nodeIds: new Set<string>(),
        hours: 0,
        cardKeys: new Set<string>(),
        occSec: 0,
        expSec: 0,
        details: [],
      };
      entry.uids.add(r.uid);
      entry.nodeIds.add(r.node);
      entry.hours += r.hours;
      for (const d of r.details) {
        entry.cardKeys.add(`${d.node}/${d.uuid}`);
        entry.occSec += d.occupancy_seconds;
        entry.expSec += d.expected_seconds;
        entry.details.push(d);
      }
      grouped.set(gk, entry);
    }
    return [...grouped.values()]
      .map((e) => ({
        key: e.key,
        title: e.title,
        subtitle: `${e.nodeIds.size} 台节点 · UID ${[...e.uids].join(', ')}`,
        hours: e.hours,
        cards: e.cardKeys.size,
        coverage: e.expSec > 0 ? e.occSec / e.expSec : 0,
        details: e.details,
      }))
      .sort((a, b) =>
        sort === 'name'
          ? a.title.localeCompare(b.title)
          : b.hours - a.hours || a.title.localeCompare(b.title),
      );
  }, [rawRows, groupBy, sort, nodes]);
  const nodeName = (id: string) => nodes.find((n) => n.id === id)?.name || id;
  const range = result ? `${formatDateTime(result.from)} — ${formatDateTime(result.to)}` : '';
  const totalHours = rawRows.reduce((sum, row) => sum + row.hours, 0);
  const uniqueUsers = new Set(rawRows.map((r) => (r.user || r.uid).toLowerCase())).size;
  const uniqueCards = new Set(
    rawRows.flatMap((r) => r.details.map((d) => `${d.node}/${d.uuid}`)),
  ).size;
  return (
    <>
      <div className="filters stats-filters">
        <Select aria-label="统计范围" value={period} onChange={(e) => setPeriod(e.target.value)}>
          <option value="1">最近 24 小时</option>
          <option value="7">最近 7 天</option>
          <option value="30">最近 30 天</option>
          <option value="custom">自定义时间</option>
        </Select>
        <Select aria-label="统计节点" value={node} onChange={(e) => setNode(e.target.value)}>
          <option value="">全部节点</option>
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
            </option>
          ))}
        </Select>
        <Select aria-label="统计型号" value={model} onChange={(e) => setModel(e.target.value)}>
          <option value="">全部型号</option>
          {models.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </Select>
        <label className="search">
          <Search size={15} />
          <input
            placeholder="搜索用户或 UID"
            aria-label="统计用户"
            value={user}
            onChange={(e) => setUser(e.target.value)}
          />
        </label>
        <Button
          variant="outline"
          disabled={busy || !result || !query}
          onClick={() => {
            location.href = '/api/v1/export?' + query;
          }}
        >
          <Download size={15} />
          导出用户 × 节点卡时
        </Button>
      </div>
      {period === 'custom' && (
        <div className="filters">
          <label className="form-field">
            开始时间
            <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="form-field">
            结束时间
            <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
      )}
      <div className="section-line stats-toolbar">
        <div className="stats-view-switch" role="group" aria-label="汇总维度">
          <button
            type="button"
            aria-pressed={groupBy === 'user'}
            onClick={() => {
              setGroupBy('user');
              setExpanded(new Set());
            }}
          >
            按用户汇总
          </button>
          <button
            type="button"
            aria-pressed={groupBy === 'node'}
            onClick={() => {
              setGroupBy('node');
              setExpanded(new Set());
            }}
          >
            按用户 × 节点
          </button>
        </div>
        <span className="muted tiny">
          {range} · 1 张卡占用 1 小时 = 1 GPU·h
        </span>
        <Select aria-label="统计排序" value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="hours">占用卡时：从高到低</option>
          <option value="name">按用户名</option>
        </Select>
      </div>
      {error && (
        <div className="alert" role="alert">
          {error}
        </div>
      )}
      {result && (
        <div className="stats-kpi-bar">
          <div>
            <span>累计占用</span>
            <strong className="tabular">{number(totalHours)} GPU·h</strong>
          </div>
          <div>
            <span>活跃用户</span>
            <strong className="tabular">{uniqueUsers} 人</strong>
          </div>
          <div>
            <span>涉及 GPU</span>
            <strong className="tabular">{uniqueCards} 张</strong>
          </div>
          {result.incomplete && (
            <div className="stats-incomplete-pill" role="status">
              部分时段采集或归属覆盖不完整，实际用量可能高于统计值
            </div>
          )}
        </div>
      )}
      <div className="table-wrap">
        <table className="user-stats-table stats-v2-table">
          <thead>
            <tr>
              <th>{groupBy === 'user' ? '用户' : '用户 / 节点'}</th>
              <th className="num-col">占用卡时</th>
              <th className="num-col">使用卡数</th>
              <th className="num-col">归属覆盖率</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const open = expanded.has(row.key);
              const covPct = row.coverage * 100;
              return (
                <Fragment key={row.key}>
                  <tr
                    className="user-stats-row"
                    onClick={() =>
                      setExpanded((current) => {
                        const next = new Set(current);
                        if (next.has(row.key)) next.delete(row.key);
                        else next.add(row.key);
                        return next;
                      })
                    }
                  >
                    <td>
                      <button
                        className="user-stats-toggle"
                        aria-expanded={open}
                        aria-controls={'detail-' + row.key}
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpanded((current) => {
                            const next = new Set(current);
                            if (next.has(row.key)) next.delete(row.key);
                            else next.add(row.key);
                            return next;
                          });
                        }}
                      >
                        <ChevronRight size={16} className={open ? 'expanded' : ''} />
                        <span>
                          {row.title}
                          <small>{row.subtitle}</small>
                        </span>
                      </button>
                    </td>
                    <td className="num-col tabular">
                      <strong>{number(row.hours)}</strong> <span className="muted tiny">GPU·h</span>
                    </td>
                    <td className="num-col tabular">{row.cards} 张</td>
                    <td className={`num-col tabular${covPct < 95 ? ' cov-warn' : ''}`}>
                      {number(covPct)}%
                    </td>
                  </tr>
                  {open && (
                    <tr id={'detail-' + row.key}>
                      <td colSpan={4} className="user-stats-detail">
                        <table>
                          <thead>
                            <tr>
                              {groupBy === 'user' && <th>节点</th>}
                              <th>GPU</th>
                              <th>型号</th>
                              <th className="num-col">占用卡时</th>
                              <th className="num-col">归属覆盖率</th>
                            </tr>
                          </thead>
                          <tbody>
                            {[...row.details]
                              .sort((a, b) => {
                                const nc = nodeName(a.node).localeCompare(nodeName(b.node));
                                if (nc !== 0) return nc;
                                const gpus =
                                  nodes.find((n) => n.id === a.node)?.snapshot.gpus || [];
                                const ai =
                                    gpus.find((g) => g.uuid === a.uuid)?.index ??
                                    Number.MAX_SAFE_INTEGER,
                                  bi =
                                    gpus.find((g) => g.uuid === b.uuid)?.index ??
                                    Number.MAX_SAFE_INTEGER;
                                return (
                                  ai - bi ||
                                  a.uuid.localeCompare(b.uuid, undefined, { numeric: true })
                                );
                              })
                              .map((d) => {
                                const gpu = nodes
                                  .find((n) => n.id === d.node)
                                  ?.snapshot.gpus?.find((g) => g.uuid === d.uuid);
                                return (
                                  <tr key={`${d.node}/${d.uuid}`}>
                                    {groupBy === 'user' && <td>{nodeName(d.node)}</td>}
                                    <td>
                                      {gpu && onGPU ? (
                                        <button
                                          type="button"
                                          className="dash-link"
                                          onClick={() => onGPU(d.node, d.uuid)}
                                        >
                                          GPU {gpu.index} ↗
                                        </button>
                                      ) : (
                                        <span>{gpu ? `GPU ${gpu.index}` : d.uuid}</span>
                                      )}
                                      <small className="mono">{d.uuid}</small>
                                    </td>
                                    <td>{d.model}</td>
                                    <td className="num-col tabular">
                                      {number(d.occupied_hours)} GPU·h
                                    </td>
                                    <td className="num-col tabular">
                                      {number(d.coverage * 100)}%
                                      <small>
                                        {number(d.occupancy_seconds / 3600)} /{' '}
                                        {number(d.expected_seconds / 3600)} 小时
                                      </small>
                                    </td>
                                  </tr>
                                );
                              })}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {!rows.length && (
          <div className="table-empty">
            <Users size={22} />
            <p>
              {busy
                ? '正在加载…'
                : error
                  ? '统计加载失败'
                  : user || node || model
                    ? '没有匹配的使用记录'
                    : result?.incomplete
                      ? '无法获取用户统计'
                      : '暂无使用记录'}
            </p>
          </div>
        )}
      </div>
    </>
  );
}
