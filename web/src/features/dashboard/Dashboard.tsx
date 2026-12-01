import { formatDateTime, formatTime } from '../../lib/time';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  CircleHelp,
  Clock3,
  Microchip,
  Search,
  Server,
  TriangleAlert,
  Unplug,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../../api/client';
import { bytes, fmt, when } from '../../lib/format';
import type { GPU, Node } from '../../types';
import {
  users,
  capacityLabel,
  detectedGPUs,
  missingCount,
  bad,
  faultReason,
  issueTone,
} from '../gpu/status';
import { gpuState, stateLabels, summarize, type GPUState } from './summary';

type Props = {
  onIncidents: () => void;
  nodes: Node[];
  updated: number;
  error: string;
  onQuery: (options?: {
    model?: string;
    capacity?: string;
    status?: string;
    search?: string;
    nodeId?: string;
  }) => void;
  onGPU: (node: Node, gpu: GPU) => void;
};
const time = (value: number) => formatTime(value);

function ClusterTrend({
  util,
  count,
  occupancy,
  occupiedCount,
  occupancyCount,
}: {
  util: number | null;
  count: number;
  occupancy: number | null;
  occupiedCount: number;
  occupancyCount: number;
}) {
  const [points, setPoints] = useState<
    { at: number; util: number | null; occupancy: number | null }[]
  >([]);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [days, setDays] = useState('1');
  const [selection, setSelection] = useState<[number, number] | null>(null);
  const last = points.length - 1;
  const step = points.length > 1 ? points[1].at - points[0].at : 1;
  const indexAt = (at: number) =>
    Math.max(0, Math.min(last, Math.round((at - points[0].at) / step)));
  const start = selection && last > 0 ? Math.min(last - 1, indexAt(selection[0])) : 0;
  const end = selection && last > 0 ? Math.max(start + 1, indexAt(selection[1])) : last;
  const zoomed = start > 0 || end < last;
  const chart = useRef<HTMLDivElement>(null);
  const gesture = useRef<{
    id: number;
    origin: number;
    left: number;
    width: number;
    start: number;
    end: number;
    select: boolean;
  } | null>(null);
  const [band, setBand] = useState<{ left: number; width: number } | null>(null);
  const hasData = !error && points.some((p) => p.util != null || p.occupancy != null);
  const zoom = useCallback(
    (factor: number, anchor: number) => {
      if (last < 2) return;
      setSelection((previous) => {
        const nearest = (at: number) =>
          Math.max(0, Math.min(last, Math.round((at - points[0].at) / step)));
        const left = previous ? Math.min(last - 1, nearest(previous[0])) : 0;
        const right = previous ? Math.max(left + 1, nearest(previous[1])) : last;
        const span = right - left;
        const width = Math.min(
          last,
          Math.max(1, factor < 1 ? Math.floor(span * factor) : Math.ceil(span * factor)),
        );
        if (width === span) return previous;
        if (width === last) return null;
        const first = Math.min(
          last - width,
          Math.max(0, Math.round(left + (span - width) * anchor)),
        );
        return [points[first].at, points[first + width].at];
      });
    },
    [last, points, step],
  );
  useEffect(() => {
    const element = chart.current;
    if (!element || !hasData || last < 2) return;
    function wheel(event: WheelEvent) {
      const box = element?.querySelector('.recharts-cartesian-grid')?.getBoundingClientRect();
      if (
        !box?.width ||
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom ||
        !event.deltaY
      )
        return;
      event.preventDefault();
      const pixels =
        event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? box.height : 1);
      zoom(
        Math.exp(Math.max(-1, Math.min(1, pixels * 0.0025))),
        (event.clientX - box.left) / box.width,
      );
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [zoom, hasData, last]);
  const ticks = points
    .slice(start, end + 1)
    .filter((_, i) => i % Math.max(1, Math.ceil((end - start) / 4)) === 0 || i === end - start)
    .map((p) => p.at);
  const showTime = days === '1' || (end - start) * step < 86400000;
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoaded(false);
    setPoints([]);
    setError('');
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const data = await api<{ points: typeof points }>('/cluster/history?days=' + days);
        if (active) {
          setPoints(data.points);
          setError('');
        }
      } catch (e) {
        if (active) setError((e as Error).message);
      } finally {
        if (active) {
          setLoaded(true);
          timer = setTimeout(refresh, days === '1' ? 60000 : 300000);
        }
      }
    };
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [attempt, days]);
  return (
    <section className="dash-panel dash-trend" aria-label="集群利用率与占用率趋势">
      <div className="dash-section-heading">
        <h2>集群趋势</h2>
        <div className="trend-range-pills" role="group" aria-label="集群趋势时间范围">
          {[
            ['1', '24h'],
            ['7', '7d'],
            ['30', '30d'],
            ['90', '90d'],
            ['365', '365d'],
          ].map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={days === value}
              onClick={() => {
                setSelection(null);
                setDays(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="dash-trend-value">
        <span className="trend-key">平均利用率</span>
        <strong>{util == null ? '—' : `${fmt(util)}%`}</strong>
      </div>
      <div className="dash-trend-value dash-occupancy-value">
        <span className="trend-key">
          占用率{' '}
          <small>
            （{occupiedCount} / {occupancyCount} 张）
          </small>
        </span>
        <strong>{occupancy == null ? '—' : `${fmt(occupancy, 1)}%`}</strong>
      </div>
      {error ? (
        <div className="dash-chart-empty" role="status">
          <TriangleAlert size={22} />
          <span>{error}</span>
          <button className="dash-link" onClick={() => setAttempt((v) => v + 1)}>
            重新加载
          </button>
        </div>
      ) : hasData ? (
        <div
          className="dash-chart"
          ref={chart}
          style={{
            position: 'relative',
            touchAction: 'pan-y',
            userSelect: 'none',
            cursor: zoomed ? 'grab' : 'crosshair',
          }}
          onDoubleClick={() => setSelection(null)}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary || last < 2) return;
            const box = e.currentTarget
              .querySelector('.recharts-cartesian-grid')
              ?.getBoundingClientRect();
            if (
              !box?.width ||
              e.clientX < box.left ||
              e.clientX > box.right ||
              e.clientY < box.top ||
              e.clientY > box.bottom
            )
              return;
            gesture.current = {
              id: e.pointerId,
              origin: e.clientX,
              left: box.left,
              width: box.width,
              start,
              end,
              select: !zoomed || e.shiftKey,
            };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const g = gesture.current;
            if (!g || g.id !== e.pointerId) return;
            const x = Math.max(g.left, Math.min(g.left + g.width, e.clientX));
            if (g.select) {
              setBand({
                left: Math.min(g.origin, x) - e.currentTarget.getBoundingClientRect().left,
                width: Math.abs(x - g.origin),
              });
            } else {
              const span = g.end - g.start;
              const first = Math.max(
                0,
                Math.min(
                  last - span,
                  g.start + Math.round(((g.origin - e.clientX) * span) / g.width),
                ),
              );
              setSelection([points[first].at, points[first + span].at]);
            }
          }}
          onPointerUp={(e) => {
            const g = gesture.current;
            if (!g || g.id !== e.pointerId) return;
            if (g.select && Math.abs(g.origin - e.clientX) > 4) {
              const at = (x: number) =>
                Math.min(
                  last,
                  Math.max(
                    0,
                    g.start +
                      Math.round(
                        (g.end - g.start) * Math.min(1, Math.max(0, (x - g.left) / g.width)),
                      ),
                  ),
                );
              const a = at(g.origin),
                b = at(e.clientX);
              if (a !== b) setSelection([points[Math.min(a, b)].at, points[Math.max(a, b)].at]);
            }
            gesture.current = null;
            setBand(null);
          }}
          onLostPointerCapture={() => {
            gesture.current = null;
            setBand(null);
          }}
        >
          {band && (
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                top: 8,
                bottom: 30,
                ...band,
                pointerEvents: 'none',
                background: 'var(--accent)',
                opacity: 0.22,
                zIndex: 1,
              }}
            />
          )}
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={points.slice(start, end + 1)}
              margin={{ top: 8, right: 8, bottom: 0, left: -24 }}
            >
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis
                type="number"
                dataKey="at"
                ticks={ticks}
                domain={['dataMin', 'dataMax']}
                tickFormatter={
                  showTime
                    ? time
                    : (value) =>
                        new Date(value).toLocaleDateString('zh-CN', {
                          month: 'numeric',
                          day: 'numeric',
                          ...(days === '365' ? { year: '2-digit' } : {}),
                        })
                }
                minTickGap={40}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: 'var(--muted)' }}
              />
              <YAxis
                domain={[0, 100]}
                ticks={[0, 50, 100]}
                tickFormatter={(v) => `${v}%`}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: 'var(--muted)' }}
              />
              <Tooltip
                labelFormatter={(v) => formatDateTime(Number(v))}
                formatter={(v, name) => [
                  `${Number(v).toFixed(1)}%`,
                  name === 'occupancy' ? '占用率' : '平均利用率',
                ]}
                contentStyle={{
                  background: 'var(--panel)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  color: 'var(--text)',
                  fontSize: 12,
                }}
              />
              <Area
                dataKey="util"
                type="linear"
                stroke="var(--accent)"
                fill="var(--accent)"
                fillOpacity={0.1}
                strokeWidth={2}
                connectNulls={false}
                isAnimationActive={false}
                dot={false}
              />
              <Area
                dataKey="occupancy"
                type="linear"
                stroke="var(--dash-occupancy)"
                fill="none"
                strokeDasharray="5 3"
                strokeWidth={2}
                connectNulls={false}
                isAnimationActive={false}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="dash-chart-empty">
          <Activity size={24} />
          <span>{loaded ? '暂无历史数据' : '正在加载趋势…'}</span>
        </div>
      )}
      {last > 0 && hasData && (
        <div className="dash-zoom-controls">
          {zoomed && (
            <small className="trend-window">
              {formatDateTime(points[start].at)} – {formatDateTime(points[end].at)}
            </small>
          )}
          <button
            type="button"
            className="dash-link"
            aria-label="放大趋势"
            disabled={end - start <= 1}
            onClick={() => zoom(0.75, 0.5)}
          >
            ＋
          </button>
          <button
            type="button"
            className="dash-link"
            aria-label="缩小趋势"
            disabled={!zoomed}
            onClick={() => zoom(1 / 0.75, 0.5)}
          >
            －
          </button>
          <button
            type="button"
            className="dash-link"
            disabled={!zoomed}
            onClick={() => setSelection(null)}
          >
            恢复全图
          </button>
        </div>
      )}
      <details className="trend-help">
        <summary>指标说明</summary>
        <p>
          平均利用率取自当前 {count}{' '}
          张有效采样卡。占用率按有计算进程的卡占可判断卡的比例计算，排除离线和未知状态。历史值按有效采样时长加权。
        </p>
      </details>
    </section>
  );
}

