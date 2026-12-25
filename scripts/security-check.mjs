import crypto from 'crypto';

const API = process.env.MIRRO_API_URL || 'http://localhost:4000';

function assert(cond, msg) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
}

async function main() {
  const apiFetch = (url, opts = {}) =>
    fetch(url, { ...opts, signal: AbortSignal.timeout(4000) });

  // 1. Unauthenticated access to protected user routes must return 401
  const wsUnauth = await apiFetch(`${API}/api/workspaces`);
  assert(wsUnauth.status === 401, `GET /api/workspaces without token expected 401, got ${wsUnauth.status}`);

  const notifUnauth = await apiFetch(`${API}/api/notifications`);
  assert(notifUnauth.status === 401, `GET /api/notifications without token expected 401, got ${notifUnauth.status}`);

  // 2. Register synthetic user and confirm sessionToken works
  const suffix = crypto.randomBytes(6).toString('hex');
  const regRes = await apiFetch(`${API}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: `qa-${suffix}@example.test`,
      username: `qa_${suffix}`,
      password: `test-${suffix}-pw`,
    }),
  });
  assert(regRes.status === 201, `POST /api/auth/register expected 201, got ${regRes.status}`);
  const regData = await regRes.json();
  assert(typeof regData.sessionToken === 'string' && regData.sessionToken.length > 0, 'register must return sessionToken');

  const wsAuth = await apiFetch(`${API}/api/workspaces`, {
    headers: { Authorization: `Bearer ${regData.sessionToken}` },
  });
  assert(wsAuth.status === 200, `GET /api/workspaces with sessionToken expected 200, got ${wsAuth.status}`);

  // 3. Create eval session and verify non-member cannot mint board token
  const evalRes = await apiFetch(`${API}/api/eval/session`, { method: 'POST' });
  assert(evalRes.status === 201, `POST /api/eval/session expected 201, got ${evalRes.status}`);
  const session = await evalRes.json();

  const nonMemberRes = await apiFetch(`${API}/api/boards/${session.board_id}/token`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${regData.sessionToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ role: 'owner' }),
  });
  assert(nonMemberRes.status === 403, `non-member POST /token expected 403, got ${nonMemberRes.status}`);

  // 4. Viewer and commenter must receive 403 on object writes
  for (const [label, token] of [
    ['viewer', session.viewer_token],
    ['commenter', session.commenter_token],
  ]) {
    const res = await apiFetch(`${API}/api/boards/${session.board_id}/objects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'sticky', x: 0, y: 0, w: 120, h: 100, text: 'blocked' }),
    });
    assert(res.status === 403, `${label} POST object expected 403, got ${res.status}`);
  }

  // 5. PATCH validation rejects invalid type and non-numeric coordinates with 400
  const createdRes = await apiFetch(`${API}/api/boards/${session.board_id}/objects`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${session.editor_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'rect', x: 10, y: 20, w: 150, h: 90, text: 'qa' }),
  });
  assert(createdRes.status === 201, `editor POST object expected 201, got ${createdRes.status}`);
  const { id } = await createdRes.json();

  const badType = await apiFetch(`${API}/api/boards/${session.board_id}/objects/${id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${session.editor_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'invalid-shape' }),
  });
  assert(badType.status === 400, `PATCH invalid type expected 400, got ${badType.status}`);

  const badNum = await apiFetch(`${API}/api/boards/${session.board_id}/objects/${id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${session.editor_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ x: 'not-a-number' }),
  });
  assert(badNum.status === 400, `PATCH non-numeric x expected 400, got ${badNum.status}`);

  // 6. Malformed UUID returns 400 (not hang)
  const badUuid = await apiFetch(`${API}/api/boards/not-a-uuid/token`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${regData.sessionToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert(badUuid.status === 400, `malformed UUID expected 400, got ${badUuid.status}`);

  console.log('PASS: 401 auth, sessionToken, 403 non-member/RBAC, 400 PATCH validation & malformed UUID');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
