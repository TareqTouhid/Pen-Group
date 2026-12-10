import { DatabaseSync } from 'node:sqlite';
import { FIELD_KEYS } from '@pen/rules';

export type Db = DatabaseSync;

const fieldCols = FIELD_KEYS.map((k) => `"${k}" TEXT NOT NULL DEFAULT ''`).join(',\n  ');

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY,
  ${fieldCols},
  application_deadline TEXT,
  passport_verified INTEGER NOT NULL DEFAULT 0,
  english_verified INTEGER NOT NULL DEFAULT 0,
  verified_dob TEXT NOT NULL DEFAULT '',
  renewal_follow_up INTEGER NOT NULL DEFAULT 0,
  converted INTEGER NOT NULL DEFAULT 0,
  converted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  hash TEXT NOT NULL,
  sample INTEGER NOT NULL DEFAULT 0,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS files_student ON files(student_id);
CREATE TABLE IF NOT EXISTS records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  qualification TEXT NOT NULL DEFAULT '',
  institution TEXT NOT NULL DEFAULT '',
  year TEXT NOT NULL DEFAULT '',
  dob TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS records_student ON records(student_id);
-- One row per discrepancy. Sources and linked fields are stored once, not per field.
CREATE TABLE IF NOT EXISTS discrepancies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  fields TEXT NOT NULL,
  sources TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL,
  decision TEXT,
  reason TEXT,
  decided_by TEXT,
  decided_at TEXT,
  UNIQUE(student_id, kind)
);
CREATE TABLE IF NOT EXISTS locks (
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  field TEXT NOT NULL,
  agent TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (student_id, field)
);
CREATE TABLE IF NOT EXISTS field_log (
  student_id INTEGER NOT NULL,
  field TEXT NOT NULL,
  version INTEGER NOT NULL,
  agent TEXT NOT NULL,
  PRIMARY KEY (student_id, field)
);
CREATE TABLE IF NOT EXISTS notes (
  student_id INTEGER PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
  text TEXT NOT NULL DEFAULT ''
);
-- Rule-generated review notes. Opened when an issue appears, resolved when it disappears.
CREATE TABLE IF NOT EXISTS issue_history (
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  note TEXT NOT NULL,
  section INTEGER NOT NULL,
  blocking INTEGER NOT NULL,
  opened_at TEXT NOT NULL,
  resolved_at TEXT,
  PRIMARY KEY (student_id, key)
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  agent TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS audit_student ON audit(student_id);
`;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

export function resetDb(db: Db) {
  db.exec(`DELETE FROM audit; DELETE FROM issue_history; DELETE FROM notes; DELETE FROM field_log; DELETE FROM locks;
    DELETE FROM discrepancies; DELETE FROM records; DELETE FROM files; DELETE FROM students;`);
}

/** Run fn in a transaction. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
