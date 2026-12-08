// POST: save (or update) one study session; the app sends the whole record after every task.

import { saveSession } from '../lib/study.js';
import { body, defaultStore, fail, uploadAccess } from '../lib/http.js';

export function makeHandler(getStore = defaultStore) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ error: 'Use POST.' });
    }
    const access = uploadAccess(req, res);
    if (!access) return;
    try {
      // Without the key it can only be the public browser page, so it can't pose as the desktop app.
      const record = access === 'open' ? { ...body(req), client: 'web' } : body(req);
      const saved = await saveSession(await getStore(), record);
      return res.status(200).json({ ok: true, received: saved.received });
    } catch (e) {
      return fail(res, e);
    }
  };
}

export default makeHandler();
