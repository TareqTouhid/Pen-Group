import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEMO_TODAY } from '@pen/rules';
import { openDb } from './db';
import { createApp } from './app';
import { seed } from './seed';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.PEN_DATA_DIR ?? path.resolve(here, '../data');
fs.mkdirSync(dataDir, { recursive: true });
const db = openDb(path.join(dataDir, 'pen.db'));
// "Today" is fixed so demo deadlines and passport warnings stay stable. Set PEN_TODAY=YYYY-MM-DD to change it.
const today = process.env.PEN_TODAY ?? DEMO_TODAY;

const count = (db.prepare('SELECT COUNT(*) n FROM students').get() as { n: number }).n;
if (count === 0) { seed(db, today); console.log('Seeded 80 fictional students.'); }

const app = createApp({
  db, today,
  staticDir: path.resolve(here, '../../web/dist'),
  labEnabled: process.env.PEN_LAB_ENABLED !== 'false',
});
const port = Number(process.env.PORT ?? 8787);
app.listen(port, '127.0.0.1', () => console.log(`PEN API on http://127.0.0.1:${port} (demo date ${today})`));
