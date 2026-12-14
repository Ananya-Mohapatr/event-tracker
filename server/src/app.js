import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { blankToNull } from './util.js';
import { errorHandler } from './core.js';
import authRoutes, { authenticate } from './routes/auth.js';
import eventRoutes from './routes/events.js';
import activityRoutes from './routes/activities.js';
import expenseRoutes from './routes/expenses.js';
import taskRoutes from './routes/tasks.js';
import vendorRoutes from './routes/vendors.js';
import teamRoutes from './routes/team.js';
import docRoutes from './routes/docs.js';
import reportRoutes from './routes/reports.js';
import miscRoutes, { driveCallback } from './routes/misc.js';
import { runScheduler } from './scheduler.js';
import { ctxEvent, requireAdmin } from './core.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'], connectSrc: ["'self'"], frameSrc: ["'self'", 'blob:'], objectSrc: ["'self'", 'blob:'],
        workerSrc: ["'self'"], formAction: ["'self'"], frameAncestors: ["'self'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  }));
  app.use(cookieParser());
  app.use(express.json({ limit: '25mb' }));
  app.use((req, _res, next) => { if (req.body && typeof req.body === 'object') req.body = blankToNull(req.body); next(); });

  app.get('/api/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
  app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: config.authRateLimitMax, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again later.' } }), authRoutes);
  app.get('/api/drive/callback', driveCallback);
  app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: config.rateLimitMax, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests' } }));
  app.use('/api', (req, res, next) => (req.method === 'GET' && /^\/invites\/[^/]+$/.test(req.path) ? next() : authenticate(req, res, next)));

  // Manual trigger for the notification scanner (admin only, per event).
  app.post('/api/events/:eventId/scan', (req, res, next) => {
    try { const c = ctxEvent(req, req.params.eventId); requireAdmin(c); runScheduler(); res.json({ ok: true }); } catch (e) { next(e); }
  });

  for (const rt of [eventRoutes]) app.use('/api/events', rt);
  for (const rt of [activityRoutes, expenseRoutes, taskRoutes, vendorRoutes, teamRoutes, docRoutes, reportRoutes, miscRoutes]) app.use('/api', rt);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  if (fs.existsSync(path.join(config.clientDist, 'index.html'))) {
    app.use(express.static(config.clientDist, { index: false, maxAge: '1h', setHeaders: (res, p) => { if (p.endsWith('sw.js') || p.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache'); } }));
    app.get('*', (_req, res) => res.sendFile(path.join(config.clientDist, 'index.html')));
  } else {
    app.get('/', (_req, res) => res.type('text/plain').send('API running. Build the client with "npm run build" (or run "npm run dev:client").'));
  }
  app.use(errorHandler);
  return app;
}
