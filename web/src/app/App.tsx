import { ShellNav } from './ShellNav';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, ArrowUpRight, ChevronRight, Moon, Plus, Sun, X } from 'lucide-react';
import { api } from '../api/client';
import { bad, detectedGPUs, missingCount } from '../features/gpu/status';
import { Login } from '../features/auth/Login';
import { ResourceQuery, type QueryFilters } from '../features/nodes/ResourceQuery';
import { IncidentLog } from '../features/gpu/IncidentLog';
import { GPUDetail } from '../features/gpu/GPUDetail';
import { Enrollment } from '../features/nodes/Enrollment';
import { Settings } from '../features/settings/Settings';
import { Button } from '../components/ui/button';
import { UserStats } from '../features/statistics/UserStats';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { useSession } from '../features/auth/useSession';
import { useNodes } from '../features/nodes/useNodes';
import { Dashboard } from '../features/dashboard/Dashboard';
import { HeaderClock } from '../components/HeaderClock';
import { OccupancyTimeline } from '../features/timeline/OccupancyTimeline';

const validPages = new Set(['dashboard', 'overview', 'timeline', 'stats', 'incidents', 'settings']);
function readUrlState() {
  const params = new URLSearchParams(window.location.search);
  const rawPage = params.get('page') || 'dashboard';
  const page = validPages.has(rawPage) ? rawPage : 'dashboard';
  const filters: QueryFilters = {
    search: params.get('q') || '',
    status: params.get('status') || 'all',
    sort: params.get('sort') || 'name',
    free: params.get('free') || '0',
    model: params.get('model') || '',
    capacity: params.get('capacity') || '',
    tag: params.get('tag') || '',
    nodeId: params.get('node') || '',
  };
  const gpu = params.get('gpu');
  const node = params.get('gpuNode');
  return {
    page,
    filters,
    selected: node && gpu ? { node, gpu } : null,
  };
}

