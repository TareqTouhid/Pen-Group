import {
  DocCategory, Discrepancy, EducationRecord, EvidenceFile, FIELD_KEYS, FieldKey, RuleInput, Student,
} from '@pen/rules';
import type { Db } from './db';

type Row = Record<string, any>;

export function rowToStudent(r: Row): Student {
  const s: any = { id: r.id };
  for (const k of FIELD_KEYS) s[k] = r[k] ?? '';
  s.applicationDeadline = r.application_deadline ?? null;
  s.passportVerified = !!r.passport_verified;
  s.englishVerified = !!r.english_verified;
  s.verifiedDob = r.verified_dob ?? '';
  s.renewalFollowUp = !!r.renewal_follow_up;
  s.converted = !!r.converted;
  return s as Student;
}

export function getStudentRow(db: Db, id: number): Row | undefined {
  return db.prepare('SELECT * FROM students WHERE id = ?').get(id) as Row | undefined;
}

export function getVersion(db: Db, id: number): number {
  return (db.prepare('SELECT version FROM students WHERE id = ?').get(id) as Row | undefined)?.version ?? 0;
}

export function getFiles(db: Db, id: number): EvidenceFile[] {
  const rows = db.prepare('SELECT id, category, name, size, mime, hash, sample FROM files WHERE student_id = ? ORDER BY id').all(id) as Row[];
  return rows.map((r) => ({ id: r.id, category: r.category as DocCategory, name: r.name, size: r.size, mime: r.mime, hash: r.hash, sample: !!r.sample }));
}

export function getRecords(db: Db, id: number): EducationRecord[] {
  const rows = db.prepare('SELECT * FROM records WHERE student_id = ? ORDER BY id').all(id) as Row[];
  return rows.map((r) => ({ id: r.id, qualification: r.qualification, institution: r.institution, year: r.year, dob: r.dob }));
}

export function getDiscrepancies(db: Db, id: number): (Discrepancy & { decidedBy?: string; decidedAt?: string })[] {
  const rows = db.prepare('SELECT * FROM discrepancies WHERE student_id = ? ORDER BY id').all(id) as Row[];
  return rows.map((r) => ({
    id: r.id, kind: r.kind, fields: JSON.parse(r.fields) as FieldKey[], sources: JSON.parse(r.sources),
    status: r.status, decision: r.decision ?? undefined, reason: r.reason ?? undefined,
    decidedBy: r.decided_by ?? undefined, decidedAt: r.decided_at ?? undefined,
  }));
}

export function ruleInput(db: Db, id: number): RuleInput | null {
  const row = getStudentRow(db, id);
  if (!row) return null;
  return { student: rowToStudent(row), files: getFiles(db, id), discrepancies: getDiscrepancies(db, id) };
}

export function audit(db: Db, studentId: number, agent: string, action: string, detail = '') {
  db.prepare('INSERT INTO audit (student_id, at, agent, action, detail) VALUES (?,?,?,?,?)')
    .run(studentId, new Date().toISOString(), agent, action, detail);
}

export function bumpVersion(db: Db, id: number): number {
  db.prepare('UPDATE students SET version = version + 1 WHERE id = ?').run(id);
  return getVersion(db, id);
}
