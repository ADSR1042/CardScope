import { chromium, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { root, runtimePath } from './paths.mjs';

const assets = resolve(root, 'internal/webui/assets/dist');
mkdirSync(runtimePath(''), { recursive: true });
const server = createServer((req, res) => {
  try {
    let p = resolve(assets, '.' + new URL(req.url, 'http://local').pathname);
    if (!p.startsWith(assets)) throw Error();
    if (!extname(p)) p = resolve(assets, 'index.html');
    res.setHeader(
      'Content-Type',
      { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[extname(p)] ||
        'application/octet-stream',
    );
    res.end(readFileSync(p));
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const nodes = ['A6000', 'Pro6000'].map((name) => ({
  id: name,
  name,
  online: true,
  enrolled: true,
  tags: [],
  snapshot: {
    gpus: Array.from({ length: 8 }, (_, i) => ({
      uuid: `${name}-${i}`,
      index: i,
      name: name === 'A6000' ? 'NVIDIA RTX A6000' : 'NVIDIA RTX PRO 6000',
      status: 'ok',
      process_status: 'ok',
      processes: [],
      util: 0,
      memory_used: 0,
      memory_total: 48 * 1024 ** 3,
    })),
    system: {},
    hostname: name,
  },
  sample_at: Date.now(),
  received_at: Date.now(),
}));
let browser;
let fail = false;
let calls = [];
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1200 },
    timezoneId: 'Asia/Shanghai',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    let json = {};
    if (url.pathname.endsWith('/me')) json = { username: 'viewer', role: 'viewer', csrf: 'test' };
    else if (url.pathname.endsWith('/nodes')) json = nodes;
    else if (url.pathname.endsWith('/cluster/history')) json = { points: [] };
    else if (url.pathname.endsWith('/timeline')) {
      calls.push(url);
      if (fail) {
        await route.fulfill({ status: 500, json: { error: '资源趋势查询失败' } });
        return;
      }
      const from = Number(url.searchParams.get('from')),
        to = Number(url.searchParams.get('to')),
        step = (to - from) / 120;
      json = {
        from,
        to,
        resolution: 60000,
        gpus: nodes
          .filter(
            (n) =>
              !url.searchParams.getAll('node').length ||
              url.searchParams.getAll('node').includes(n.id),
          )
          .flatMap((n) =>
            n.snapshot.gpus.map((g, index) => {
              const points = Array.from({ length: 120 }, (_, i) => {
                const missing = i >= 20 && i < 25;
                const util =
                  index === 3 ? 0 : Math.max(0, Math.min(100, 55 + 25 * Math.sin(i / 7 + index)));
                const mem = index === 3 ? 0 : 65 + 15 * Math.sin(i / 20 + index);
                return {
                  at: from + i * step,
                  util: missing ? null : util,
                  memory: missing ? null : (48 * 1024 ** 3 * mem) / 100,
                  memory_percent: missing || index === 7 ? null : mem,
                  occupancy: missing ? null : 100,
                  util_coverage: missing ? 0 : 1,
                  memory_coverage: missing ? 0 : 1,
                  occupancy_coverage: missing ? 0 : 1,
                };
              });
              return {
                node: n.id,
                node_name: n.name,
                uuid: g.uuid,
                model: g.name,
                runs: [
                  {
                    user_id: '1',
                    user: 'wjl',
                    from,
                    to: from + (to - from) * 0.6,
                    seconds: (to - from) * 0.0006,
                  },
                  {
                    user_id: '2',
                    user: 'wsk',
                    from: from + (to - from) * 0.6,
                    to,
                    seconds: (to - from) * 0.0004,
                  },
                ],
                ...(url.searchParams.has('metrics')
                  ? {
                      resources: {
                        step,
                        memory_total: index === 7 ? null : 48 * 1024 ** 3,
                        points,
                        summary: points[0],
                      },
                    }
                  : {}),
              };
            }),
          ),
      };
    }
    await route.fulfill({ json });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('button', { name: '时间轴', exact: true }).click();
  await expect(page.locator('.resource-row')).toHaveCount(16);
  await expect(page.locator('.resource-hit')).toHaveCount(32);
  if (calls.at(-1).searchParams.get('metrics') !== '1') throw Error('metrics not requested');
  await page.getByRole('button', { name: 'A6000 GPU 2 资源趋势', exact: true }).click();
  await expect(page.locator('.resource-expanded')).toHaveCount(1);
  await expect(page.locator('.recharts-line-curve')).toHaveCount(2);
  const zero = page.getByRole('button', { name: /A6000 GPU 3 GPU 利用率，/ });
  await zero.focus();
  await expect(page.locator('.resource-floating-tip')).toContainText('0%');
  await page.keyboard.press('Escape');
  await expect(page.locator('.resource-floating-tip')).toHaveCount(0);
  const unknown = page.getByRole('button', { name: /A6000 GPU 7 显存使用率，/ });
  await unknown.focus();
  await expect(page.locator('.resource-floating-tip')).toContainText('容量未知');
  await expect(unknown.locator('rect')).toHaveCount(0);
  const hit = page.getByRole('button', { name: /A6000 GPU 2 GPU 利用率，/ });
  await hit.focus();
  for (let i = 0; i < 21; i++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('.resource-floating-tip')).toContainText('计算覆盖 0%');
  await expect(page.locator('.resource-floating-tip')).toContainText('显存使用率 —');
  await page.keyboard.press('Escape');
  await page.locator('h1').click();
  await page.screenshot({ path: runtimePath('resources-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: '用户占用', exact: true }).click();
  await expect(page.locator('.timeline-band').first()).toBeVisible();
  await expect(page.getByLabel('时间轴用户', { exact: true })).toBeVisible();
  await page.getByLabel('时间轴用户', { exact: true }).fill('nobody');
  await expect(page.getByText('此范围内未记录到所选用户占用。')).toBeVisible();
  await page.getByRole('button', { name: '资源使用', exact: true }).click();
  await expect(page.locator('.resource-row')).toHaveCount(0);
  const users = page.getByLabel('时间轴用户', { exact: true });
  await users.fill('1');
  await expect(page.locator('.resource-row')).toHaveCount(16);
  await page.getByLabel('选择时间轴机器', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'A6000', exact: true }).check();
  await page.getByLabel('选择时间轴机器', { exact: true }).click();
  await expect(page.locator('.resource-machine')).toHaveCount(1);
  await expect(users).toHaveValue('1');
  await expect(page.locator('.resource-row')).toHaveCount(8);
  await users.fill('absent');
  await expect(page.locator('.resource-row')).toHaveCount(0);
  await users.fill('');
  await page.getByLabel('时间轴范围', { exact: true }).click();
  await page.getByRole('option', { name: '最近 30 天', exact: true }).click();
  await expect
    .poll(
      () =>
        Number(calls.at(-1).searchParams.get('to')) - Number(calls.at(-1).searchParams.get('from')),
    )
    .toBe(30 * 86400000);
  await expect(page.locator('.resource-row')).toHaveCount(8);
  await page.getByRole('button', { name: 'A6000 GPU 2 资源趋势', exact: true }).click();
  await page.getByLabel('切换深色', { exact: true }).click();
  await page.screenshot({ path: runtimePath('resources-dark.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: runtimePath('resources-mobile.png'), fullPage: true });
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1))
    throw Error('mobile overflow');
  const mobileHit = page.getByRole('button', { name: /A6000 GPU 2 GPU 利用率，/ });
  await mobileHit.scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  await mobileHit.click();
  const box = await page.locator('.resource-floating-tip').boundingBox();
  if (!box || box.x < 0 || box.x + box.width > 390 || box.y < 0 || box.y + box.height > 844)
    throw Error('mobile tooltip overflow');
  await page.keyboard.press('Escape');
  fail = true;
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.locator('.resource-row')).toHaveCount(8);
  if (errors.length) throw Error(errors.join('\n'));
  console.log(
    'PASS: paired heatmaps, two curves, zero/missing/unknown capacity, keyboard, view and node filters, 30 days, retry, dark/mobile layout.',
  );
} finally {
  await browser?.close();
  await new Promise((r) => server.close(r));
}
