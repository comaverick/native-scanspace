// `npm run dev` without Supabase settings: answers the POS from the shop database on this computer (.local-db).
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { callFunction, DEMO_STAFF, bringUpToDate, openShopDb, signIn, signUp } from './db.mjs';

// LOCAL_SHOP=test keeps a second shop beside it, in .local-db-test, for trying things out.
const dataDir = fileURLToPath(new URL(`../.local-db${process.env.LOCAL_SHOP ? `-${process.env.LOCAL_SHOP}` : ''}`, import.meta.url));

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
      if (globalThis.localShopDb) globalThis.localShopDb = globalThis.localShopDb.then(bringUpToDate);
      server.httpServer?.once('listening', () => {
        openDb().catch(error => server.config.logger.error(`Local shop database: ${error.stack}`));
      });
      const sessions = new Map();
      // The customer app's calls, at the address Supabase would use. No sign-in, so only the functions made for it.
      server.middlewares.use('/rest/v1/rpc', async (req, res, next) => {
        if (req.method !== 'POST') return next();
        const name = req.url.slice(1);
        let status = 200;
        let body;
        try {
          if (!/^shop_[a-z_]+$/.test(name)) throw new Error('Not allowed.');
          body = await callFunction(await openDb(), null, name, await readJson(req));
        } catch (error) {
          status = 400;
          body = { message: error.message };
        }
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
      });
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
          if (req.url === '/sign-up') {
            await signUp(db, body.email, body.password);
            return send(200, {});
          }
          const userId = sessions.get(req.headers.authorization?.replace('Bearer ', ''));
          if (!userId) return send(401, { message: 'Please sign in again.' });
          if (req.url === '/sign-out') {
            sessions.delete(req.headers.authorization.replace('Bearer ', ''));
            return send(200, {});
          }
          if (req.url === '/rpc') return send(200, { result: await callFunction(db, userId, body.name, body.args, req.headers['x-branch']) });
          return send(404, { message: 'Not found.' });
        } catch (error) {
          return send(400, { message: error.message });
        }
      });
    }
  };
}
