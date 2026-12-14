import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { all, get, run, insert } from '../db.js';
import { config } from '../config.js';
import { h, bad, forbidden, notFound, paginate } from '../util.js';
import { ctxEvent, ctxActivity, activityAccess, showFinancials, audit } from '../core.js';

const r = Router();
const ALLOWED = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };

const upload = multer({
  storage: multer.diskStorage({
    destination: (_q, _f, cb) => cb(null, config.uploadDir),
    filename: (_q, f, cb) => cb(null, crypto.randomBytes(16).toString('hex') + path.extname(f.originalname).toLowerCase()),
  }),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
  fileFilter: (_q, f, cb) => {
    const ext = path.extname(f.originalname).toLowerCase();
    if (!ALLOWED[ext] || ALLOWED[ext] !== f.mimetype) return cb(new Error('UNSUPPORTED_TYPE'));
    cb(null, true);
  },
});

// Verify real file signature, not just the client-supplied MIME type.
function magicOk(file) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(8);
  fs.readSync(fd, buf, 0, 8, 0);
  fs.closeSync(fd);
  return buf.slice(0, 4).toString() === '%PDF' || (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) || buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
}

r.post('/events/:eventId/documents', (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.message === 'UNSUPPORTED_TYPE') return next(bad('Only PDF, JPG and PNG files are allowed', 'UNSUPPORTED_TYPE'));
      return next(err);
    }
    next();
  });
}, h((req, res) => {
  const f = req.file;
  try {
    const c = ctxEvent(req, req.params.eventId);
    if (!f) throw bad('No file uploaded');
    if (!magicOk(f.path)) throw bad('File content does not match its type', 'BAD_FILE');
    const link = {};
    const num = (v) => (v ? Number(v) : null);
    if (req.body.expense_id) {
      const e = get('SELECT * FROM expenses WHERE id=? AND event_id=?', num(req.body.expense_id), c.ev.id);
      if (!e) throw notFound('Expense not found');
      const a = get('SELECT * FROM activities WHERE id=?', e.activity_id);
      if (!c.member.isAdmin && e.added_by !== req.user.id && !activityAccess(c.member, a).assigned) throw forbidden();
      link.expense_id = e.id; link.activity_id = e.activity_id; link.kind = 'bill';
    } else if (req.body.activity_id) {
      const ac = ctxActivity(req, num(req.body.activity_id));
      if (ac.ev.id !== c.ev.id) throw notFound();
      if (!ac.access.assigned) throw forbidden();
      link.activity_id = ac.act.id;
    } else if (req.body.vendor_id) {
      const v = get('SELECT * FROM vendors WHERE id=? AND event_id=?', num(req.body.vendor_id), c.ev.id);
      if (!v) throw notFound('Vendor not found');
      link.vendor_id = v.id; link.kind = 'contract';
    } else if (!c.member.isAdmin) throw forbidden('Only admins can upload general event documents');
    if (req.body.kind && !link.kind) link.kind = String(req.body.kind).slice(0, 30);
    const id = insert('documents', {
      event_id: c.ev.id, ...link, kind: link.kind || 'document', name: path.basename(f.originalname).slice(0, 200),
      mime: f.mimetype, size: f.size, file: f.filename, uploaded_by: req.user.id,
    });
    audit(req, c.ev.id, 'document', id, 'upload', null, { name: f.originalname, ...link });
    res.status(201).json(get('SELECT id,name,mime,size,kind,expense_id,activity_id,vendor_id,created_at FROM documents WHERE id=?', id));
  } catch (e) {
    if (f) fs.rm(f.path, { force: true }, () => {});
    throw e;
  }
}));

function docAccess(req, doc) {
  const c = ctxEvent(req, doc.event_id);
  if (c.member.isAdmin || doc.uploaded_by === req.user.id || showFinancials(c)) return c;
  if (doc.activity_id) {
    const a = get('SELECT * FROM activities WHERE id=?', doc.activity_id);
    if (a && activityAccess(c.member, a).assigned) return c;
  }
  if (doc.kind === 'document' && !doc.activity_id && !doc.expense_id && !doc.vendor_id) return c;
  throw notFound('Document not found');
}

r.get('/events/:eventId/documents', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const { limit, offset } = paginate(req, 100);
  const q = req.query;
  let rows = all(`SELECT d.id,d.name,d.mime,d.size,d.kind,d.activity_id,d.expense_id,d.vendor_id,d.task_id,d.uploaded_by,d.created_at,u.name AS uploaded_by_name,a.name AS activity_name
    FROM documents d LEFT JOIN users u ON u.id=d.uploaded_by LEFT JOIN activities a ON a.id=d.activity_id WHERE d.event_id=? ORDER BY d.id DESC`, c.ev.id);
  rows = rows.filter((d) => { try { docAccess(req, { ...d, event_id: c.ev.id }); return true; } catch { return false; } });
  if (q.activity_id) rows = rows.filter((d) => d.activity_id === Number(q.activity_id));
  if (q.expense_id) rows = rows.filter((d) => d.expense_id === Number(q.expense_id));
  if (q.vendor_id) rows = rows.filter((d) => d.vendor_id === Number(q.vendor_id));
  if (q.kind) rows = rows.filter((d) => d.kind === q.kind);
  if (q.q) rows = rows.filter((d) => d.name.toLowerCase().includes(String(q.q).toLowerCase()));
  res.json({ items: rows.slice(offset, offset + limit), total: rows.length });
}));

r.get('/documents/:documentId/download', h((req, res) => {
  const doc = get('SELECT * FROM documents WHERE id=?', Number(req.params.documentId));
  if (!doc) throw notFound('Document not found');
  docAccess(req, doc);
  const file = path.join(config.uploadDir, path.basename(doc.file));
  if (!fs.existsSync(file)) throw notFound('File missing on server');
  res.setHeader('Content-Type', doc.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(doc.name)}"`);
  fs.createReadStream(file).pipe(res);
}));

r.delete('/documents/:documentId', h((req, res) => {
  const doc = get('SELECT * FROM documents WHERE id=?', Number(req.params.documentId));
  if (!doc) throw notFound('Document not found');
  const c = ctxEvent(req, doc.event_id);
  if (!c.member.isAdmin && doc.uploaded_by !== req.user.id) throw forbidden();
  run('DELETE FROM documents WHERE id=?', doc.id);
  fs.rm(path.join(config.uploadDir, path.basename(doc.file)), { force: true }, () => {});
  audit(req, c.ev.id, 'document', doc.id, 'delete', { name: doc.name }, null);
  res.json({ ok: true });
}));

export default r;
