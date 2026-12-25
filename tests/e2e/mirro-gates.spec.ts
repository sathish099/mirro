import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

const API_URL = process.env.MIRRO_API_URL || 'http://localhost:4000';
const WEB_URL = process.env.MIRRO_WEB_URL || 'http://localhost:3000';

interface EvalSession {
  board_id: string;
  owner_token: string;
  editor_token: string;
  commenter_token: string;
  viewer_token: string;
}

async function createEvalSession(request: any): Promise<EvalSession> {
  const res = await request.post(`${API_URL}/api/eval/session`);
  expect(res.ok(), `Expected 201 from /api/eval/session, got ${res.status()}`).toBeTruthy();
  return (await res.json()) as EvalSession;
}

function boardUrl(boardId: string, token: string, name: string, role: string): string {
  const params = new URLSearchParams({ token, name, role });
  return `${WEB_URL}/boards/${encodeURIComponent(boardId)}?${params.toString()}`;
}

async function openPeerPage(
  browser: Browser,
  boardId: string,
  peer: { name: string; role: string; token: string }
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();

  page.on('pageerror', (err) => console.error(`[${peer.name}] pageerror:`, err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(`[${peer.name}] console.error:`, msg.text());
  });
  page.on('websocket', (ws) => {
    ws.on('close', () => console.warn(`[${peer.name}] ws closed: ${ws.url()}`));
  });
  page.on('requestfailed', (req) => {
    console.warn(`[${peer.name}] requestfailed: ${req.url()} (${req.failure()?.errorText || 'unknown'})`);
  });

  await page.goto(boardUrl(boardId, peer.token, peer.name, peer.role), {
    waitUntil: 'domcontentloaded',
  });
  await expect(
    page.getByText('connected', { exact: true }),
    `${peer.name} (${peer.role}) should connect`
  ).toBeVisible({ timeout: 25000 });

  return { context, page };
}

test.describe('Mirro E2E Gates', () => {
  test('6 concurrent browsers sync objects, cursors, and enforce viewer RBAC', async ({ browser, request }) => {
    const session = await createEvalSession(request);

    const peers = [
      { name: 'Owner-1', role: 'owner', token: session.owner_token },
      { name: 'Editor-2', role: 'editor', token: session.editor_token },
      { name: 'Editor-3', role: 'editor', token: session.editor_token },
      { name: 'Editor-4', role: 'editor', token: session.editor_token },
      { name: 'Commenter-5', role: 'commenter', token: session.commenter_token },
      { name: 'Viewer-6', role: 'viewer', token: session.viewer_token },
    ];

    const sessions: Array<{ context: BrowserContext; page: Page }> = [];

    try {
      for (const peer of peers) {
        sessions.push(await openPeerPage(browser, session.board_id, peer));
        await sessions[sessions.length - 1].page.waitForTimeout(150);
      }
      const pages = sessions.map((s) => s.page);

      for (let i = 0; i < 4; i++) {
        await pages[i].mouse.move(260 + i * 90, 240 + i * 45);
      }

      for (let i = 0; i < 4; i++) {
        const token = i === 0 ? session.owner_token : session.editor_token;
        const res = await request.post(`${API_URL}/api/boards/${session.board_id}/objects`, {
          headers: { Authorization: `Bearer ${token}` },
          data: {
            type: 'sticky',
            x: 120 + i * 180,
            y: 140,
            w: 160,
            h: 110,
            text: `Concurrent-${i + 1}`,
          },
        });
        expect(res.status()).toBe(201);
      }

      for (const page of pages) {
        await expect
          .poll(async () => page.locator('aside textarea, [role="complementary"] textarea').count().then(async (asideCount) => (await page.locator('textarea').count()) - asideCount), { timeout: 15000 })
          .toBe(4);
      }

      const forbidden = await request.post(`${API_URL}/api/boards/${session.board_id}/objects`, {
        headers: { Authorization: `Bearer ${session.viewer_token}` },
        data: { type: 'rect', x: 10, y: 10, w: 100, h: 80, text: 'blocked' },
      });
      expect(forbidden.status()).toBe(403);

      await expect(pages[5].getByText('Owner-1').first()).toBeVisible({ timeout: 10000 });
    } finally {
      await Promise.all(sessions.map((s) => s.context.close().catch(() => {})));
    }
  });

  test('2,000 objects hydrate and render in under 2s', async ({ page, request }) => {
    const session = await createEvalSession(request);
    const headers = { Authorization: `Bearer ${session.owner_token}` };

    const total = 2000;
    const batchSize = 50;
    for (let start = 0; start < total; start += batchSize) {
      const batch = Array.from({ length: batchSize }, (_, offset) => {
        const idx = start + offset;
        const col = idx % 50;
        const row = Math.floor(idx / 50);
        return request.post(`${API_URL}/api/boards/${session.board_id}/objects`, {
          headers,
          data: {
            type: idx % 6 === 0 ? 'frame' : 'sticky',
            x: col * 210,
            y: row * 170,
            w: 180,
            h: 130,
            text: `Node-${idx}`,
          },
        });
      });
      const results = await Promise.all(batch);
      for (const r of results) {
        expect(r.status()).toBe(201);
      }
    }

    const startedAt = Date.now();
    await page.goto(boardUrl(session.board_id, session.owner_token, 'Perf-Owner', 'owner'), {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.getByText('connected', { exact: true })).toBeVisible({ timeout: 10000 });
    await expect.poll(async () => page.locator('aside textarea, [role="complementary"] textarea').count().then(async (asideCount) => (await page.locator('textarea').count()) - asideCount), { timeout: 5000 }).toBeGreaterThan(0);

    const elapsedMs = Date.now() - startedAt;
    console.log(`2,000-object board initial connect + render: ${elapsedMs}ms`);
    expect(elapsedMs).toBeLessThan(2000);
  });
});