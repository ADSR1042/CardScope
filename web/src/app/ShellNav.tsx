import { useState } from 'react';
import {
  LayoutGrid,
  Search,
  Clock3,
  ShieldCheck,
  ChartNoAxesCombined,
  Settings2,
  Ellipsis,
  LogOut,
} from 'lucide-react';
import { BrandMark } from '../components/BrandMark';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../components/ui/dialog';
import type { User } from '../types';

const primary = [
  { id: 'dashboard', title: '集群概览', short: '概览', icon: LayoutGrid },
  { id: 'overview', title: '资源查询', short: '查询', icon: Search },
  { id: 'timeline', title: '时间轴', short: '时间轴', icon: Clock3 },
  { id: 'incidents', title: '异常日志', short: '异常', icon: ShieldCheck },
];
const extra = [
  { id: 'stats', title: '使用统计', short: '统计', icon: ChartNoAxesCombined },
  { id: 'settings', title: '节点管理', short: '管理', icon: Settings2 },
];
export function ShellNav({
  page,
  user,
  navigate,
  logout,
  nodeCount = 0,
  incidentCount = 0,
}: {
  page: string;
  user: User;
  navigate: (p: string) => void;
  logout: () => void;
  nodeCount?: number;
  incidentCount?: number;
}) {
  const [more, setMore] = useState(false);
  const secondary = extra.filter((item) => item.id !== 'settings' || user.role === 'admin');
  const badgeFor = (id: string) => {
    if (id === 'overview' && nodeCount > 0) return { text: String(nodeCount), tone: 'neutral' };
    if (id === 'incidents' && incidentCount > 0)
      return { text: String(incidentCount), tone: 'danger' };
    return null;
  };
  const item = (link: (typeof primary)[number], compact = false) => {
    const badge = badgeFor(link.id);
    return (
      <button
        key={link.id}
        aria-label={link.title}
        aria-current={page === link.id ? 'page' : undefined}
        className={page === link.id ? 'active' : ''}
        onClick={() => {
          setMore(false);
          navigate(link.id);
        }}
      >
        <span className="nav-icon-wrap">
          <link.icon size={18} />
          {compact && badge && badge.tone === 'danger' && (
            <i className="mobile-nav-badge" aria-label={`${badge.text} 项异常`}>
              {badge.text}
            </i>
          )}
        </span>
        <span>{compact ? link.short : link.title}</span>
        {!compact && badge && (
          <span className={`nav-count ${badge.tone}`}>{badge.text}</span>
        )}
      </button>
    );
  };
  return (
    <>
      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            navigate('dashboard');
          }}
        >
          <BrandMark />
          <span>
            CardScope<small>GPU RESOURCE MONITOR</small>
          </span>
        </a>
        <nav aria-label="桌面导航">{[...primary, ...secondary].map((link) => item(link))}</nav>
        <div className="sidebar-bottom">
          <div className="account">
            <span className="avatar">{user.role === 'admin' ? 'A' : 'V'}</span>
            <div>
              {user.role === 'admin' ? '管理员' : '团队访客'}
              <small>{user.username}</small>
            </div>
            <button aria-label="退出登录" onClick={logout}>
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>
      <nav className="mobile-nav" aria-label="手机导航">
        {primary.map((link) => item(link, true))}
        <button
          className={secondary.some((l) => l.id === page) ? 'active' : ''}
          aria-label="更多"
          onClick={() => setMore(true)}
        >
          <Ellipsis size={18} />
          <span>更多</span>
        </button>
      </nav>
      <Dialog open={more} onOpenChange={setMore}>
        <DialogContent>
          <DialogTitle>更多</DialogTitle>
          <DialogDescription>
            {user.username} · {user.role === 'admin' ? '管理员' : '团队访客'}
          </DialogDescription>
          <div className="mobile-more">
            {secondary.map((link) => item(link))}
            <button
              onClick={() => {
                setMore(false);
                logout();
              }}
            >
              <LogOut size={18} />
              退出登录
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
