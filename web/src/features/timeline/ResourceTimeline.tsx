import { label as statusLabel } from '../gpu/status';
import { memo, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatDateTime } from '../../lib/time';
import type { Node } from '../../types';
import './resources.css';

type Run = { user_id: string; user: string; from: number; to: number; seconds: number };
type Metric = {
  at: number;
  util: number | null;
  memory: number | null;
  memory_percent: number | null;
  occupancy: number | null;
  util_coverage: number;
  memory_coverage: number;
  occupancy_coverage: number;
};
type Resource = { step: number; memory_total: number | null; points: Metric[]; summary: Metric };
type Card = {
  incidents?: { reason: string; opened: number; ended: number | null; prior: boolean }[];
  node: string;
  node_name: string;
  uuid: string;
  model: string;
  runs: Run[];
  resources?: Resource;
};
type Result = { from: number; to: number; resolution: number; gpus: Card[] };
const pct = (n: number | null | undefined) => (n == null ? '—' : `${n.toFixed(0)}%`);
const gib = (n: number) => (n / 1024 ** 3).toFixed(1);
const color = (value: number, memory: boolean) =>
  value === 0
    ? 'var(--panel2)'
    : `color-mix(in srgb, ${memory ? '#7c3aed' : '#008f80'} ${15 + Math.max(0, Math.min(100, value)) * 0.85}%, var(--panel))`;
const username = (run: Run) => run.user || `UID ${run.user_id}`;
const tick = (at: number) =>
  new Date(at).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

const HeatStrip = memo(function HeatStrip({
  resource,
  from,
  to,
  memory,
}: {
  resource: Resource;
  from: number;
  to: number;
  memory: boolean;
}) {
  return (
    <svg viewBox="0 0 1000 18" preserveAspectRatio="none" aria-hidden="true">
      {resource.points.map((p) => {
        const value = memory ? p.memory_percent : p.util;
        return value == null ? null : (
          <rect
            key={p.at}
            x={((p.at - from) / (to - from)) * 1000}
            width={((Math.min(to, p.at + resource.step) - p.at) / (to - from)) * 1000}
            height="18"
            fill={color(value, memory)}
            stroke="var(--panel)"
            strokeWidth=".35"
          />
        );
      })}
    </svg>
  );
});

function MetricDetail({ card, point, to }: { card: Card; point: Metric; to: number }) {
  const r = card.resources!;
  const users = [
    ...new Set(
      card.runs
        .filter((run) => run.from < Math.min(to, point.at + r.step) && run.to > point.at)
        .map(username),
    ),
  ];
  return (
    <div className="resource-tip-content">
      <strong>
        {formatDateTime(point.at)} — {formatDateTime(Math.min(to, point.at + r.step))}
      </strong>
      <span>观测用户：{users.join('、') || '无已知用户'}</span>
      <span className="resource-compute">
        GPU 利用率 <b>{pct(point.util)}</b>
      </span>
      <span className="resource-memory">
        显存使用率 <b>{pct(point.memory_percent)}</b>
      </span>
      <span>
        显存 {point.memory == null ? '—' : `${gib(point.memory)} GiB`}
        {r.memory_total ? ` / ${gib(r.memory_total)} GiB` : ' · 容量未知'}
      </span>
      <span>
        计算覆盖 {pct(point.util_coverage * 100)} · 显存覆盖 {pct(point.memory_coverage * 100)}
      </span>
      <small>整卡指标 · 显存比例按最新已知容量换算</small>
    </div>
  );
}

