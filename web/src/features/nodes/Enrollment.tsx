import { useEffect, useState } from 'react';
import { Check, Clock3, Copy } from 'lucide-react';
import { Button } from '../../components/ui/button';

export function Enrollment({ code }: { code: string }) {
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [failed, setFailed] = useState(false);
  const [remaining, setRemaining] = useState(900);
  const command = `./gpu-agent setup --server ${location.origin}`;
  useEffect(() => {
    setRemaining(900);
    const timer = window.setInterval(() => {
      setRemaining((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [code]);
  const copyText = async (text: string, which: 'code' | 'cmd') => {
    try {
      await navigator.clipboard.writeText(text);
      setFailed(false);
      if (which === 'code') {
        setCopiedCode(true);
        setTimeout(() => setCopiedCode(false), 2000);
      } else {
        setCopiedCmd(true);
        setTimeout(() => setCopiedCmd(false), 2000);
      }
    } catch {
      setFailed(true);
    }
  };
  const mins = String(Math.floor(remaining / 60)).padStart(2, '0');
  const secs = String(remaining % 60).padStart(2, '0');
  return (
    <div className="enrollment">
      <div className="enrollment-timer muted tiny">
        <Clock3 size={13} />
        {remaining > 0 ? `剩余有效时间约 ${mins}:${secs}` : '接入码可能已过期，请重新签发'}
      </div>
      <label>一次性接入码</label>
      <code>{code}</code>
      <Button variant="outline" onClick={() => copyText(code, 'code')}>
        {copiedCode ? <Check size={15} /> : <Copy size={15} />}
        {copiedCode ? '已复制接入码' : '复制接入码'}
      </Button>
      {failed && <p role="status" className="error-text">复制未成功，请手动选中内容复制。</p>}
      <ol>
        <li>
          将 <b>gpu-agent</b> 放到服务器用户目录。
        </li>
        <li>运行以下命令，交互输入接入码。</li>
        <li>
          运行 <b>./gpu-agent start</b> 开始上报。
        </li>
      </ol>
      <div className="enrollment-cmd-wrap">
        <pre>{command}</pre>
        <Button variant="outline" size="sm" onClick={() => copyText(command, 'cmd')}>
          {copiedCmd ? <Check size={14} /> : <Copy size={14} />}
          {copiedCmd ? '已复制' : '复制命令'}
        </Button>
      </div>
      <p className="muted tiny">
        从远端接入时，请使用服务器可达的中心 IP；不要使用 localhost。接入码不放进启动参数。
      </p>
    </div>
  );
}