function GPUCell({ node, gpu, onClick }: { node: Node; gpu: GPU; onClick: () => void }) {
  const state = gpuState(gpu, node);
  return (
    <div className="dash-gpu-wrap">
      <button
        className={`dash-gpu ${state}`}
        onClick={onClick}
        aria-label={`${node.name} GPU ${gpu.index} · ${gpu.name} · ${stateLabels[state]}`}
        aria-describedby={`tip-${node.id}-${gpu.uuid}`}
      >
        {state === 'critical' || state === 'warning' ? (
          <TriangleAlert size={12} />
        ) : state === 'unknown' ? (
          <CircleHelp size={12} />
        ) : state === 'offline' ? (
          <Unplug size={12} />
        ) : null}
        <span>{gpu.index}</span>
      </button>
      <div className="dash-gpu-tip" role="tooltip" id={`tip-${node.id}-${gpu.uuid}`}>
        <strong>{gpu.name}</strong>
        <span>
          {node.name} · GPU {gpu.index}
        </span>
        <span>
          {bad(gpu) ? faultReason(gpu) : stateLabels[state]} · 利用率 {fmt(gpu.util)}%
        </span>
        <span>
          {node.online ? '剩余显存' : '最后上报剩余显存'}{' '}
          {gpu.memory_total != null && gpu.memory_used != null
            ? bytes(Math.max(0, gpu.memory_total - gpu.memory_used))
            : '—'}
        </span>
        <span>
          {users(gpu).join('、') || (gpu.process_status === 'ok' ? '无计算进程' : '使用者未知')}
        </span>
        <b>
          点击查看详情 <ArrowRight size={12} />
        </b>
      </div>
    </div>
  );
}