export function App() {
  const { user, ready, signIn, signOut } = useSession();
  const { nodes, updated, error, setError, refresh } = useNodes(user);
  const initial = useMemo(() => readUrlState(), []);
  const [page, setPageState] = useState(initial.page),
    [dark, setDark] = useState(localStorage.getItem('gpu-theme') === 'dark'),
    [selected, setSelected] = useState<{ node: string; gpu: string } | null>(initial.selected),
    [timelineTarget, setTimelineTarget] = useState<{ node: string; gpu: string }>({
      node: '',
      gpu: '',
    }),
    [incidentNode, setIncidentNode] = useState(''),
    [add, setAdd] = useState(false),
    [code, setCode] = useState(''),
    [pending, setPending] = useState(false);
  const [filters, setFilters] = useState<QueryFilters>(initial.filters);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('gpu-theme', dark ? 'dark' : 'light');
  }, [dark]);
  useEffect(() => {
    const params = new URLSearchParams();
    if (page !== 'dashboard') params.set('page', page);
    if (page === 'overview') {
      if (filters.search) params.set('q', filters.search);
      if (filters.status !== 'all') params.set('status', filters.status);
      if (filters.sort !== 'name') params.set('sort', filters.sort);
      if (filters.free !== '0') params.set('free', filters.free);
      if (filters.model) params.set('model', filters.model);
      if (filters.capacity) params.set('capacity', filters.capacity);
      if (filters.tag) params.set('tag', filters.tag);
      if (filters.nodeId) params.set('node', filters.nodeId);
    }
    if (selected) {
      params.set('gpuNode', selected.node);
      params.set('gpu', selected.gpu);
    }
    const next = params.toString() ? `?${params.toString()}` : window.location.pathname;
    if (next !== window.location.search && next !== window.location.pathname + window.location.search) {
      window.history.replaceState(null, '', next);
    }
  }, [page, filters, selected]);
  useEffect(() => {
    const onPop = () => {
      const next = readUrlState();
      setPageState(next.page);
      setFilters(next.filters);
      setSelected(next.selected);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const navigate = useCallback((nextPage: string) => {
    setPageState(nextPage);
    const params = new URLSearchParams(window.location.search);
    if (nextPage === 'dashboard') params.delete('page');
    else params.set('page', nextPage);
    const qs = params.toString();
    window.history.pushState(null, '', qs ? `?${qs}` : window.location.pathname);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !e.metaKey &&
        !e.ctrlKey
      ) {
        e.preventDefault();
        if (page !== 'overview') navigate('overview');
        setTimeout(() => document.getElementById('query-search-input')?.focus(), 40);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [page, navigate]);
  const clearFilters = () =>
    setFilters({
      search: '',
      status: 'all',
      sort: 'name',
      free: '0',
      model: '',
      capacity: '',
      tag: '',
      nodeId: '',
    });
  const updateFilters = (patch: Partial<QueryFilters>) =>
    setFilters((prev) => ({ ...prev, ...patch }));
  const openGPU = (node: string, gpu: string) => setSelected({ node, gpu });
  const all = useMemo(
    () => nodes.flatMap((n) => detectedGPUs(n).map((g) => ({ g, n }))),
    [nodes],
  );
  const faults = all.filter(({ g, n }) => n.online && bad(g)).length;
  const missing = nodes.reduce((sum, n) => sum + (n.online ? missingCount(n) : 0), 0);
  const incidentCount = faults + missing;
  const models = useMemo(() => [...new Set(all.map(({ g }) => g.name))].sort(), [all]);
  const selectedNode = nodes.find((n) => n.id === selected?.node),
    selectedGPU = selectedNode?.snapshot.gpus?.find((g) => g.uuid === selected?.gpu);
  const [createError, setCreateError] = useState('');
  const perform = async (
    fn: () => Promise<unknown>,
    refreshAfter = true,
    onError?: (message: string) => void,
  ) => {
    setPending(true);
    try {
      await fn();
      if (refreshAfter) await refresh();
    } catch (e) {
      if (onError) onError((e as Error).message);
      else setError((e as Error).message);
    } finally {
      setPending(false);
    }
  };
  if (!ready)
    return (
      <div className="loading">
        <Activity className="pulse" />
        正在连接面板…
      </div>
    );
  if (!user) return <Login onLogin={signIn} dark={dark} onToggleDark={() => setDark(!dark)} />;
  return (
    <div className={`app-shell${page === 'dashboard' ? ' dashboard-shell' : ''}`}>
      <a href="#main-content" className="skip-link">
        跳至主内容
      </a>
      <ShellNav
        user={user}
        page={page}
        navigate={navigate}
        logout={() => perform(signOut, false)}
        nodeCount={nodes.length}
        incidentCount={incidentCount}
      />
      <main className="main" id="main-content">
        <header className="topbar">
          <span className="mobile-brand">CardScope</span><div className="breadcrumb">
            {page !== 'dashboard' && (
              <>
                <span className="breadcrumb-prefix">
                  监控面板 <ChevronRight size={14} />
                </span>
                <strong>
                  {page === 'overview'
                    ? '资源查询'
                    : page === 'stats'
                      ? '使用统计'
                      : page === 'timeline'
                        ? '时间轴'
                        : page === 'incidents'
                          ? '异常日志'
                          : '节点管理'}
                </strong>
              </>
            )}
          </div>
          <div className="topbar-right">
            <HeaderClock />
            <button
              className="icon-button"
              onClick={() => setDark(!dark)}
              aria-label={dark ? '切换浅色' : '切换深色'}
            >
              {dark ? <Sun size={18} /> : <Moon size={18} />}
            </button>
          </div>
        </header>
        <div className="page">
          <div className="page-heading">
            <div>
              <h1>
                {page === 'dashboard'
                  ? '集群概览'
                  : page === 'overview'
                    ? '资源查询'
                    : page === 'timeline'
                      ? '时间轴'
                      : page === 'stats'
                        ? '使用统计'
                        : page === 'incidents'
                          ? '异常日志'
                          : '节点管理'}
              </h1>

            </div>
            {user.role === 'admin' && page === 'settings' && (
              <Button
                onClick={() => {
                  setCode('');
                  setAdd(true);
                }}
              >
                <Plus size={16} />
                添加节点
              </Button>
            )}
          </div>
          {error && (
            <div className="alert">
              <Activity size={16} />
              {error}
              <button aria-label="关闭错误" onClick={() => setError('')}>
                <X size={16} />
              </button>
            </div>
          )}
          {page === 'dashboard' && (
            <Dashboard
              onIncidents={() => {
                setIncidentNode('');
                navigate('incidents');
              }}
              nodes={nodes}
              updated={updated}
              error={error}
              onGPU={(n, g) => setSelected({ node: n.id, gpu: g.uuid })}
              onQuery={(options = {}) => {
                setFilters({
                  search: options.search || '',
                  nodeId: options.nodeId || '',
                  status: options.status || 'all',
                  model: options.model || '',
                  capacity: options.capacity || '',
                  tag: '',
                  free: '0',
                  sort: 'name',
                });
                navigate('overview');
              }}
            />
          )}
          {page === 'overview' && (
            <ResourceQuery
              nodes={nodes}
              updated={updated}
              filters={filters}
              onChange={updateFilters}
              onClear={clearFilters}
              onGPU={(n, g) => setSelected({ node: n.id, gpu: g.uuid })}
            />
          )}
          {page === 'incidents' && (
            <IncidentLog
              nodes={nodes}
              onGPU={openGPU}
              initialNode={incidentNode}
              onNode={(id) => {
                setFilters({
                  search: '',
                  nodeId: id,
                  status: 'all',
                  model: '',
                  capacity: '',
                  tag: '',
                  free: '0',
                  sort: 'name',
                });
                navigate('overview');
              }}
            />
          )}
          {page === 'stats' && (
            <UserStats nodes={nodes} models={models} request={api} onGPU={openGPU} />
          )}
          {page === 'timeline' && (
            <OccupancyTimeline
              nodes={nodes}
              onGPU={openGPU}
              initialNode={timelineTarget.node}
              initialGPU={timelineTarget.gpu}
            />
          )}
          {page === 'settings' && user.role === 'admin' && (
            <Settings
              nodes={nodes}
              pending={pending}
              perform={perform}
              onCode={(c) => {
                setCode(c);
                setAdd(true);
              }}
            />
          )}
        </div>
      </main>
      <Dialog
        open={add}
        onOpenChange={(v) => {
          setAdd(v);
          setCreateError('');
          if (!v) setCode('');
        }}
      >
        <DialogContent>
          <DialogTitle className="dialog-title">
            {code ? '节点接入已准备好' : '添加计算节点'}
          </DialogTitle>
          <DialogDescription className="muted">
            {code ? '接入码 15 分钟内有效，只能使用一次。' : '为服务器设置一个容易辨认的名称。'}
          </DialogDescription>
          {code ? (
            <Enrollment code={code} />
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const name = new FormData(e.currentTarget).get('name');
                setCreateError('');
                perform(
                  async () => {
                    const d = await api<{ code: string }>('/nodes', 'POST', { name });
                    setCode(d.code);
                  },
                  true,
                  setCreateError,
                );
              }}
            >
              <label className="form-field">
                节点名称
                <input
                  name="name"
                  required
                  maxLength={128}
                  placeholder="例如 training-01"
                  aria-invalid={!!createError}
                  aria-describedby={createError ? 'create-node-error' : undefined}
                  onChange={() => setCreateError('')}
                  autoFocus
                />
              </label>
              {createError && (
                <p id="create-node-error" role="alert" className="field-error">
                  {createError}
                </p>
              )}
              <Button disabled={pending} type="submit">
                生成接入码
                <ArrowUpRight size={16} />
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!selectedGPU}
        onOpenChange={(v) => {
          if (!v) setSelected(null);
        }}
      >
        {selectedGPU && selectedNode && (
          <DialogContent wide>
            <GPUDetail
              g={selectedGPU}
              node={selectedNode}
              onTimeline={(nodeId, gpuUuid) => {
                setSelected(null);
                setTimelineTarget({ node: nodeId, gpu: gpuUuid });
                navigate('timeline');
              }}
              onIncidents={(nodeId) => {
                setSelected(null);
                setIncidentNode(nodeId);
                navigate('incidents');
              }}
            />
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
