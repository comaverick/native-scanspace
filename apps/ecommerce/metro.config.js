// Expo's own Metro setup, plus (only when SCAN_WEB_ROOMS is set, only in `expo start`) the laptop's scanned rooms for
// the app's web build: SCAN_WEB_ROOMS="latest:Latest room=<folder>;other:Other room=<folder>" (folders under the repo's .scan-debug,
// as made for the laptop viewer) serves /laptop-rooms/index.json and each room's files at /laptop-rooms/<key>/...
// The app opens them at /scanspace/laptop-rooms. Nothing of this goes into a phone build.
const fs = require('fs');
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

const ROOT = path.resolve(__dirname, '../../.scan-debug');
const TYPES = {
  '.json': 'application/json',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.bin': 'application/octet-stream',
  '.glb': 'model/gltf-binary'
};
const rooms = (process.env.SCAN_WEB_ROOMS || '').split(';').filter(Boolean).map(entry => {
  const [label, dir] = entry.split('=');
  const [key, name] = label.includes(':') ? label.split(':') : [label.toLowerCase().replace(/\W+/g, '-'), label];
  return { key, name, dir: path.resolve(ROOT, dir) };
}).filter(r => r.dir.startsWith(ROOT + path.sep) && fs.existsSync(r.dir));

if (rooms.length) {
  const before = config.server.enhanceMiddleware;
  config.server.enhanceMiddleware = (middleware, server) => {
    const next = before ? before(middleware, server) : middleware;
    return (req, res, pass) => {
      const url = decodeURIComponent((req.url || '').split('?')[0]);
      if (!url.startsWith('/laptop-rooms/')) return next(req, res, pass);
      const rel = url.slice('/laptop-rooms/'.length);
      if (rel === 'index.json') {
        res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(rooms.map(({ key, name }) => ({ key, name }))));
        return undefined;
      }
      const room = rooms.find(r => rel.startsWith(r.key + '/'));
      const file = room && path.resolve(room.dir, rel.slice(room.key.length + 1));
      if (!file || !file.startsWith(room.dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404);
        res.end('Not found');
        return undefined;
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      fs.createReadStream(file).pipe(res);
      return undefined;
    };
  };
}

module.exports = config;
