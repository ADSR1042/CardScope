import { useMemo, useState } from 'react';
import { Select } from '../../components/ui/select';
import { Search, ShieldCheck } from 'lucide-react';
import { api } from '../../api/client';
import { Badge } from '../../components/Badge';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog';
import { detectedGPUs } from '../gpu/status';
import { NodeSettings } from '../nodes/NodeSettings';
import { LoginCopySettings } from './LoginCopySettings';
import { Button } from '../../components/ui/button';
import type { Node } from '../../types';

export function Settings({
  nodes,
  pending,
  perform,
  onCode,
}: {
  nodes: Node[];
  pending: boolean;
  perform: (
    fn: () => Promise<unknown>,
    refreshAfter?: boolean,
    onError?: (message: string) => void,
  ) => Promise<void>;
  onCode: (code: string) => void;
}) {
  const [section, setSection] = useState('nodes');
  const [query, setQuery] = useState('');
  const [account, setAccount] = useState('viewer');
  const [password, setPassword] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwSaved, setPwSaved] = useState('');
  const [confirmAdmin, setConfirmAdmin] = useState(false);
  const byteLen = useMemo(() => new TextEncoder().encode(password).length, [password]);
  const filteredNodes = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return nodes;
    return nodes.filter((n) =>
      `${n.name} ${n.snapshot.hostname} ${(n.tags || []).join(' ')}`.toLowerCase().includes(q),
    );
  }, [nodes, query]);
  const submitPassword = () => {
    setPwError('');
    setPwSaved('');
    perform(
      async () => {
        await api('/accounts/password', 'POST', { username: account, password });
        setPassword('');
        setConfirmAdmin(false);
        setPwSaved(`已更新 ${account} 密码`);
      },
      false,
      setPwError,
    );
  };
  return (
    <>
      <div className="settings-tabs" role="group" aria-label="管理分区">
        {[
          ['nodes', `节点配置 (${nodes.length})`],
          ['copy', '登录页文案'],
          ['account', '账号与安全'],
        ].map(([id, title]) => (
          <button key={id} aria-pressed={section === id} onClick={() => setSection(id)}>
            {title}
          </button>
        ))}
      </div>
      {section === 'nodes' && (
        <>
          <div className="notice">
            <ShieldCheck size={17} />
            <span>节点凭据仅允许上报自身数据。撤销或重新签发会使旧凭据立即失效。</span>
          </div>
          {nodes.length > 3 && (
            <div className="filters">
              <label className="search">
                <Search size={15} />
                <input
                  aria-label="搜索管理节点"
                  placeholder="按节点名、主机名或标签快速定位…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
            </div>
          )}
          <div className="settings-list">
            {filteredNodes.map((n) => (
              <details key={n.id} open={filteredNodes.length === 1}>
                <summary className="settings-node-summary">
                  <strong>{n.name}</strong>
                  <Badge tone={n.online ? 'green' : 'neutral'}>
                    {n.online ? '在线' : '离线'}
                  </Badge>
                  <Badge tone={n.enrolled ? 'green' : 'amber'}>
                    {n.enrolled ? '凭据有效' : '待接入/已撤销'}
                  </Badge>
                  <span className="muted tiny">
                    检测 {detectedGPUs(n).length} / 预期 {n.expected} 张
                  </span>
                  {!!n.tags?.length && (
                    <span className="muted tiny">{n.tags.join(' · ')}</span>
                  )}
                </summary>
                <NodeSettings node={n} pending={pending} perform={perform} onCode={onCode} />
              </details>
            ))}
            {!filteredNodes.length && (
              <div className="empty">
                {nodes.length ? '没有匹配的节点' : '还没有节点，点击右上角添加。'}
              </div>
            )}
          </div>
        </>
      )}
      {section === 'copy' && <LoginCopySettings />}
      {section === 'account' && (
        <section className="settings-panel">
          <h3>账号密码</h3>
          <p className="muted">
            修改后对应账号的所有现有会话将立即失效。密码长度按 UTF-8 字节数校验（10～72 字节）。
          </p>
          <form
            className="password-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (byteLen < 10 || byteLen > 72) {
                setPwError(`当前密码为 ${byteLen} 字节，需在 10～72 字节之间`);
                return;
              }
              if (account === 'admin') {
                setConfirmAdmin(true);
                return;
              }
              submitPassword();
            }}
          >
            <Select
              name="username"
              aria-label="修改密码的账号"
              value={account}
              onChange={(e) => {
                setAccount(e.target.value);
                setPwError('');
                setPwSaved('');
              }}
            >
              <option value="viewer">viewer · 团队只读</option>
              <option value="admin">admin · 管理员</option>
            </Select>
            <input
              name="password"
              type="password"
              autoComplete="new-password"
              placeholder="新密码，10～72 字节"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setPwError('');
                setPwSaved('');
              }}
              required
            />
            <Button disabled={pending} variant="outline">
              更新密码
            </Button>
          </form>
          <p className="muted tiny" style={{ marginTop: 8 }}>
            当前字节长度：<strong className={byteLen > 72 ? 'error-text' : undefined}>{byteLen}</strong> / 72 字节
          </p>
          {pwError && (
            <p role="alert" className="error-text">
              {pwError}
            </p>
          )}
          {pwSaved && (
            <p role="status" className="save-ok">
              {pwSaved}
            </p>
          )}
          <Dialog open={confirmAdmin} onOpenChange={setConfirmAdmin}>
            <DialogContent>
              <DialogTitle className="dialog-title">确认修改管理员密码？</DialogTitle>
              <DialogDescription className="muted">
                修改 admin 密码会使所有管理员会话（包含当前窗口）立即失效，随后需要用新密码重新登录。
              </DialogDescription>
              <div className="dialog-actions">
                <Button variant="outline" onClick={() => setConfirmAdmin(false)}>
                  取消
                </Button>
                <Button variant="destructive" disabled={pending} onClick={submitPassword}>
                  确认修改
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </section>
      )}
    </>
  );
}