export function Dashboard({ nodes, updated, error, onQuery, onGPU, onIncidents }: Props) {
  const data = useMemo(() => summarize(nodes), [nodes]);
  const [allModels, setAllModels] = useState(false);
  const [allIssues, setAllIssues] = useState(false);
  const stale = !!error || (!!updated && Date.now() - updated > 20000);
  const totalSlots = data.totalSlots;
  const activeFaults = nodes
    .filter((n) => n.online)
    .flatMap((n) =>
      detectedGPUs(n)
        .filter(bad)
        .map((g) => ({ n, g })),
    );
  const absent = nodes.filter((n) => n.online && missingCount(n) > 0);
  const missing = absent.reduce((sum, n) => sum + missingCount(n), 0);
  const faultCount = activeFaults.length + missing;
  const barSegments: { key: string; label: string; count: number; cls: string }[] = [
    ...(Object.keys(stateLabels) as GPUState[])
      .filter((k) => data.counts[k] > 0)
      .map((k) => ({ key: k, label: stateLabels[k], count: data.counts[k], cls: k })),
    ...(missing > 0 ? [{ key: 'missing', label: '缺失', count: missing, cls: 'missing' }] : []),
  ];
  const expectedConfigured = nodes.some((n) => n.expected > 0);
  return (
    <div className={`dashboard${stale ? ' is-stale' : ''}`}>
      {faultCount > 0 && (
        <section className="incident-ribbon" aria-label="当前异常">
          <strong>
            <TriangleAlert size={16} />
            {faultCount} 张异常 GPU
          </strong>
          {activeFaults.slice(0, 3).map(({ n, g }) => (
            <button
              key={n.id + g.uuid}
              className={`ribbon-chip ${issueTone(g)}`}
              onClick={() => onGPU(n, g)}
            >
              <i aria-hidden="true" />
              {n.name} · GPU {g.index} {faultReason(g)}
            </button>
          ))}
          {absent.slice(0, 2).map((n) => (
            <button
              key={n.id}
              className="ribbon-chip amber"
              onClick={() => onQuery({ nodeId: n.id, status: 'issue-missing' })}
            >
              <i aria-hidden="true" />
              {n.name} · 未检测到 {missingCount(n)} 张
            </button>
          ))}
          <button className="ribbon-link" onClick={onIncidents}>
            进入异常日志 →
          </button>
        </section>
      )}
      <div className="dash-top-grid">
        <section className="dash-availability">
          <div className="dash-eyebrow">
            <Microchip size={20} /> 当前空闲 GPU
            <span className="dash-denom-note">
              {expectedConfigured
                ? `按 ${totalSlots} 张预期核算`
                : `按 ${data.detected} 张已检测核算`}
            </span>
          </div>
          <div className="dash-hero-line">
            <div className="dash-big-number">
              {updated ? data.counts.idle : '—'}
              <span>张可用</span>
            </div>
            <button
              type="button"
              className={`dash-health${data.issues.length ? ' has-issues' : ''}`}
              onClick={() => (faultCount > 0 ? onQuery({ status: 'fault' }) : onIncidents())}
            >
              <Activity size={19} />
              <div>
                <strong>
                  {!updated
                    ? '正在获取状态'
                    : stale
                      ? '数据更新中断'
                      : !nodes.length
                        ? '等待节点接入'
                        : data.issues.length
                          ? `${data.issues.length} 项需关注`
                          : '集群运行正常'}
                </strong>
                <span>
                  {data.online}/{nodes.length} 节点在线
                </span>
              </div>
            </button>
          </div>
          <p className="dash-hero-caption">
            已检测 {data.detected} 张 · 预期 {data.expected} 张 · {data.online}/{nodes.length}{' '}
            节点在线
            {missing > 0 && <strong> · 缺失 {missing} 张</strong>}
          </p>
          <div className="dash-cta-row">
            <button className="dash-primary" onClick={() => onQuery({ status: 'idle' })}>
              <Search size={17} /> 查找 {data.counts.idle} 张空闲 GPU <ArrowRight size={17} />
            </button>
            {faultCount > 0 && (
              <button className="dash-secondary" onClick={() => onQuery({ status: 'fault' })}>
                <TriangleAlert size={15} /> 查异常 ({faultCount})
              </button>
            )}
          </div>
          <div className="dash-capacity">
            <div
              className="dash-capacity-track"
              aria-label={
                barSegments.map((s) => `${s.label} ${s.count} 张`).join('，') || '暂无 GPU'
              }
            >
              {barSegments.map((s) => (
                <span
                  key={s.key}
                  className={s.cls}
                  style={{ width: `${totalSlots ? (s.count / totalSlots) * 100 : 0}%` }}
                />
              ))}
            </div>
            <div className="dash-capacity-labels">
              {(barSegments.length
                ? barSegments
                : [
                    { key: 'idle', label: '空闲', count: 0, cls: 'idle' },
                    { key: 'busy', label: '使用中', count: 0, cls: 'busy' },
                  ]
              ).map((s) => (
                <div key={s.key}>
                  <span>
                    <i className={s.cls} />
                    {s.label} <strong>{s.count}</strong>
                  </span>
                  <small>{totalSlots ? ((s.count / totalSlots) * 100).toFixed(1) : '0'}%</small>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="dash-panel dash-models">
          <div className="dash-section-heading">
            <h2>型号可用情况</h2>
          </div>
          <div className="dash-model-head">
            <span>GPU 型号</span>
            <span>空闲 / 已检测</span>
            <span>显存</span>
          </div>
          {(allModels ? data.models : data.models.slice(0, 3)).map((m) => (
            <button
              key={m.key}
              className="dash-model-row"
              onClick={() => onQuery({ model: m.name, capacity: m.capacity, status: 'idle' })}
              aria-label={`查看 ${m.name} · ${capacityLabel(m.capacity)} 的 ${m.idle} 张空闲 GPU`}
            >
              <strong>{m.name.replace(/^NVIDIA\s+/i, '')}</strong>
              <div>
                <div className="dash-model-bar-line">
                  <div className="dash-model-track">
                    <span style={{ width: `${(m.idle / m.total) * 100}%` }} />
                  </div>
                  <span>
                    {m.idle} / {m.total}
                  </span>
                </div>
                <small>{((m.idle / m.total) * 100).toFixed(1)}% 空闲</small>
              </div>
              <span className="dash-model-memory">{capacityLabel(m.capacity)}</span>
            </button>
          ))}
          {!data.models.length && (
            <div className="dash-inline-empty">
              {updated ? '节点接入后显示型号与可用容量' : '正在获取资源…'}
            </div>
          )}
          {data.models.length > 3 && (
            <button className="dash-link dash-more" onClick={() => setAllModels(!allModels)}>
              {allModels ? '收起型号' : `展开其余 ${data.models.length - 3} 种配置`}
            </button>
          )}
        </section>
      </div>
      <div className="dash-bottom-grid">
        <section className="dash-panel dash-map">
          <div className="dash-section-heading">
            <div>
              <h2>节点负载</h2>
              <p>{nodes.length} 个计算节点 · 按实际 GPU 数量展示</p>
            </div>
          </div>
          <div className="dash-legend">
            {(Object.keys(stateLabels) as GPUState[]).map((k) => (
              <span key={k}>
                <i className={k} />
                {stateLabels[k]}
              </span>
            ))}
            <span>
              <i className="missing" />
              未检测到
            </span>
          </div>
          <div className="dash-node-grid">
            {[...nodes]
              .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
              .map((n) => {
                const detectedList = detectedGPUs(n).sort((a, b) => a.index - b.index);
                const notDetectedList = (n.snapshot.gpus || []).filter(
                  (g) => g.status === 'not_detected',
                );
                const absentTotal = missingCount(n);
                const anonymousMissing = Math.max(0, absentTotal - notDetectedList.length);
                const hasCritical = detectedList.some((g) => gpuState(g, n) === 'critical');
                const hasWarn =
                  absentTotal > 0 || detectedList.some((g) => gpuState(g, n) === 'warning');
                return (
                  <article
                    className={`dash-node${hasCritical ? ' is-critical' : hasWarn ? ' is-warning' : ''}${!n.online ? ' is-offline' : ''}`}
                    key={n.id}
                  >
                    <div className="dash-node-title">
                      <Server size={15} />
                      <button onClick={() => onQuery({ nodeId: n.id })} title={n.name}>
                        {n.name}
                      </button>
                      <span className={n.online ? 'online' : 'offline'}>
                        {n.online ? '在线' : '离线'}
                      </span>
                    </div>
                    <div className="dash-gpus">
                      {detectedList.map((g) => (
                        <GPUCell key={g.uuid} node={n} gpu={g} onClick={() => onGPU(n, g)} />
                      ))}
                      {notDetectedList.map((g) => (
                        <button
                          key={g.uuid}
                          className="missing-slot"
                          aria-label={`${n.name} 未检测到设备 ${g.uuid}`}
                          title={`未检测到 · 最后观测 GPU ${g.index} (${g.uuid})`}
                          onClick={() => onGPU(n, g)}
                        >
                          ?
                        </button>
                      ))}
                      {Array.from({ length: anonymousMissing }, (_, idx) => (
                        <button
                          key={`anon-missing-${idx}`}
                          className="missing-slot"
                          aria-label={`${n.name} 未检测到预期槽位 ${idx + 1}`}
                          title={`未检测到（预期 ${n.expected} 张，当前检测到 ${detectedList.length} 张）`}
                          onClick={() => onQuery({ nodeId: n.id })}
                        >
                          ?
                        </button>
                      ))}
                    </div>
                    {!!n.tags?.length && (
                      <div className="node-tags" aria-label="节点标签">
                        {n.tags.map((tag) => (
                          <span className="node-tag" key={tag}>
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="dash-node-meta">
                      {n.expected > 0 && n.expected !== detectedList.length
                        ? `${detectedList.length}/${n.expected} 张`
                        : `${detectedList.length} 张`}{' '}
                      ·{' '}
                      {[
                        ...new Set(detectedList.map((g) => g.name.replace(/^NVIDIA\s+/i, ''))),
                      ].join(' / ') || '等待采集'}
                    </p>
                    {!n.online && (
                      <p className="dash-node-stale">
                        最后观测 {when(n.sample_at)}
                      </p>
                    )}
                    {absentTotal > 0 && (
                      <p className="dash-missing">
                        <TriangleAlert size={12} />
                        {n.online ? '未检测到' : '最后记录缺失'} {absentTotal} 张 · 预期{' '}
                        {n.expected} 张
                      </p>
                    )}
                  </article>
                );
              })}
          </div>
          {!nodes.length && (
            <div className="dash-map-empty">
              <Server size={32} />
              <h3>{updated ? '连接第一台计算节点' : '正在获取节点…'}</h3>
              <p>接入后，这里会显示每个节点的 GPU 状态。</p>
              <button className="dash-link" onClick={() => onQuery()}>
                前往资源查询 <ArrowRight size={14} />
              </button>
            </div>
          )}
        </section>
        <div className="dash-side">
          <ClusterTrend
            util={data.util}
            count={data.utilCount}
            occupancy={data.occupancy}
            occupiedCount={data.occupiedCount}
            occupancyCount={data.occupancyCount}
          />
          <section className="dash-panel dash-issues">
            <div className="dash-section-heading">
              <h2>
                需要关注 <span className="dash-issue-count">{data.issues.length}</span>
              </h2>
              {data.issues.length > 2 && (
                <button className="dash-link" onClick={() => setAllIssues(!allIssues)}>
                  {allIssues ? '收起' : '查看全部'}
                </button>
              )}
            </div>
            {(allIssues ? data.issues : data.issues.slice(0, 3)).map((issue) => (
              <button
                className={`dash-issue tone-${issue.tone}`}
                key={issue.key}
                onClick={() =>
                  issue.gpu ? onGPU(issue.node, issue.gpu) : onQuery({ nodeId: issue.node.id })
                }
              >
                <TriangleAlert size={18} />
                <span>
                  <strong>{issue.title}</strong>
                  <small>{issue.detail}</small>
                </span>
                <ArrowRight size={13} />
              </button>
            ))}
            {!data.issues.length && (
              <div className="dash-all-good">
                <CheckCircle2 size={22} />
                <span>
                  {!updated
                    ? '正在检查节点状态'
                    : stale
                      ? '等待恢复数据更新'
                      : nodes.length
                        ? '当前没有需要关注的异常'
                        : '等待节点接入'}
                </span>
              </div>
            )}
          </section>
        </div>
      </div>
      <div className="dash-update">
        <Clock3 size={12} />
        {updated
          ? `${stale ? '最后成功更新' : '更新于'} ${time(updated)} · 每 5 秒刷新`
          : '等待首次数据'}
        <span>空闲判定：无计算进程，利用率与显存占用均低于 5%</span>
      </div>
    </div>
  );
}
