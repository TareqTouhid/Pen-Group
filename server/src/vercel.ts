// Vercel serverless entry. Bundled to api/index.js by `npm run build:api`.
// The SQLite file lives in /tmp, so data is per-instance and ephemeral: demo only.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { DEMO_TODAY } from '@pen/rules';
import { openDb } from './db';
import { createApp } from './app';
import { seed } from './seed';

const dir = path.join(os.tmpdir(), 'pen');
fs.mkdirSync(dir, { recursive: true });
const db = openDb(path.join(dir, 'pen.db'));
const today = process.env.PEN_TODAY ?? DEMO_TODAY;
const count = (db.prepare('SELECT COUNT(*) n FROM students').get() as { n: number }).n;
if (count === 0) seed(db, today);

export default createApp({ db, today, labEnabled: process.env.PEN_LAB_ENABLED !== 'false' });
