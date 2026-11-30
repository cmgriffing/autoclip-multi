import {createServer} from 'node:http';
import {resolve} from 'node:path';
import express, {type RequestHandler} from 'express';
import {api, errorResponse} from './api';
import {dataDir} from './store';

const host = '127.0.0.1';
const port = Number(process.env.AUTOCLIP_PORT || 4319);
const app = express();
const server = createServer(app);
const origin = () => {
  const listening = server.address();
  return 'http://' + host + ':' + (typeof listening === 'object' && listening ? listening.port : port);
};
app.disable('x-powered-by');
app.use((req, res, next) => {
  const expectedHost = new URL(origin()).host;
  if (req.get('host') !== expectedHost || req.get('sec-fetch-site') === 'cross-site') {
    res.sendStatus(403);
    return;
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
const localApi: RequestHandler = (req, res, next) => {
  const readOnly = req.method === 'GET' || req.method === 'HEAD';
  const requestOrigin = req.get('origin');
  if (!readOnly && (req.get('x-autoclip') !== '1' || (requestOrigin && requestOrigin !== origin()))) {
    res.status(403).json({error: {message: 'Use the local Autoclip editor to make changes.'}});
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  next();
};
app.use('/api', localApi, express.json({limit: '3mb'}), api(origin), errorResponse);
if (process.env.NODE_ENV === 'production') {
  app.use(express.static(resolve('dist'), {index: 'index.html'}));
} else {
  const {createServer: createVite} = await import('vite');
  const vite = await createVite({server: {middlewareMode: true, hmr: {server},
    fs: {deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.venv/**', dataDir + '/**']}},
    appType: 'spa'});
  app.use(vite.middlewares);
}
if (process.send) process.once('disconnect', () => process.exit());
server.listen(port, host, () => {
  console.log('Autoclip editor · ' + origin());
  process.send?.({origin: origin()});
});
