// Page personnelle d'un participant, protégée par un code à 4 chiffres.
//
// Organisateur (authentifié par le jeton `owner` de son groupe) :
//   PUT  /api/page  { owner, items: [{ p, to, text }] }   publie / remplace les pages d'un tirage
//   POST /api/page  { action: 'reset', owner, t }          efface le code d'une page
// Participant (jeton `t` de sa page, jamais dans l'URL de la requête) :
//   POST /api/page  { action: 'state', t }                 -> { state: 'new' | 'locked' }  (aucun contenu)
//   POST /api/page  { action: 'setpin', t, pin }           première visite uniquement (pin = empreinte du code)
//   POST /api/page  { action: 'open', t, pin }             -> { session, content }
//   POST /api/page  { action: 'read', t, session }         -> { content }
//   POST /api/page  { action: 'send', t, session, to, body }   message dans une de ses 2 conversations
//                                                              (to: 'out' = personne tirée, 'in' = son Père Noël)
//
// Toutes les requêtes SQL sont paramétrées (gabarits étiquetés de @neondatabase/serverless) : aucune valeur
// reçue n'est jamais collée dans le texte d'une requête, et les identifiants sont validés par expression régulière.
//
// Rien n'est renvoyé sans le bon code. Le contenu ne contient ni jeton ni identifiant de salon :
// une page ne permet pas de remonter à celle du Père Noël.
const crypto = require('crypto');
const { neon } = require('@neondatabase/serverless');

const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
// Le navigateur n'envoie jamais le code lui-même, seulement son empreinte SHA-256 (liée au jeton de la page).
const PIN = /^[0-9a-f]{64}$/;
const MAX_ITEMS = 200, MAX_TEXT = 4000, MAX_MESSAGE = 1000, MAX_ROOM_MESSAGES = 1000;
const TRIES_PER_ROUND = 5, MAX_FAILS = 10, LOCK_MINUTES = 15;
let ready = null;

