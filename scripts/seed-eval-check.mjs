const API = process.env.MIRRO_API_URL || 'http://localhost:4000';

async function main() {
  const sessionRes = await fetch(`${API}/api/eval/session`, { method: 'POST' });
  if (sessionRes.status !== 201) throw new Error(`eval/session failed: ${sessionRes.status}`);
  const session = await sessionRes.json();

  for (const key of ['board_id', 'owner_token', 'editor_token', 'commenter_token', 'viewer_token']) {
    if (!session[key]) throw new Error(`Missing ${key} in eval session`);
  }

  // Viewer must be rejected on POST
  const denied = await fetch(`${API}/api/boards/${session.board_id}/objects`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.viewer_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ type: 'sticky', x: 0, y: 0, w: 120, h: 120, text: 'nope' }),
  });
  if (denied.status !== 403) throw new Error(`Expected 403 for viewer, got ${denied.status}`);

  // Editor creates & patches via live CRDT
  const createdRes = await fetch(`${API}/api/boards/${session.board_id}/objects`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.editor_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ type: 'rect', x: 10, y: 20, w: 200, h: 100, text: 'API' }),
  });
  if (createdRes.status !== 201) throw new Error(`POST object failed: ${createdRes.status}`);
  const { id } = await createdRes.json();

  const patchRes = await fetch(`${API}/api/boards/${session.board_id}/objects/${id}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${session.editor_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: 'API v2' }),
  });
  if (!patchRes.ok) throw new Error(`PATCH object failed: ${patchRes.status}`);

  const listRes = await fetch(`${API}/api/boards/${session.board_id}/objects`, {
    headers: { Authorization: `Bearer ${session.owner_token}` },
  });
  const list = await listRes.json();
  const found = (list.objects || []).find((o) => o.id === id);
  if (!found || found.text !== 'API v2') throw new Error('CRDT readback mismatch');

  console.log('PASS: eval session, RBAC 403, POST, PATCH, GET CRDT round-trip');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
