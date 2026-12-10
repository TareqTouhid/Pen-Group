import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEMO_TODAY } from '@pen/rules';
import { openDb } from './db';
import { seed } from './seed';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.PEN_DATA_DIR ?? path.resolve(here, '../data');
fs.mkdirSync(dataDir, { recursive: true });
const db = openDb(path.join(dataDir, 'pen.db'));
seed(db, process.env.PEN_TODAY ?? DEMO_TODAY);
console.log('Database reset and re-seeded with 80 fictional students.');