function setup(sql) {
  return sql`CREATE TABLE IF NOT EXISTS pages (
    token text PRIMARY KEY,
    owner text NOT NULL,
    body text NOT NULL,
    room_out text NOT NULL,
    room_in text NOT NULL,
    pin_hash text,
    pin_salt text,
    fails integer NOT NULL DEFAULT 0,
    locked_until timestamptz
  )`.then(() => sql`CREATE INDEX IF NOT EXISTS pages_owner ON pages (owner)`)
    .then(() => sql`CREATE TABLE IF NOT EXISTS chat_messages (
    id bigserial PRIMARY KEY,
    room text NOT NULL,
    side text NOT NULL,
    body text NOT NULL,
    at timestamptz NOT NULL DEFAULT now()
  )`).then(() => sql`CREATE INDEX IF NOT EXISTS chat_messages_room ON chat_messages (room, id)`);
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const roomOf = (token) => sha('room:' + token);
// Secret connu du serveur seul (PIN_PEPPER) : la base ne suffit pas à retrouver un code.
const pepper = () => process.env.PIN_PEPPER || sha('pepper:' + process.env.DATABASE_URL);
const hashPin = (salt, pin) => crypto.createHmac('sha256', pepper()).update(salt + ':' + pin).digest('hex');
const serverKey = () => sha('session-key:' + pepper());
// Jeton de session : dépend du code, donc invalidé dès que le code est réinitialisé.
const sessionOf = (row) => crypto.createHmac('sha256', serverKey()).update(row.token + ':' + row.pin_hash).digest('hex');

function same(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function content(sql, row) {
  // Deux conversations : `out` avec la personne tirée (je suis son Père Noël), `in` avec mon Père Noël.
  // On ne renvoie que le texte, l'heure et « c'est moi / c'est l'autre » : rien qui identifie l'autre.
  const [out, inn] = await Promise.all([
    sql`SELECT side, body, at FROM chat_messages WHERE room = ${row.room_out} ORDER BY id`,
    sql`SELECT side, body, at FROM chat_messages WHERE room = ${row.room_in} ORDER BY id`,
  ]);
  const view = (list, me) => list.map((m) => ({ mine: m.side === me, body: m.body, at: m.at }));
  return { text: row.body, out: view(out, 'santa'), in: view(inn, 'target') };
}

async function publish(sql, body, res) {
  const owner = body.owner, items = body.items;
  if (!TOKEN.test(String(owner || '')) || !Array.isArray(items) || items.length > MAX_ITEMS) {
    return res.status(400).json({ error: 'bad body' });
  }
  const tokens = new Set(), targets = new Set();
  for (const it of items) {
    if (!it || !TOKEN.test(it.p) || !TOKEN.test(it.to) || it.p === it.to || typeof it.text !== 'string') {
      return res.status(400).json({ error: 'bad item' });
    }
    tokens.add(it.p); targets.add(it.to);
  }
  // Chaque page tire exactement une autre page de la même liste.
  if (tokens.size !== items.length || targets.size !== items.length || [...targets].some((t) => !tokens.has(t))) {
    return res.status(400).json({ error: 'bad draw' });
  }
  const keep = JSON.stringify([...tokens]);
  // Impossible de publier un tirage qui référence la page de quelqu'un d'autre.
  const foreign = await sql`SELECT 1 FROM pages WHERE owner <> ${owner}
    AND token IN (SELECT jsonb_array_elements_text(${keep}::jsonb)) LIMIT 1`;
  if (foreign.length) return res.status(403).json({ error: 'forbidden' });

  const santaOf = {};
  for (const it of items) santaOf[it.to] = it.p;
  const rows = items.map((it) => ({
    token: it.p, body: it.text.replace(/\u0000/g, '').slice(0, MAX_TEXT), room_out: roomOf(it.p), room_in: roomOf(santaOf[it.p]),
  }));

  // Les pages d'un ancien tirage (et leurs messages) disparaissent avec lui.
  await sql`DELETE FROM chat_messages WHERE room IN (
    SELECT room_out FROM pages WHERE owner = ${owner}
      AND token NOT IN (SELECT jsonb_array_elements_text(${keep}::jsonb)))`;
  await sql`DELETE FROM pages WHERE owner = ${owner}
    AND token NOT IN (SELECT jsonb_array_elements_text(${keep}::jsonb))`;
  if (rows.length) {
    await sql`INSERT INTO pages (token, owner, body, room_out, room_in)
      SELECT x.token, ${owner}, x.body, x.room_out, x.room_in
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(token text, body text, room_out text, room_in text)
      ON CONFLICT (token) DO UPDATE SET body = EXCLUDED.body, room_in = EXCLUDED.room_in
      WHERE pages.owner = EXCLUDED.owner`;
  }
  // Nettoyage des liens de l'ancienne version (3 liens par personne), s'il en reste.
  try {
    await sql`DELETE FROM chat_messages WHERE room IN (SELECT room FROM links WHERE owner = ${owner})`;
    await sql`DELETE FROM links WHERE owner = ${owner}`;
  } catch (e) { /* table absente : rien à nettoyer */ }
  return res.status(200).json({ ok: true, pages: rows.length });
}

async function openWithPin(sql, token, pin, res) {
  // On « consomme » un essai avant de comparer : des requêtes simultanées ne donnent pas d'essais gratuits.
  const got = await sql`UPDATE pages SET fails = fails + 1
    WHERE token = ${token} AND pin_hash IS NOT NULL AND fails < ${MAX_FAILS}
      AND (locked_until IS NULL OR locked_until <= now())
    RETURNING *`;
  if (!got.length) {
    const cur = await sql`SELECT pin_hash, fails,
      GREATEST(0, CEIL(EXTRACT(EPOCH FROM (locked_until - now()))))::int AS wait FROM pages WHERE token = ${token}`;
    if (!cur.length) return res.status(404).json({ error: 'not found' });
    if (!cur[0].pin_hash) return res.status(409).json({ state: 'new' });
    if (cur[0].fails >= MAX_FAILS) return res.status(423).json({ state: 'blocked' });
    return res.status(429).json({ state: 'wait', wait: cur[0].wait || 60 });
  }
  const row = got[0];
  if (same(hashPin(row.pin_salt, pin), row.pin_hash)) {
    await sql`UPDATE pages SET fails = 0, locked_until = NULL WHERE token = ${token}`;
    return res.status(200).json({ session: sessionOf(row), content: await content(sql, row) });
  }
  if (row.fails >= MAX_FAILS) return res.status(423).json({ state: 'blocked' });
  if (row.fails % TRIES_PER_ROUND === 0) {
    await sql`UPDATE pages SET locked_until = now() + make_interval(mins => ${LOCK_MINUTES}) WHERE token = ${token}`;
    return res.status(429).json({ state: 'wait', wait: LOCK_MINUTES * 60 });
  }
  return res.status(401).json({ state: 'wrong', left: TRIES_PER_ROUND - (row.fails % TRIES_PER_ROUND) });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method !== 'PUT' && req.method !== 'POST') {
      res.setHeader('Allow', 'POST, PUT');
      return res.status(405).json({ error: 'method not allowed' });
    }
    let body;
    try { body = req.body; } catch (e) { return res.status(400).json({ error: 'bad json' }); }
    if (!body || typeof body !== 'object') body = {};
    const sql = neon(process.env.DATABASE_URL);
    ready = ready || setup(sql);
    await ready;

    if (req.method === 'PUT') return await publish(sql, body, res);

    const token = body.t, action = body.action;
    if (typeof token !== 'string' || !TOKEN.test(token)) return res.status(400).json({ error: 'bad token' });

    if (action === 'reset') {
      if (typeof body.owner !== 'string' || !TOKEN.test(body.owner)) return res.status(400).json({ error: 'bad owner' });
      const done = await sql`UPDATE pages SET pin_hash = NULL, pin_salt = NULL, fails = 0, locked_until = NULL
        WHERE token = ${token} AND owner = ${body.owner} RETURNING token`;
      return done.length ? res.status(200).json({ ok: true }) : res.status(404).json({ error: 'not found' });
    }

    if (action === 'state') {
      const rows = await sql`SELECT pin_hash IS NOT NULL AS has_pin FROM pages WHERE token = ${token}`;
      if (!rows.length) return res.status(404).json({ error: 'not found' });
      return res.status(200).json({ state: rows[0].has_pin ? 'locked' : 'new' });
    }

    if (action === 'setpin' || action === 'open') {
      if (typeof body.pin !== 'string' || !PIN.test(body.pin)) return res.status(400).json({ error: 'bad pin' });
      if (action === 'open') return await openWithPin(sql, token, body.pin, res);
      const salt = crypto.randomBytes(16).toString('hex');
      const set = await sql`UPDATE pages SET pin_hash = ${hashPin(salt, body.pin)}, pin_salt = ${salt}, fails = 0, locked_until = NULL
        WHERE token = ${token} AND pin_hash IS NULL RETURNING *`;
      if (!set.length) {
        const exists = await sql`SELECT 1 FROM pages WHERE token = ${token}`;
        return exists.length ? res.status(409).json({ state: 'locked' }) : res.status(404).json({ error: 'not found' });
      }
      return res.status(200).json({ session: sessionOf(set[0]), content: await content(sql, set[0]) });
    }

    if (action === 'read' || action === 'send') {
      const rows = await sql`SELECT * FROM pages WHERE token = ${token}`;
      if (!rows.length) return res.status(404).json({ error: 'not found' });
      const row = rows[0];
      if (!row.pin_hash || typeof body.session !== 'string' || !same(body.session, sessionOf(row))) {
        return res.status(401).json({ state: row.pin_hash ? 'locked' : 'new' });
      }
      if (action === 'send') {
        const text = typeof body.body === 'string' ? body.body.replace(/\u0000/g, '').trim() : '';
        if (!text || text.length > MAX_MESSAGE) return res.status(400).json({ error: 'bad message' });
        if (body.to !== 'out' && body.to !== 'in') return res.status(400).json({ error: 'bad conversation' });
        const room = body.to === 'out' ? row.room_out : row.room_in;
        const side = body.to === 'out' ? 'santa' : 'target';
        const count = await sql`SELECT count(*)::int AS n FROM chat_messages WHERE room = ${room}`;
        if (count[0].n >= MAX_ROOM_MESSAGES) return res.status(429).json({ error: 'full' });
        await sql`INSERT INTO chat_messages (room, side, body) VALUES (${room}, ${side}, ${text})`;
      }
      return res.status(200).json({ content: await content(sql, row) });
    }

    return res.status(400).json({ error: 'bad action' });
  } catch (e) {
    ready = null;
    console.error(e);
    return res.status(500).json({ error: 'server error' });
  }
};
