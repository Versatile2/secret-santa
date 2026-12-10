// Stockage partagé entre appareils : une ligne par « code de synchro ».
// Le navigateur n'envoie jamais le code, seulement son empreinte SHA-256 (X-Sync-Key).
// Requêtes SQL toujours paramétrées : les valeurs reçues ne sont jamais concaténées dans le SQL.
const { neon } = require('@neondatabase/serverless');

const MAX_BYTES = 200000;
let ready = null;

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const key = String(req.headers['x-sync-key'] || '');
  if (!/^[0-9a-f]{64}$/.test(key)) return res.status(400).json({ error: 'bad key' });

  try {
    const sql = neon(process.env.DATABASE_URL);
    ready = ready || sql`CREATE TABLE IF NOT EXISTS boxes (
      id text PRIMARY KEY,
      rev integer NOT NULL,
      data jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`;
    await ready;

    if (req.method === 'GET') {
      const rows = await sql`SELECT rev, data FROM boxes WHERE id = ${key}`;
      if (!rows.length) return res.status(404).json({ error: 'not found' });
      return res.status(200).json(rows[0]);
    }

    if (req.method === 'PUT') {
      let body;
      try { body = req.body; } catch (e) { return res.status(400).json({ error: 'bad json' }); }
      const base = body && Number.isInteger(body.base) && body.base >= 0 ? body.base : null;
      const data = body && body.data;
      if (base === null || !data || !Array.isArray(data.groups) || !data.groups.length || data.groups.length > 100) {
        return res.status(400).json({ error: 'bad body' });
      }
      const json = JSON.stringify({ groups: data.groups });
      if (Buffer.byteLength(json) > MAX_BYTES) return res.status(413).json({ error: 'too large' });
      if (json.includes('\\u0000')) return res.status(400).json({ error: 'bad body' });   // refusé par Postgres

      // N'écrit que si personne n'a écrit depuis la révision `base` connue du client.
      const rows = await sql`
        INSERT INTO boxes (id, rev, data) VALUES (${key}, 1, ${json}::jsonb)
        ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, rev = boxes.rev + 1, updated_at = now()
        WHERE boxes.rev = ${base}
        RETURNING rev`;
      if (rows.length) return res.status(200).json({ rev: rows[0].rev });
      const current = await sql`SELECT rev, data FROM boxes WHERE id = ${key}`;
      return res.status(409).json(current[0]);
    }

    res.setHeader('Allow', 'GET, PUT');
    return res.status(405).json({ error: 'method not allowed' });
  } catch (e) {
    ready = null;
    console.error(e);
    return res.status(500).json({ error: 'server error' });
  }
};
