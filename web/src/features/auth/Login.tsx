import { BrandMark } from '../../components/BrandMark';
import type { LoginCopy } from '../../types';
import { useEffect, useState } from 'react';
import { ArrowUpRight, Eye, EyeOff, Moon, Sun } from 'lucide-react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/button';
import type { User } from '../../types';

export function Login({
  onLogin,
  dark = false,
  onToggleDark,
}: {
  onLogin: (u: User) => void;
  dark?: boolean;
  onToggleDark?: () => void;
}) {
  const [copy, setCopy] = useState<LoginCopy | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  useEffect(() => {
    api<LoginCopy>('/login-copy')
      .then(setCopy)
      .catch(() => {});
  }, []);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  return (
    <div className="login-shell">
      <div className="login-art">
        <div className="login-brand">
          <BrandMark />
          <div className="eyebrow">{copy?.eyebrow || 'CardScope'}</div>
        </div>
        <div className="login-message">
          <h1>{copy?.title || 'GPU 集群实时监控'}</h1>
          {copy?.description?.trim() && <p>{copy.description}</p>}
        </div>
        {copy?.caption?.trim() && <span className="login-caption">{copy.caption}</span>}
      </div>
      <div className="login-panel">
        {onToggleDark && (
          <button
            type="button"
            className="icon-button login-theme-toggle"
            onClick={onToggleDark}
            aria-label={dark ? '切换浅色主题' : '切换深色主题'}
          >
            {dark ? <Sun size={18} /> : <Moon size={18} />}
          </button>
        )}
        <div className="login-form">
          <h2>账号登录</h2>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError('');
              const d = new FormData(e.currentTarget);
              try {
                onLogin(
                  await api<User>('/login', 'POST', {
                    username: d.get('username'),
                    password: d.get('password'),
                  }),
                );
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="form-field">
              账号
              <input
                name="username"
                placeholder="viewer / admin"
                autoComplete="username"
                required
              />
            </label>
            <label className="form-field">
              密码
              <div className="password-input-wrap">
                <input
                  id="login-password" name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                />
                <button
                  type="button"
                  className="password-eye"
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
            {error && (
              <p className="error-text" role="alert" aria-live="assertive">
                {error}
              </p>
            )}
            <Button className="full" disabled={busy}>
              {busy ? '正在登录…' : '进入面板'}
              <ArrowUpRight size={16} />
            </Button>
          </form>

        </div>
      </div>
    </div>
  );
}
