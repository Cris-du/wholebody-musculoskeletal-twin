// Vite's loopback development server serves these two local resources on demand.
// Production builds never copy local_data into public or dist.
import { readFile } from 'node:fs';
import { join } from 'node:path';

const ROUTES = new Map([
  ['/data/twin_data.json', 'twin_data.json'],
  ['/data/exercises_data.json', 'exercises_data.json'],
]);

export function localDataMiddleware(localDir) {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const path = req.url?.split('?', 1)[0];
    const name = ROUTES.get(path);
    if (!name) return next();
    readFile(join(localDir, name), (error, data) => {
      if (error) {
        if (error.code === 'ENOENT') return next();
        res.statusCode = 500;
        return res.end('Local model data unavailable.');
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', data.length);
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  };
}
