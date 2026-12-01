import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, LoaderCircle, RefreshCw, X } from 'lucide-react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { formatDateTime, localDateInput } from '../../lib/time';
import type { Node } from '../../types';
import './timeline.css';
import { ResourceTimeline } from './ResourceTimeline';

type Run = { user_id: string; user: string; from: number; to: number; seconds: number };
type Card = { node: string; node_name: string; uuid: string; model: string; runs: Run[] };
type Result = { from: number; to: number; resolution: number; gpus: Card[] };
const label = (r: Run) => r.user || `UID ${r.user_id}`;
const shortModel = (model: string) =>
  model
    .replace(/^NVIDIA\s+/i, '')
    .replace(/^(?:GeForce\s+)?(?:RTX|GTX)\s+/i, '')
    .replace(/\s+Blackwell.*$/i, '')
    .replace(/\s+(?:Server|Workstation) Edition$/i, '')
    .replace(/\s+SUPER\b/i, 'S')
    .replace(/\s+D\b/i, 'D')
    .replace(/\s+Ti\b/i, 'Ti');
const palette = [
  '#2374ce',
  '#b75a13',
  '#16804a',
  '#c13888',
  '#7644c0',
  '#00888f',
  '#c33131',
  '#798318',
  '#86513a',
  '#b38100',
  '#334d86',
  '#8f405f',
  '#316b35',
  '#006baf',
  '#b94414',
  '#625d9d',
  '#9b762c',
  '#4d7572',
  '#ad3082',
  '#536714',
];
function hashUserColor(name: string) {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % palette.length;
}
function userPaint(index: number) {
  return {
    backgroundColor: palette[index % palette.length],
    backgroundImage:
      index < 10
        ? 'none'
        : `repeating-linear-gradient(${index % 2 ? 45 : -45}deg, transparent, transparent 4px, #ffffff38 4px, #ffffff38 6px)`,
  };
}
type Detail = { card: Card; run: Run; x: number; top: number; bottom: number; pinned: boolean };
const hours = (seconds: number) =>
  (seconds / 3600).toLocaleString('zh-CN', { maximumFractionDigits: 2 });

