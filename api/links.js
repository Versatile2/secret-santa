// Liens personnels d'un tirage : une page « qui je gâte » et des chats anonymes.
// Chaque lien est un jeton aléatoire ; aucun nom n'est stocké avec les chats.
//   PUT  /api/links            { owner, items: [{ r, s, t, text }] }  publie / remplace les liens d'un groupe
//   GET  /api/links?t=jeton    contenu du lien (texte du tirage, ou messages du chat)
//   POST /api/links?t=jeton    { body }  écrit un message (lien « Père Noël » uniquement)
const { neon } = require('@neondatabase/serverless');

const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_ITEMS = 200, MAX_TEXT = 4000, MAX_MESSAGE = 1000, MAX_ROOM_MESSAGES = 1000;
let ready = null;

function setup(sql) {
  return sql`CREATE TABLE IF NOT EXISTS links (
    token text PRIMARY KEY,
    owner text NOT NULL,
    kind text NOT NULL,
    room text,
    side text,
    body text
  )`.then(() => sql`CREATE INDEX IF NOT EXISTS links_owner ON links (owner)`)
    .then(() => sql`CREATE TABLE IF NOT EXISTS chat_messages (
    id bigserial PRIMARY KEY,
    room text NOT NULL,
    side text NOT NULL,
    body text NOT NULL,
    at timestamptz NOT NULL DEFAULT now()
  )`).then(() => sql`CREATE INDEX IF NOT EXISTS chat_messages_room ON chat_messages (room, id)`);
}

async function chatPayload(sql, link) {
  const rows = await sql`SELECT side, body, at FROM chat_messages WHERE room = ${link.room} ORDER BY id`;
  return {
    kind: 'chat',
    side: link.side,
    messages: rows.map((m) => ({ mine: m.side === link.side, body: m.body, at: m.at })),
  };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const sql = neon(process.env.DATABASE_URL);
    ready = ready || setup(sql);
    await ready;

    if (req.method === 'PUT') {
      const body = req.body || {};
      const items = body.items;
      if (!TOKEN.test(String(body.owner || '')) || !Array.isArray(items) || items.length > MAX_ITEMS) {
        return res.status(400).json({ error: 'bad body' });
      }
      const rows = [];
      for (const it of items) {
        if (!it || !TOKEN.test(it.r) || !TOKEN.test(it.s) || !TOKEN.test(it.t) || typeof it.text !== 'string') {
          return res.status(400).json({ error: 'bad item' });
        }
        rows.push({ token: it.r, kind: 'reveal', room: null, side: null, body: it.text.slice(0, MAX_TEXT) });
        rows.push({ token: it.s, kind: 'chat', room: it.s, side: 'santa', body: null });
        rows.push({ token: it.t, kind: 'chat', room: it.s, side: 'target', body: null });
      }
      const keep = JSON.stringify(rows.map((r) => r.token));
      // Les liens d'un ancien tirage (et leurs messages) disparaissent avec lui.
      await sql`DELETE FROM chat_messages WHERE room IN (
        SELECT room FROM links WHERE owner = ${body.owner} AND kind = 'chat'
          AND token NOT IN (SELECT jsonb_array_elements_text(${keep}::jsonb)))`;
      await sql`DELETE FROM links WHERE owner = ${body.owner}
        AND token NOT IN (SELECT jsonb_array_elements_text(${keep}::jsonb))`;
      if (rows.length) {
        await sql`INSERT INTO links (token, owner, kind, room, side, body)
          SELECT x.token, ${body.owner}, x.kind, x.room, x.side, x.body
          FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(token text, kind text, room text, side text, body text)
          ON CONFLICT (token) DO UPDATE SET body = EXCLUDED.body WHERE links.owner = EXCLUDED.owner`;
      }
      return res.status(200).json({ ok: true, links: rows.length });
    }

    const token = String((req.query && req.query.t) || '');
    if (!TOKEN.test(token)) return res.status(400).json({ error: 'bad token' });
    const found = await sql`SELECT kind, room, side, body FROM links WHERE token = ${token}`;
    if (!found.length) return res.status(404).json({ error: 'not found' });
    const link = found[0];

    if (req.method === 'GET') {
      if (link.kind === 'reveal') return res.status(200).json({ kind: 'reveal', text: link.body || '' });
      return res.status(200).json(await chatPayload(sql, link));
    }

    if (req.method === 'POST') {
      // Sens unique : seul le Père Noël écrit, la personne gâtée ne fait que lire.
      if (link.kind !== 'chat' || link.side !== 'santa') return res.status(403).json({ error: 'read only' });
      const text = typeof (req.body && req.body.body) === 'string' ? req.body.body.trim() : '';
      if (!text || text.length > MAX_MESSAGE) return res.status(400).json({ error: 'bad message' });
      const count = await sql`SELECT count(*)::int AS n FROM chat_messages WHERE room = ${link.room}`;
      if (count[0].n >= MAX_ROOM_MESSAGES) return res.status(429).json({ error: 'chat full' });
      await sql`INSERT INTO chat_messages (room, side, body) VALUES (${link.room}, ${link.side}, ${text})`;
      return res.status(200).json(await chatPayload(sql, link));
    }

    res.setHeader('Allow', 'GET, POST, PUT');
    return res.status(405).json({ error: 'method not allowed' });
  } catch (e) {
    ready = null;
    console.error(e);
    return res.status(500).json({ error: 'server error' });
  }
};
