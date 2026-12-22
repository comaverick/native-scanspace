// `npm run dev` without Supabase settings: answers the POS from the shop database on this computer (.local-db).
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { callFunction, DEMO_STAFF, openShopDb, signIn } from './db.mjs';

const dataDir = fileURLToPath(new URL('../.local-db', import.meta.url));

async function readJson(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 1e6) throw new Error('Request too large.');
  }
  return JSON.parse(text || '{}');
}

export function localShop() {
  return {
    name: 'local-shop',
    apply: 'serve',
    configureServer(server) {
      // Opened once the port is ours, and kept when Vite restarts itself: two copies on one folder would damage it.
      const openDb = () => (globalThis.localShopDb ??= openShopDb(dataDir));
      server.httpServer?.once('listening', () => {
        openDb().catch(error => server.config.logger.error(`Local shop database: ${error.stack}`));
      });
      const sessions = new Map();
      server.middlewares.use('/local', async (req, res) => {
        const send = (status, body) => {
          res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(body));
        };
        try {
          // Only this page can send JSON here: another site's request would need a permission this server never gives.
          if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) {
            return send(405, { message: 'Not allowed.' });
          }
          const db = await openDb();
          const body = await readJson(req);
          if (req.url === '/sign-in') {
            const demo = DEMO_STAFF.find(s => s.role === body.demo);
            const userId = demo ? await signIn(db, demo.email, demo.password) : await signIn(db, body.email, body.password);
            if (!userId) return send(400, { message: 'Wrong email or password.' });
            const token = randomUUID();
            sessions.set(token, userId);
            return send(200, { token });
          }
          const userId = sessions.get(req.headers.authorization?.replace('Bearer ', ''));
          if (!userId) return send(401, { message: 'Please sign in again.' });
          if (req.url === '/sign-out') {
            sessions.delete(req.headers.authorization.replace('Bearer ', ''));
            return send(200, {});
          }
          if (req.url === '/rpc') return send(200, { result: await callFunction(db, userId, body.name, body.args) });
          return send(404, { message: 'Not found.' });
        } catch (error) {
          return send(400, { message: error.message });
        }
      });
    }
  };
}
