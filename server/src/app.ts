import express, { NextFunction, Request, Response } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import {
  checkModelOutput, DOC_CATEGORIES, DocCategory, EVAL_CASES, modelPrompt, runRuleCase,
} from '@pen/rules';
import type { Db } from './db';
import { sampleFile } from './seed';
import { seed } from './seed';
import {
  acquireLock, addFile, AGENTS, convertStudent, Ctx, getFileBlob, getProfile, HttpError, listStudents, MAX_FILE_BYTES,
  patchFields, recordRenewal, releaseLock, removeFile, resolveDiscrepancy, saveNotes, saveRecords, verifyEvidence,
} from './service';

export interface AppOptions {
  db: Db;
  today: string;
  /** Serve the built front end from this directory, if it exists. */
  staticDir?: string;
  labEnabled?: boolean;
}

const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => {
  try { Promise.resolve(fn(req, res)).catch(next); } catch (e) { next(e); }
};

export function createApp(opts: AppOptions) {
  const { db, today } = opts;
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  /**
   * Demo identity: the X-PEN-Agent header selects a seeded agent. This is NOT authentication.
   * Replace with real sign-in before any non-demo use (see README).
   */
  const ctx = (req: Request): Ctx => {
    const raw = String(req.header('x-pen-agent') ?? 'rafiq').toLowerCase();
    if (!AGENTS[raw]) throw new HttpError(400, 'Unknown agent');
    return { db, today, agent: raw };
  };
  const sid = (req: Request) => {
    const n = Number(req.params.id);
    if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'Invalid student id');
    return n;
  };

  app.get('/api/health', (_req, res) => res.json({ ok: true, today }));
  app.get('/api/agents', (_req, res) => res.json(Object.entries(AGENTS).map(([id, name]) => ({ id, name }))));

  app.get('/api/students', wrap((req, res) => {
    const q = req.query;
    res.json(listStudents(ctx(req), {
      filter: String(q.filter ?? 'all'), q: String(q.q ?? ''), order: String(q.order ?? 'deadline'),
      page: Number(q.page ?? 1) || 1, pageSize: Number(q.pageSize ?? 40) || 40,
    }));
  }));

  app.get('/api/students/:id', wrap((req, res) => res.json(getProfile(ctx(req), sid(req)))));

  app.patch('/api/students/:id/fields', wrap((req, res) => {
    const { changes, baseVersion } = req.body ?? {};
    if (!changes || typeof changes !== 'object' || typeof baseVersion !== 'number') throw new HttpError(400, 'Expected { changes, baseVersion }');
    patchFields(ctx(req), sid(req), changes, baseVersion);
    res.json(getProfile(ctx(req), sid(req)));
  }));

  app.put('/api/students/:id/records', wrap((req, res) => {
    saveRecords(ctx(req), sid(req), req.body?.records);
    res.json(getProfile(ctx(req), sid(req)));
  }));

  // Field-level edit locks (edge case 3). Locks expire after 30 s unless refreshed.
  app.post('/api/students/:id/locks', wrap((req, res) => {
    acquireLock(ctx(req), sid(req), String(req.body?.field ?? ''));
    res.json({ ok: true });
  }));
  app.delete('/api/students/:id/locks/:field', wrap((req, res) => {
    releaseLock(ctx(req), sid(req), String(req.params.field));
    res.json({ ok: true });
  }));

  // Documents
  app.post('/api/students/:id/files/:category', express.raw({ type: '*/*', limit: MAX_FILE_BYTES + 1024 }), wrap((req, res) => {
    const name = String(req.query.name ?? 'document');
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    addFile(ctx(req), sid(req), String(req.params.category), name, data);
    res.json(getProfile(ctx(req), sid(req)));
  }));
  app.post('/api/students/:id/files/:category/sample', wrap((req, res) => {
    const category = String(req.params.category);
    if (!(DOC_CATEGORIES as string[]).includes(category)) throw new HttpError(400, 'Unknown document category');
    const s = sampleFile(sid(req), category as DocCategory);
    addFile(ctx(req), sid(req), category, s.name, s.data, true);
    res.json(getProfile(ctx(req), sid(req)));
  }));
  app.delete('/api/students/:id/files/:fileId', wrap((req, res) => {
    removeFile(ctx(req), sid(req), Number(req.params.fileId));
    res.json(getProfile(ctx(req), sid(req)));
  }));
  app.get('/api/files/:fileId', wrap((req, res) => {
    const f = getFileBlob(db, Number(req.params.fileId));
    if (!f) throw new HttpError(404, 'File not found');
    res.set({
      'Content-Type': f.mime,
      'Content-Disposition': `${req.query.download ? 'attachment' : 'inline'}; filename="${f.name.replace(/"/g, '')}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
    });
    res.send(Buffer.from(f.data));
  }));

  app.post('/api/students/:id/verify', wrap((req, res) => {
    if (req.body?.confirmed !== true) throw new HttpError(400, 'Confirm that the details match the document.');
    verifyEvidence(ctx(req), sid(req), String(req.body?.category));
    res.json(getProfile(ctx(req), sid(req)));
  }));

  app.post('/api/students/:id/discrepancies/:did/resolve', wrap((req, res) => {
    resolveDiscrepancy(ctx(req), sid(req), Number(req.params.did), String(req.body?.source ?? ''), req.body?.reason);
    res.json(getProfile(ctx(req), sid(req)));
  }));

  app.post('/api/students/:id/renewal', wrap((req, res) => {
    recordRenewal(ctx(req), sid(req));
    res.json(getProfile(ctx(req), sid(req)));
  }));

  app.put('/api/students/:id/notes', wrap((req, res) => {
    saveNotes(ctx(req), sid(req), req.body?.text);
    res.json(getProfile(ctx(req), sid(req)));
  }));

  app.post('/api/students/:id/convert', wrap((req, res) => {
    convertStudent(ctx(req), sid(req));
    res.json(getProfile(ctx(req), sid(req)));
  }));

  app.post('/api/demo/reset', wrap((req, res) => {
    ctx(req);
    seed(db, today);
    res.json({ ok: true });
  }));

  // ---- AI Evaluation Lab: an internal QA tool, kept apart from the agent workflow.
  // It never reads or writes live student records; rule cases run on synthetic fixtures.
  if (opts.labEnabled !== false) {
    const publicCase = (c: (typeof EVAL_CASES)[number]) => ({
      id: c.id, title: c.title, group: c.group, input: c.input, expected: c.expected,
      action: c.action, source: c.source, fields: c.fields, executable: !!c.run,
    });
    app.get('/api/lab/cases', (_req, res) => res.json({ today, cases: EVAL_CASES.map(publicCase) }));
    app.post('/api/lab/run', wrap((req, res) => {
      const ids: string[] | undefined = Array.isArray(req.body?.ids) ? req.body.ids : undefined;
      const out: Record<string, unknown> = {};
      for (const c of EVAL_CASES) if (!ids || ids.includes(c.id)) out[c.id] = runRuleCase(c);
      res.json(out);
    }));
    app.get('/api/lab/prompt/:caseId', wrap((req, res) => {
      const c = EVAL_CASES.find((x) => x.id === req.params.caseId);
      if (!c) throw new HttpError(404, 'Unknown case');
      res.json(modelPrompt(c));
    }));
    app.post('/api/lab/model-check', wrap((req, res) => {
      const c = EVAL_CASES.find((x) => x.id === req.body?.caseId);
      if (!c) throw new HttpError(404, 'Unknown case');
      if (typeof req.body?.raw !== 'string' || req.body.raw.length > 20_000) throw new HttpError(400, 'Expected the model response as text');
      res.json(checkModelOutput(c, req.body.raw));
    }));
  }

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  if (opts.staticDir && fs.existsSync(opts.staticDir)) {
    app.use(express.static(opts.staticDir));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(opts.staticDir!, 'index.html')));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.body });
    if ((err as any)?.type === 'entity.too.large') return res.status(413).json({ error: 'File exceeds 10 MB. Choose a smaller file.' });
    console.error(err);
    res.status(500).json({ error: 'Unexpected server error' });
  });

  return app;
}
