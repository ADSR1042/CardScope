import { formatDateTime } from './time';
export const fmt = (v: number | null | undefined, d = 0) =>
  v == null ? '—' : v.toLocaleString('zh-CN', { maximumFractionDigits: d });
export const bytes = (v: number | null | undefined) => {
  if (v == null) return '—';
  if (v === 0) return '0 B';
  const i = Math.min(4, Math.max(0, Math.floor(Math.log(v) / Math.log(1024))));
  return `${fmt(v / 1024 ** i, i > 0 ? 1 : 0)} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]}`;
};
export const when = (v: number) => (v ? formatDateTime(v) : '尚未上报');
export function durationLabel(ms: number) {
  if (!Number.isFinite(ms) || ms < 60000) return '< 1 分钟';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins ? `${hours} 小时 ${remMins} 分钟` : `${hours} 小时`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours ? `${days} 天 ${remHours} 小时` : `${days} 天`;
}