export function OccupancyTimeline({
  nodes,
  onGPU,
  initialNode = '',
  initialGPU = '',
}: {
  nodes: Node[];
  onGPU: (node: string, uuid: string) => void;
  initialNode?: string;
  initialGPU?: string;
}) {
  const [view, setView] = useState<'users' | 'resources'>('resources');
  const [period, setPeriod] = useState('1'),
    [selectedNodes, setSelectedNodes] = useState<string[]>(() =>
      initialNode ? [initialNode] : [],
    );
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState(() => localDateInput(new Date(Date.now() - 86400000)));
  const [end, setEnd] = useState(() => localDateInput(new Date()));
  const [users, setUsers] = useState('');
  const [revision, setRevision] = useState(0),
    [data, setData] = useState<Result | null>(null);
  const [busy, setBusy] = useState(true),
    [error, setError] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (initialNode) setSelectedNodes([initialNode]);
  }, [initialNode]);
  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: PointerEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as globalThis.Node)) {
        setPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickerOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [pickerOpen]);
  const [tooltipPosition, setTooltipPosition] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    if (!detail || !tooltipRef.current) return;
    const rect = tooltipRef.current.getBoundingClientRect();
    const left = Math.max(8, Math.min(innerWidth - rect.width - 8, detail.x - rect.width / 2));
    const above = detail.top - rect.height - 10;
    const top = Math.max(
      8,
      Math.min(innerHeight - rect.height - 8, above >= 8 ? above : detail.bottom + 10),
    );
    setTooltipPosition({ left, top });
  }, [detail]);
  useEffect(() => {
    const close = () => setDetail(null);
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.timeline-band')) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', key);
    };
  }, []);
  function showDetail(card: Card, run: Run, element: HTMLElement, pinned = false, x?: number) {
    const rect = element.getBoundingClientRect();
    setDetail({
      card,
      run,
      x: x ?? rect.left + rect.width / 2,
      top: rect.top,
      bottom: rect.bottom,
      pinned,
    });
  }
  const query = useMemo(() => {
    const to = period === 'custom' ? new Date(end).getTime() : Date.now();
    const from = period === 'custom' ? new Date(start).getTime() : to - Number(period) * 86400000;
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || to - from > 31 * 86400000)
      return null;
    const params = new URLSearchParams({ from: String(from), to: String(to) });
    if (view === 'resources') params.set('metrics', '1');
    selectedNodes.forEach((id) => params.append('node', id));
    return params.toString();
  }, [period, selectedNodes, start, end, revision, view]);
  useEffect(() => {
    let active = true;
    setData(null);
    setDetail(null);
    setError('');
    setBusy(true);
    if (!query) {
      setBusy(false);
      setError('请选择不超过 31 天的有效时间范围');
      return;
    }
    const timer = setTimeout(() => {
      api<Result>('/timeline?' + query)
        .then((result) => {
          if (active) setData(result);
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
  }, [query]);
  const wanted = users
    .toLowerCase()
    .split(/[\s,，]+/)
    .filter(Boolean);
  const matches = (r: Run) =>
    !wanted.length || wanted.includes(label(r).toLowerCase()) || wanted.includes(r.user_id);
  const names = [
    ...new Set((data?.gpus || []).flatMap((g) => g.runs.filter(matches).map(label))),
  ].sort();
  const cards = useMemo(
    () =>
      (data?.gpus || [])
        .map((card) => ({
          ...card,
          runs: card.runs.filter(matches),
        }))
        .filter((card) => !wanted.length || card.runs.length > 0),
    [data, users],
  );
  const machines = [...new Set(cards.map((g) => g.node))].map((id) => ({
    id,
    name: cards.find((g) => g.node === id)!.node_name,
    cards: cards
      .filter((g) => g.node === id)
      .sort((a, b) => (gpuIndex(a) ?? 999) - (gpuIndex(b) ?? 999) || a.uuid.localeCompare(b.uuid)),
  }));
  function gpuIndex(card: Card) {
    return nodes.find((n) => n.id === card.node)?.snapshot.gpus?.find((g) => g.uuid === card.uuid)
      ?.index;
  }
  const gpuLabel = (card: Card) =>
    gpuIndex(card) == null ? card.uuid.slice(-8) : String(gpuIndex(card));
  const paint = (name: string) => userPaint(hashUserColor(name));
  return (
    <div className="occupancy-timeline">
      <div className="filters">
        <Select aria-label="时间轴范围" value={period} onChange={(e) => setPeriod(e.target.value)}>
          <option value="1">最近 24 小时</option>
          <option value="2">最近 48 小时</option>
          <option value="7">最近 7 天</option>
          <option value="30">最近 30 天</option>
          <option value="custom">自定义时间</option>
        </Select>
        <div className="timeline-machine-picker" ref={pickerRef}>
          <button
            type="button"
            className="select-trigger timeline-picker-trigger"
            aria-label="选择时间轴机器"
            aria-expanded={pickerOpen}
            onClick={() => setPickerOpen((v) => !v)}
          >
            <span>
              {selectedNodes.length === 0
                ? '全部机器'
                : selectedNodes.length === 1
                  ? nodes.find((n) => n.id === selectedNodes[0])?.name || '已选 1 台'
                  : `已选 ${selectedNodes.length} 台机器`}
            </span>
            <ChevronDown size={14} className={pickerOpen ? 'rotate' : undefined} />
          </button>
          {pickerOpen && (
            <div className="timeline-machine-options" role="group" aria-label="时间轴机器">
              <label>
                <input
                  type="checkbox"
                  checked={selectedNodes.length === 0}
                  onChange={() => setSelectedNodes([])}
                />
                全部机器
              </label>
              {nodes.map((n) => (
                <label key={n.id}>
                  <input
                    type="checkbox"
                    checked={selectedNodes.includes(n.id)}
                    onChange={(e) =>
                      setSelectedNodes((prev) =>
                        e.target.checked ? [...prev, n.id] : prev.filter((id) => id !== n.id),
                      )
                    }
                  />
                  {n.name}
                </label>
              ))}
            </div>
          )}
        </div>
        <input
          aria-label="时间轴用户"
          placeholder="按用户名或 UID 过滤（空格分隔；可与机器组合）"
          value={users}
          onChange={(e) => {
            setUsers(e.target.value);
            setDetail(null);
          }}
        />
        <Button variant="outline" disabled={busy} onClick={() => setRevision((x) => x + 1)}>
          <RefreshCw size={14} className={busy ? 'timeline-spin' : undefined} />
          刷新
        </Button>
      </div>
      <div className="timeline-toolbar-row">
        <div className="resource-view-switch" role="group" aria-label="时间轴视图">
          <button
            type="button"
            aria-pressed={view === 'resources'}
            onClick={() => {
              setView('resources');
              setDetail(null);
            }}
          >
            资源使用
          </button>
          <button
            type="button"
            aria-pressed={view === 'users'}
            onClick={() => {
              setView('users');
              setDetail(null);
            }}
          >
            用户占用
          </button>
        </div>
        {data && (
          <div className="timeline-range muted tiny tabular">
            {formatDateTime(data.from)} — {formatDateTime(data.to)}
          </div>
        )}
      </div>
      {(selectedNodes.length > 0 || users) && (
        <div className="filter-result timeline-active-filters" role="status">
          <div className="timeline-chips">
            {selectedNodes.length > 0 && (
              <button
                type="button"
                className="filter-chip"
                onClick={() => setSelectedNodes([])}
              >
                机器：
                {selectedNodes
                  .map((id) => nodes.find((n) => n.id === id)?.name || id)
                  .join('、')}{' '}
                <X size={12} />
              </button>
            )}
            {users && (
              <button type="button" className="filter-chip" onClick={() => setUsers('')}>
                用户：{users} <X size={12} />
              </button>
            )}
            <span className="muted tiny">
              {data ? `命中 ${cards.length} 张 GPU` : '读取中…'}
            </span>
          </div>
          <button
            type="button"
            className="dash-link"
            onClick={() => {
              setSelectedNodes([]);
              setUsers('');
            }}
          >
            清除全部筛选
          </button>
        </div>
      )}
      {period === 'custom' && (
        <div className="filters">
          <label className="form-field">
            开始时间
            <input
              aria-label="时间轴开始时间"
              type="datetime-local"
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <label className="form-field">
            结束时间
            <input
              aria-label="时间轴结束时间"
              type="datetime-local"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
        </div>
      )}
      {error && (
        <div className="alert" role="alert">
          {error}
        </div>
      )}
      {busy && (
        <div
          className="timeline-loading"
          role="status"
          aria-label="正在加载时间轴"
          aria-busy="true"
        >
          <div className="timeline-loading-label">
            <LoaderCircle size={16} className="timeline-spin" />
            正在加载时间轴…
          </div>
          {[0, 1].map((panel) => (
            <div className="timeline-machine timeline-skeleton" key={panel} aria-hidden="true">
              <div className="timeline-skeleton-heading" />
              {[0, 1, 2, 3].map((row) => (
                <div className="timeline-skeleton-row" key={row}>
                  <i />
                  <div>
                    <span style={{ left: `${row * 11}%`, width: `${45 - row * 6}%` }} />
                    <span style={{ left: '70%', width: '22%' }} />
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      {data && (
        <>
          {view === 'resources' ? (
            <ResourceTimeline
              data={data}
              cards={cards}
              nodes={nodes}
              paint={paint}
              onGPU={onGPU}
              initialGPU={initialGPU}
            />
          ) : (
            <>
              <div className="timeline-legend" aria-label="用户图例">
                {names.map((name) => (
                  <span key={name}>
                    <i style={paint(name)} />
                    {name}
                  </span>
                ))}
              </div>
              {!cards.some((g) => g.runs.length) && (
                <p className="empty">此范围内未记录到所选用户占用。</p>
              )}
              {machines.map((machine) => (
                <section
                  className="timeline-machine"
                  key={machine.id}
                  aria-label={`${machine.name} 时间轴`}
                >
                  <div className="section-line">
                    <h2>{machine.name}</h2>
                    <span className="muted tiny">{machine.cards.length} 张 GPU</span>
                  </div>
                  <div className="timeline-axis">
                    <span className="timeline-label-heading">
                      <span>型号</span>
                      <span>卡号</span>
                    </span>
                    <div>
                      {Array.from({ length: 5 }, (_, i) => {
                        const at = data.from + ((data.to - data.from) * i) / 4;
                        return (
                          <span key={i} className={`tick tick-${i}`} style={{ left: `${i * 25}%` }}>
                            {new Date(at).toLocaleString('zh-CN', {
                              month: '2-digit',
                              day: '2-digit',
                              ...(data.to - data.from <= 2 * 86400000
                                ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
                                : {}),
                            })}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                  {machine.cards.map((card) => {
                    const lanes = [...new Set(card.runs.map((r) => r.user_id))].sort();
                    const height = Math.max(32, lanes.length * 20);
                    return (
                      <div className="timeline-gpu" key={card.uuid}>
                        <button
                          type="button"
                          className="timeline-gpu-label timeline-gpu-btn"
                          title={`${card.uuid} · ${card.model}（点击查看详情）`}
                          onClick={() => onGPU(card.node, card.uuid)}
                        >
                          <span className="timeline-gpu-model">{shortModel(card.model)}</span>
                          <span>{gpuLabel(card)}</span>
                        </button>
                        <div
                          className="timeline-track"
                          style={{ height }}
                          aria-label={`GPU ${gpuLabel(card)} ${card.model}`}
                        >
                          {card.runs.map((run, i) => {
                            const name = label(run),
                              width = ((run.to - run.from) / (data.to - data.from)) * 100;
                            const description = `${machine.name} GPU ${gpuLabel(card)} · ${name} (UID ${run.user_id}) · ${formatDateTime(run.from)} — ${formatDateTime(run.to)} · 记录 ${hours(run.seconds)} 卡时`;
                            return (
                              <button
                                type="button"
                                key={`${run.user_id}-${run.from}-${i}`}
                                className="timeline-band"
                                aria-label={description}
                                aria-describedby={
                                  detail?.run === run ? 'timeline-tooltip' : undefined
                                }
                                style={{
                                  left: `${((run.from - data.from) / (data.to - data.from)) * 100}%`,
                                  width: `${width}%`,
                                  top: `${(lanes.indexOf(run.user_id) / Math.max(lanes.length, 1)) * 100}%`,
                                  height: `${100 / Math.max(lanes.length, 1)}%`,
                                  ...paint(name),
                                }}
                                onPointerEnter={(e) => {
                                  if (e.pointerType !== 'touch')
                                    showDetail(card, run, e.currentTarget, false, e.clientX);
                                }}
                                onPointerLeave={() =>
                                  setDetail((previous) => (previous?.pinned ? previous : null))
                                }
                                onFocus={(e) => showDetail(card, run, e.currentTarget)}
                                onBlur={() => setDetail(null)}
                                onClick={(e) =>
                                  showDetail(
                                    card,
                                    run,
                                    e.currentTarget,
                                    true,
                                    e.clientX || undefined,
                                  )
                                }
                              >
                                {width >= 8 ? name : ''}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </section>
              ))}
            </>
          )}
          {detail &&
            createPortal(
              <div
                ref={tooltipRef}
                id="timeline-tooltip"
                className="timeline-tooltip"
                role="tooltip"
                style={tooltipPosition}
              >
                <strong>
                  {detail.card.node_name} · GPU {gpuLabel(detail.card)} · {label(detail.run)} (UID{' '}
                  {detail.run.user_id})
                </strong>
                <span>
                  {formatDateTime(detail.run.from)} — {formatDateTime(detail.run.to)}
                </span>
                <span>
                  {detail.card.model} · {hours(detail.run.seconds)} 卡时 ·{' '}
                  {data.resolution === 60000 ? '分钟' : '小时'}汇总
                </span>
              </div>,
              document.body,
            )}
        </>
      )}
    </div>
  );
}