export function ResourceTimeline({
  data,
  cards,
  onGPU,
  nodes,
  paint,
  initialGPU = '',
}: {
  data: Result;
  cards: Card[];
  onGPU: (node: string, uuid: string) => void;
  nodes: Node[];
  paint: (name: string) => { backgroundColor: string; backgroundImage: string };
  initialGPU?: string;
}) {
  const [overlay, setOverlay] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [hover, setHover] = useState<{ card: Card; point: Metric; x: number; y: number } | null>(
    null,
  );
  useEffect(() => {
    setHover(null);
    if (initialGPU) {
      const found = cards.find((c) => c.uuid === initialGPU);
      setExpanded(found ? JSON.stringify([found.node, found.uuid]) : null);
    } else {
      setExpanded(null);
    }
  }, [data, cards, initialGPU]);
  useEffect(() => {
    const close = () => setHover(null);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.resource-hit')) close();
    };
    const onScroll = () => {
      const focused = document.activeElement;
      if (!focused?.matches('.resource-hit')) return close();
      const box = focused.getBoundingClientRect();
      if (box.bottom < 0 || box.top > window.innerHeight) return close();
      setHover((previous) => previous && { ...previous, x: box.left, y: box.bottom });
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', key);
    window.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', key);
      window.removeEventListener('pointerdown', outside);
    };
  }, []);
  const index = (c: Card) =>
    nodes.find((n) => n.id === c.node)?.snapshot.gpus?.find((g) => g.uuid === c.uuid)?.index;
  const label = (c: Card) => `GPU ${index(c) ?? c.uuid.slice(-8)}`;
  const key = (c: Card) => JSON.stringify([c.node, c.uuid]);
  const machines = [...new Set(cards.map((g) => g.node))].map((node) => ({
    node,
    name: cards.find((g) => g.node === node)!.node_name,
    cards: cards
      .filter((g) => g.node === node)
      .sort((a, b) => (index(a) ?? 999) - (index(b) ?? 999) || a.uuid.localeCompare(b.uuid)),
  }));
  function show(
    card: Card,
    element: HTMLElement,
    clientX?: number,
    clientY?: number,
    pointIndex?: number,
  ) {
    const box = element.getBoundingClientRect();
    const points = card.resources!.points;
    const i =
      pointIndex ??
      Math.min(
        points.length - 1,
        Math.max(
          0,
          Math.floor(
            ((((clientX ?? box.left) - box.left) / box.width) * (data.to - data.from)) /
              card.resources!.step,
          ),
        ),
      );
    if (points[i])
      setHover((previous) =>
        previous?.card === card && previous.point === points[i]
          ? previous
          : { card, point: points[i], x: clientX ?? box.left, y: clientY ?? box.bottom },
      );
  }
  return (
    <>
      <div className="resource-legends">
        {[false, true].map((memory) => (
          <span key={String(memory)}>
            <b>{memory ? '显存使用率' : 'GPU 利用率'}</b>
            {[0, 25, 50, 75, 100].map((v) => (
              <span className="resource-scale" key={v}>
                <i style={{ background: color(v, memory) }} />
                {v}%
              </span>
            ))}
          </span>
        ))}
        <span>
          <i className="resource-missing" />
          无数据
        </span>
      </div>
      <div className="resource-controls-row">
        <label className="overlay-switch">
          <input type="checkbox" checked={overlay} onChange={(e) => setOverlay(e.target.checked)} />{' '}
          叠加用户占用色带
        </label>
        <details className="trend-help">
          <summary>指标说明</summary>
          <p>
            每张卡上下对齐展示计算利用率与显存使用率（均为整卡指标，显存比例按最新已知容量换算）。点击卡行可展开同步双折线图；聚焦热力条后可用方向键 ← / → 逐格查看。
          </p>
        </details>
      </div>
      {!machines.length && <p className="empty">此范围内没有可显示的 GPU。</p>}
      {machines.map((machine) => (
        <section
          className="timeline-machine resource-machine"
          key={machine.node}
          aria-label={`${machine.name} 资源时间轴`}
        >
          <div className="section-line">
            <h2>{machine.name}</h2>
            <span className="muted tiny">{machine.cards.length} 张 GPU</span>
          </div>
          <div className="resource-overview">
            <div className="resource-axis">
              <span>GPU / 指标</span>
              <div>
                {[0, 1, 2, 3, 4].map((i) => (
                  <span key={i} style={{ left: `${i * 25}%` }}>
                    {tick(data.from + ((data.to - data.from) * i) / 4)}
                  </span>
                ))}
              </div>
              <span>区间均值</span>
            </div>
            {machine.cards.map((card) => {
              const r = card.resources;
              if (!r) return <p key={key(card)}>资源数据不可用，请刷新重试。</p>;
              const open = expanded === key(card);
              return (
                <div key={key(card)} className={`resource-row ${open ? 'is-expanded' : ''}`}>
                  <button
                    className="resource-card-toggle"
                    aria-expanded={open}
                    aria-label={`${machine.name} ${label(card)} 资源趋势`}
                    onClick={() => {
                      setExpanded(open ? null : key(card));
                      setHover(null);
                    }}
                    title={card.model}
                  >
                    <span>
                      {open ? '▾' : '▸'} {label(card)}
                    </span>
                    <small>{card.model.replace(/^NVIDIA\s+(GeForce\s+)?/, '')}</small>
                  </button>
                  <div className="resource-pair">
                    {!!card.incidents?.length && (
                      <div className="resource-strip-row">
                        <span>异常</span>
                        <div className="incident-overlay" aria-label="异常观测时段">
                          {card.incidents.map((e, i) => {
                            const start = Math.max(data.from, e.opened),
                              stop = Math.min(data.to, e.ended ?? data.to);
                            const reason =
                              e.reason === 'high_temperature' ? '温度告警' : statusLabel(e.reason);
                            return (
                              <i
                                key={i}
                                title={
                                  reason +
                                  ' · 首次记录 ' +
                                  formatDateTime(e.opened) +
                                  (e.prior ? '（当时已存在）' : '') +
                                  ' · ' +
                                  (e.ended ? formatDateTime(e.ended) + ' 解除' : '尚未解除')
                                }
                                style={{
                                  left: (100 * (start - data.from)) / (data.to - data.from) + '%',
                                  width: (100 * (stop - start)) / (data.to - data.from) + '%',
                                }}
                              />
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {overlay && (
                      <div className="resource-strip-row">
                        <span>用户</span>
                        <div className="user-overlay" aria-label="用户占用时段">
                          {card.runs.map((run, i) => (
                            <i
                              key={i}
                              title={
                                username(run) +
                                ' · ' +
                                formatDateTime(run.from) +
                                ' – ' +
                                formatDateTime(run.to)
                              }
                              style={{
                                ...paint(username(run)),
                                left: (100 * (run.from - data.from)) / (data.to - data.from) + '%',
                                width: (100 * (run.to - run.from)) / (data.to - data.from) + '%',
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                    {[false, true].map((memory) => (
                      <div className="resource-strip-row" key={String(memory)}>
                        <span>{memory ? '显存' : '计算'}</span>
                        <button
                          className="resource-hit"
                          aria-label={`${machine.name} ${label(card)} ${memory ? '显存使用率' : 'GPU 利用率'}，左右键查看，回车展开`}
                          onPointerMove={(e) => {
                            if (e.pointerType !== 'touch')
                              show(card, e.currentTarget, e.clientX, e.clientY);
                          }}
                          onPointerLeave={(e) => {
                            if (document.activeElement !== e.currentTarget) setHover(null);
                          }}
                          onFocus={(e) => show(card, e.currentTarget)}
                          onBlur={() => setHover(null)}
                          onClick={(e) => {
                            setExpanded(key(card));
                            show(
                              card,
                              e.currentTarget,
                              e.clientX || undefined,
                              e.clientY || undefined,
                            );
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                              e.preventDefault();
                              const current =
                                hover?.card === card ? r.points.indexOf(hover.point) : 0;
                              show(
                                card,
                                e.currentTarget,
                                undefined,
                                undefined,
                                Math.max(
                                  0,
                                  Math.min(
                                    r.points.length - 1,
                                    current + (e.key === 'ArrowRight' ? 1 : -1),
                                  ),
                                ),
                              );
                            }
                          }}
                        >
                          <HeatStrip resource={r} from={data.from} to={data.to} memory={memory} />
                        </button>
                        <b className={memory ? 'resource-memory' : 'resource-compute'}>
                          {pct(memory ? r.summary.memory_percent : r.summary.util)}
                        </b>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          {machine.cards
            .filter((c) => key(c) === expanded && c.resources)
            .map((card) => {
              const r = card.resources!;
              const lanes = [...new Set(card.runs.map((run) => run.user_id))];
              return (
                <div
                  className="resource-expanded"
                  key={key(card)}
                  aria-label={`${machine.name} ${label(card)} 展开详情`}
                >
                  {nodes
                    .find((n) => n.id === card.node)
                    ?.snapshot.gpus?.some((g) => g.uuid === card.uuid) && (
                    <button className="dash-link" onClick={() => onGPU(card.node, card.uuid)}>
                      查看当前 GPU 诊断 ↗
                    </button>
                  )}
                  <div className="resource-detail-heading">
                    <h3>{label(card)} · 资源趋势</h3>
                    <div>
                      <span title={`有效观测覆盖 ${pct(r.summary.occupancy_coverage * 100)}`}>
                        占用率 <b>{pct(r.summary.occupancy)}</b>
                      </span>
                      <span className="resource-compute">
                        平均 GPU 利用率 <b>{pct(r.summary.util)}</b>
                      </span>
                      <span className="resource-memory">
                        平均显存使用率 <b>{pct(r.summary.memory_percent)}</b>
                      </span>
                    </div>
                  </div>
                  <div className="resource-chart-legend">
                    <span className="resource-compute">● GPU 利用率</span>
                    <span className="resource-memory">● 显存使用率</span>
                  </div>
                  <div className="resource-chart">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={r.points}
                        margin={{ top: 12, right: 16, bottom: 8, left: 0 }}
                      >
                        <CartesianGrid stroke="var(--border)" vertical={false} />
                        <XAxis
                          dataKey="at"
                          type="number"
                          domain={[data.from, data.to]}
                          tickFormatter={tick}
                          minTickGap={60}
                          tick={{ fontSize: 10, fill: 'var(--muted)' }}
                        />
                        <YAxis
                          domain={[0, 100]}
                          ticks={[0, 50, 100]}
                          width={44}
                          tickFormatter={(v) => `${v}%`}
                          tick={{ fontSize: 11, fill: 'var(--muted)' }}
                        />
                        <Tooltip
                          content={({ active, payload }) =>
                            active && payload?.[0] ? (
                              <div className="resource-chart-tooltip">
                                <MetricDetail
                                  card={card}
                                  point={payload[0].payload as Metric}
                                  to={data.to}
                                />
                              </div>
                            ) : null
                          }
                        />
                        <Line
                          dataKey="util"
                          name="GPU 利用率"
                          stroke="#009c87"
                          strokeWidth={2}
                          dot={false}
                          connectNulls={false}
                          isAnimationActive={false}
                        />
                        <Line
                          dataKey="memory_percent"
                          name="显存使用率"
                          stroke="#8b5cf6"
                          strokeWidth={2}
                          dot={false}
                          connectNulls={false}
                          isAnimationActive={false}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="resource-user-row">
                    <span className="muted tiny">用户占用</span>
                    <div
                      className="timeline-track"
                      style={{ height: Math.max(18, lanes.length * 18) }}
                    >
                      {card.runs.map((run, i) => (
                        <span
                          className="timeline-band"
                          key={i}
                          title={`${username(run)} · ${formatDateTime(run.from)} — ${formatDateTime(run.to)}`}
                          style={{
                            left: `${((run.from - data.from) / (data.to - data.from)) * 100}%`,
                            width: `${((run.to - run.from) / (data.to - data.from)) * 100}%`,
                            top: lanes.indexOf(run.user_id) * 18,
                            height: 18,
                            ...paint(username(run)),
                          }}
                        >
                          {(run.to - run.from) / (data.to - data.from) > 0.08 ? username(run) : ''}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="resource-users">
                    {[...new Set(card.runs.map(username))].map((name) => (
                      <span key={name}>
                        <i style={paint(name)} />
                        {name}
                      </span>
                    ))}
                  </div>
                  <p className="muted tiny resource-note">
                    计算覆盖 {pct(r.summary.util_coverage * 100)} · 显存覆盖{' '}
                    {pct(r.summary.memory_coverage * 100)} · 占用判断覆盖{' '}
                    {pct(r.summary.occupancy_coverage * 100)} · 每格约 {Math.round(r.step / 60000)}{' '}
                    分钟，有效采样时长加权。无数据不计为零。
                  </p>
                </div>
              );
            })}
        </section>
      ))}
      {hover &&
        createPortal(
          <div
            className="resource-floating-tip"
            role="tooltip"
            style={{
              left: Math.max(8, Math.min(innerWidth - 288, hover.x + 12)),
              top: Math.max(8, Math.min(innerHeight - 270, hover.y + 18)),
            }}
          >
            <strong>
              {hover.card.node_name} · {label(hover.card)}
            </strong>
            <MetricDetail card={hover.card} point={hover.point} to={data.to} />
          </div>,
          document.body,
        )}
    </>
  );
}
