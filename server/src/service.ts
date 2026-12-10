import { createHash } from 'node:crypto';
import {
  conversionState, DOCS, DocCategory, DOC_CATEGORIES, detectDobDiscrepancy, ENGLISH_FIELDS, evaluate,
  FIELD_KEYS, FieldKey, hasMissingFields, Issue, missingIdentityFields, PASSPORT_IDENTITY_FIELDS, passportState,
  recommendation, deadlineDays, statusOf,
} from '@pen/rules';
import { Db, tx } from './db';
import {
  audit, bumpVersion, getDiscrepancies, getFiles, getRecords, getStudentRow, getVersion, rowToStudent, ruleInput,
} from './repo';

export const AGENTS: Record<string, string> = { rafiq: 'Rafiq Ahmed', shohan: 'Shohan' };
export const LOCK_TTL_MS = 30_000;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export class HttpError extends Error {
  constructor(public status: number, message: string, public body: Record<string, unknown> = {}) {
    super(message);
  }
}

export interface Ctx { db: Db; today: string; agent: string }

const ctxOf = (c: Ctx) => ({ today: c.today });
const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------- locks

export function activeLocks(db: Db, studentId: number) {
  db.prepare('DELETE FROM locks WHERE expires_at < ?').run(Date.now());
  return (db.prepare('SELECT field, agent, expires_at FROM locks WHERE student_id = ?').all(studentId) as any[])
    .map((l) => ({ field: l.field as FieldKey, agent: l.agent as string, agentName: AGENTS[l.agent] ?? l.agent, expiresAt: l.expires_at as number }));
}

export function acquireLock(c: Ctx, id: number, field: string) {
  if (!(FIELD_KEYS as readonly string[]).includes(field)) throw new HttpError(400, 'Unknown field');
  requireStudent(c.db, id);
  const held = activeLocks(c.db, id).find((l) => l.field === field);
  if (held && held.agent !== c.agent) throw new HttpError(423, `${held.agentName} is editing this field.`, { field, holder: held.agent, holderName: held.agentName });
  c.db.prepare('INSERT INTO locks (student_id, field, agent, expires_at) VALUES (?,?,?,?) ON CONFLICT(student_id, field) DO UPDATE SET agent = excluded.agent, expires_at = excluded.expires_at')
    .run(id, field, c.agent, Date.now() + LOCK_TTL_MS);
}

export function releaseLock(c: Ctx, id: number, field: string) {
  c.db.prepare('DELETE FROM locks WHERE student_id = ? AND field = ? AND agent = ?').run(id, field, c.agent);
}

const lockedByOther = (c: Ctx, id: number) => activeLocks(c.db, id).some((l) => l.agent !== c.agent);

// ---------------------------------------------------------------- helpers

function requireStudent(db: Db, id: number) {
  const row = getStudentRow(db, id);
  if (!row) throw new HttpError(404, 'Student not found');
  return row;
}

function requireEditable(db: Db, id: number) {
  const row = requireStudent(db, id);
  if (row.converted) throw new HttpError(409, 'This student has already been converted and can no longer be edited.');
  return row;
}

/** Keep the single dob discrepancy row in step with the stored education records. */
export function syncDiscrepancies(db: Db, id: number, agent = 'system') {
  const s = rowToStudent(getStudentRow(db, id)!);
  const found = detectDobDiscrepancy(s.dob, s.verifiedDob, getRecords(db, id));
  const existing = db.prepare("SELECT * FROM discrepancies WHERE student_id = ? AND kind = 'dob'").get(id) as any;
  if (!found) {
    if (existing?.status === 'open') {
      db.prepare("UPDATE discrepancies SET status='resolved', decision='Records now agree', decided_by=?, decided_at=? WHERE id=?").run(agent, nowIso(), existing.id);
    }
    return;
  }
  const fingerprint = JSON.stringify(found.sources.map((x) => [x.key, x.value]));
  if (!existing) {
    db.prepare("INSERT INTO discrepancies (student_id, kind, fields, sources, fingerprint, status) VALUES (?, 'dob', ?, ?, ?, 'open')")
      .run(id, JSON.stringify(['dob']), JSON.stringify(found.sources), fingerprint);
  } else if (existing.fingerprint !== fingerprint) {
    db.prepare("UPDATE discrepancies SET sources=?, fingerprint=?, status='open', decision=NULL, reason=NULL, decided_by=NULL, decided_at=NULL WHERE id=?")
      .run(JSON.stringify(found.sources), fingerprint, existing.id);
  }
}

/** Opens a rule-generated review note when an issue appears and closes it when the issue goes away. */
export function syncIssueHistory(db: Db, id: number, today: string) {
  const input = ruleInput(db, id)!;
  const issues = evaluate(input, { today });
  const active = new Set<string>();
  const now = nowIso();
  for (const i of issues) {
    active.add(i.id);
    const row = db.prepare('SELECT resolved_at FROM issue_history WHERE student_id=? AND key=?').get(id, i.id) as any;
    if (!row) {
      db.prepare('INSERT INTO issue_history (student_id,key,title,note,section,blocking,opened_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, i.id, i.title, recommendation(i), i.section, i.blocking ? 1 : 0, now);
    } else {
      db.prepare('UPDATE issue_history SET title=?, note=?, section=?, blocking=?, resolved_at=NULL WHERE student_id=? AND key=?')
        .run(i.title, recommendation(i), i.section, i.blocking ? 1 : 0, id, i.id);
    }
  }
  const open = db.prepare('SELECT key FROM issue_history WHERE student_id=? AND resolved_at IS NULL').all(id) as any[];
  for (const o of open) if (!active.has(o.key)) db.prepare('UPDATE issue_history SET resolved_at=? WHERE student_id=? AND key=?').run(now, id, o.key);
}

function afterMutation(c: Ctx, id: number) {
  syncDiscrepancies(c.db, id, c.agent);
  syncIssueHistory(c.db, id, c.today);
  return bumpVersion(c.db, id);
}

// ---------------------------------------------------------------- queue

export type Filter = 'all' | 'urgent' | 'missing' | 'documents' | 'ready' | 'issues';
export type Order = 'deadline' | 'name' | 'status';

export function listStudents(c: Ctx, q: { filter?: string; q?: string; order?: string; page?: number; pageSize?: number }) {
  const filter = (q.filter ?? 'all') as Filter;
  const order = (q.order ?? 'deadline') as Order;
  const pageSize = Math.min(100, Math.max(1, q.pageSize ?? 40));
  const ids = (c.db.prepare('SELECT id FROM students WHERE converted = 0 ORDER BY id').all() as any[]).map((r) => r.id as number);
  const all = ids.map((id) => {
    const input = ruleInput(c.db, id)!;
    const issues = evaluate(input, ctxOf(c));
    const days = deadlineDays(input.student, ctxOf(c));
    const s = input.student;
    return {
      id, name: `${s.first} ${s.last}`.trim(), nationality: s.nationality, phone: s.phone, email: s.email,
      intake: s.intake, deadlineDays: days,
      status: statusOf(input, ctxOf(c)),
      needsReview: hasMissingFields(issues) && issues.some((i) => i.blocking && i.severity === 'error'),
      passportWarning: issues.some((i) => !i.blocking),
      critical: issues.some((i) => i.blocking && i.severity === 'error'),
      _issues: issues,
      _docsMissing: issues.some((i) => i.id === 'passportdoc' || i.id === 'englishdoc'),
      _search: `${s.first} ${s.last} ${s.email} ${s.nationality} ${s.intake}`.toLowerCase(),
    };
  });
  const counts = {
    total: all.length,
    urgent: all.filter((r) => r.deadlineDays !== null && r.deadlineDays <= 7).length,
    missing: all.filter((r) => r.status === 'Missing fields').length,
    ready: all.filter((r) => r.status === 'Ready to convert').length,
  };
  let rows = all;
  if (filter === 'urgent') rows = rows.filter((r) => r.deadlineDays !== null && r.deadlineDays <= 7);
  if (filter === 'missing') rows = rows.filter((r) => r.status === 'Missing fields');
  if (filter === 'documents') rows = rows.filter((r) => r._docsMissing);
  if (filter === 'ready') rows = rows.filter((r) => r.status === 'Ready to convert');
  if (filter === 'issues') rows = rows.filter((r) => r._issues.some((i) => i.severity === 'error'));
  const needle = (q.q ?? '').trim().toLowerCase();
  if (needle) rows = rows.filter((r) => r._search.includes(needle));
  const byDeadline = (a: (typeof all)[number], b: (typeof all)[number]) =>
    (a.deadlineDays ?? Infinity) - (b.deadlineDays ?? Infinity) || a.id - b.id;
  rows = [...rows].sort(order === 'name' ? (a, b) => a.name.localeCompare(b.name)
    : order === 'status' ? (a, b) => a.status.localeCompare(b.status) || byDeadline(a, b) : byDeadline);
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, q.page ?? 1), pages);
  const slice = rows.slice((page - 1) * pageSize, page * pageSize).map(({ _issues, _docsMissing, _search, ...r }) => r);
  return { rows: slice, total, page, pages, pageSize, counts, today: c.today };
}

// ---------------------------------------------------------------- profile

export function getProfile(c: Ctx, id: number) {
  requireStudent(c.db, id);
  const input = ruleInput(c.db, id)!;
  const locks = activeLocks(c.db, id);
  const issues = evaluate(input, ctxOf(c));
  const conversion = conversionState(input, { ...ctxOf(c), saved: true, lockedByOther: lockedByOther(c, id) });
  const history = c.db.prepare('SELECT key,title,note,section,blocking,opened_at,resolved_at FROM issue_history WHERE student_id=? ORDER BY opened_at').all(id) as any[];
  const notes = (c.db.prepare('SELECT text FROM notes WHERE student_id=?').get(id) as any)?.text ?? '';
  const auditRows = c.db.prepare('SELECT at, agent, action, detail FROM audit WHERE student_id=? ORDER BY id DESC LIMIT 50').all(id) as any[];
  return {
    today: c.today,
    agent: { id: c.agent, name: AGENTS[c.agent] },
    version: getVersion(c.db, id),
    student: input.student,
    files: input.files.map((f) => ({ ...f, url: `/api/files/${f.id}` })),
    records: getRecords(c.db, id),
    discrepancies: getDiscrepancies(c.db, id),
    issues, conversion,
    locks: locks.map((l) => ({ ...l, mine: l.agent === c.agent })),
    notes,
    reviewNotes: history.map((h) => ({ key: h.key, title: h.title, note: h.note, section: h.section, blocking: !!h.blocking, openedAt: h.opened_at, resolvedAt: h.resolved_at })),
    activity: auditRows,
  };
}

// ---------------------------------------------------------------- mutations

export function patchFields(c: Ctx, id: number, changes: Record<string, unknown>, baseVersion: number) {
  return tx(c.db, () => {
    requireEditable(c.db, id);
    const keys = Object.keys(changes);
    if (!keys.length) throw new HttpError(400, 'No changes supplied');
    for (const k of keys) {
      if (!(FIELD_KEYS as readonly string[]).includes(k)) throw new HttpError(400, `Unknown field: ${k}`);
      if (typeof changes[k] !== 'string' || (changes[k] as string).length > 500) throw new HttpError(400, `Invalid value for ${k}`);
    }
    const locks = activeLocks(c.db, id);
    for (const k of keys) {
      const l = locks.find((x) => x.field === k && x.agent !== c.agent);
      if (l) throw new HttpError(423, `${l.agentName} is editing this field.`, { field: k, holder: l.agent, holderName: l.agentName });
    }
    // Reject stale writes: a field changed by someone else after the version the client last saw.
    const stale = keys.filter((k) => {
      const log = c.db.prepare('SELECT version, agent FROM field_log WHERE student_id=? AND field=?').get(id, k) as any;
      return log && log.version > baseVersion && log.agent !== c.agent;
    });
    if (stale.length) throw new HttpError(409, 'These fields were changed by a colleague. Review their version before saving.', { stale, current: getProfile(c, id) });

    const sets: string[] = [];
    const vals: (string | number)[] = [];
    const next: Record<string, string> = {};
    for (const k of keys) { next[k] = (changes[k] as string).trim(); }
    if (next.work === 'No experience') { next.jobTitle = ''; next.company = ''; }
    if (PASSPORT_IDENTITY_FIELDS.some((k) => k in next)) { sets.push('passport_verified = 0'); }
    if (ENGLISH_FIELDS.some((k) => k in next)) { sets.push('english_verified = 0'); }
    for (const [k, v] of Object.entries(next)) { sets.push(`"${k}" = ?`); vals.push(v); }
    c.db.prepare(`UPDATE students SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    if ('expiry' in next) c.db.prepare('UPDATE students SET renewal_follow_up = 0 WHERE id = ?').run(id);
    const version = afterMutation(c, id);
    for (const k of Object.keys(next)) {
      c.db.prepare('INSERT INTO field_log (student_id, field, version, agent) VALUES (?,?,?,?) ON CONFLICT(student_id, field) DO UPDATE SET version=excluded.version, agent=excluded.agent')
        .run(id, k, version, c.agent);
    }
    audit(c.db, id, c.agent, 'edit', Object.keys(next).join(', '));
    return version;
  });
}

export function saveRecords(c: Ctx, id: number, records: { id?: number; qualification: string; institution: string; year: string; dob: string }[]) {
  return tx(c.db, () => {
    requireEditable(c.db, id);
    if (!Array.isArray(records) || records.length > 20) throw new HttpError(400, 'Invalid records');
    const keep = new Set<number>();
    for (const r of records) {
      const vals = [r.qualification, r.institution, r.year, r.dob].map((x) => String(x ?? '').trim().slice(0, 200));
      if (r.id) { c.db.prepare('UPDATE records SET qualification=?, institution=?, year=?, dob=? WHERE id=? AND student_id=?').run(...vals, r.id, id); keep.add(r.id); }
      else { const info = c.db.prepare('INSERT INTO records (student_id, qualification, institution, year, dob) VALUES (?,?,?,?,?)').run(id, ...vals); keep.add(Number(info.lastInsertRowid)); }
    }
    for (const row of c.db.prepare('SELECT id FROM records WHERE student_id=?').all(id) as any[]) if (!keep.has(row.id)) c.db.prepare('DELETE FROM records WHERE id=?').run(row.id);
    audit(c.db, id, c.agent, 'education records updated');
    return afterMutation(c, id);
  });
}

// ---- documents

const EXT: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };

export function sniffMime(b: Buffer): string | null {
  if (b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'application/pdf';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  return null;
}

export const MULTI: Record<DocCategory, boolean> = { passport: false, english: false, academic: true, work: true };

export function addFile(c: Ctx, id: number, category: string, name: string, data: Buffer, sample = false) {
  return tx(c.db, () => {
    requireEditable(c.db, id);
    if (!(DOC_CATEGORIES as string[]).includes(category)) throw new HttpError(400, 'Unknown document category');
    const cat = category as DocCategory;
    const safeName = name.replace(/[^\w.\- ()]/g, '_').slice(0, 120) || 'document';
    const ext = safeName.split('.').pop()!.toLowerCase();
    if (!EXT[ext]) throw new HttpError(400, 'Choose a valid PDF, JPG or PNG file.');
    if (data.length === 0) throw new HttpError(400, 'The file is empty.');
    if (data.length > MAX_FILE_BYTES) throw new HttpError(413, 'File exceeds 10 MB. Choose a smaller file.');
    const mime = sniffMime(data);
    if (!mime || mime !== EXT[ext]) throw new HttpError(400, 'File contents do not match the supported file type.');
    const hash = createHash('sha256').update(data).digest('hex');
    if (!MULTI[cat]) c.db.prepare('DELETE FROM files WHERE student_id=? AND category=?').run(id, cat);
    c.db.prepare('INSERT INTO files (student_id, category, name, size, mime, hash, sample, data, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, cat, safeName, data.length, mime, hash, sample ? 1 : 0, data, nowIso());
    if (cat === 'passport') c.db.prepare('UPDATE students SET passport_verified=0, renewal_follow_up=0 WHERE id=?').run(id);
    if (cat === 'english') c.db.prepare('UPDATE students SET english_verified=0 WHERE id=?').run(id);
    audit(c.db, id, c.agent, 'document uploaded', `${DOCS[cat].title}: ${safeName}`);
    return afterMutation(c, id);
  });
}

export function removeFile(c: Ctx, id: number, fileId: number) {
  return tx(c.db, () => {
    requireEditable(c.db, id);
    const f = c.db.prepare('SELECT category, name FROM files WHERE id=? AND student_id=?').get(fileId, id) as any;
    if (!f) throw new HttpError(404, 'File not found');
    c.db.prepare('DELETE FROM files WHERE id=?').run(fileId);
    const remaining = (c.db.prepare('SELECT COUNT(*) n FROM files WHERE student_id=? AND category=?').get(id, f.category) as any).n;
    if (f.category === 'passport' && !remaining) c.db.prepare('UPDATE students SET passport_verified=0 WHERE id=?').run(id);
    if (f.category === 'english' && !remaining) c.db.prepare('UPDATE students SET english_verified=0 WHERE id=?').run(id);
    audit(c.db, id, c.agent, 'document removed', `${DOCS[f.category as DocCategory].title}: ${f.name}`);
    return afterMutation(c, id);
  });
}

export function getFileBlob(db: Db, fileId: number) {
  return db.prepare('SELECT name, mime, data FROM files WHERE id=?').get(fileId) as { name: string; mime: string; data: Uint8Array } | undefined;
}

/** Marks evidence as reviewed by a person. Upload alone never verifies anything; no OCR is performed. */
export function verifyEvidence(c: Ctx, id: number, category: string) {
  return tx(c.db, () => {
    const row = requireEditable(c.db, id);
    const s = rowToStudent(row);
    if (category !== 'passport' && category !== 'english') throw new HttpError(400, 'Only passport and English evidence are verified');
    const files = getFiles(c.db, id);
    if (!files.some((f) => f.category === category)) throw new HttpError(409, 'Upload the document before verifying it.');
    if (category === 'passport') {
      if (missingIdentityFields(s).length) throw new HttpError(409, 'Complete the passport details before verification.');
      c.db.prepare('UPDATE students SET passport_verified=1, verified_dob=? WHERE id=?').run(s.dob, id);
    } else {
      if (!s.english || !s.score) throw new HttpError(409, 'Enter the English test and score before verification.');
      c.db.prepare('UPDATE students SET english_verified=1 WHERE id=?').run(id);
    }
    audit(c.db, id, c.agent, 'evidence verified', DOCS[category].title);
    return afterMutation(c, id);
  });
}

// ---- discrepancy decision (edge case 1)

export function resolveDiscrepancy(c: Ctx, id: number, did: number, source: string, reason: string) {
  return tx(c.db, () => {
    requireEditable(c.db, id);
    const d = getDiscrepancies(c.db, id).find((x) => Number(x.id) === did);
    if (!d) throw new HttpError(404, 'Discrepancy not found');
    reason = String(reason ?? '').trim();
    if (!reason) throw new HttpError(400, 'Record the evidence and next action as the reason.');
    const valid = ['passport', 'unknown', ...d.sources.filter((x) => x.key.startsWith('record:')).map((x) => x.key)];
    if (!valid.includes(source)) throw new HttpError(400, 'Select an evidence source or request clarification.');
    const lock = activeLocks(c.db, id).find((l) => l.field === 'dob' && l.agent !== c.agent);
    if (lock) throw new HttpError(423, `${lock.agentName} is editing this field.`, { field: 'dob', holderName: lock.agentName });
    const s = rowToStudent(getStudentRow(c.db, id)!);
    let status: 'open' | 'resolved' = 'open';
    let decision: string;
    if (source === 'passport') {
      if (!s.passportVerified) throw new HttpError(409, 'Verify the passport first.');
      status = 'resolved';
      decision = 'Passport confirmed as the authoritative value';
      // The profile value follows the verified passport; the original records are retained untouched.
      c.db.prepare('UPDATE students SET dob = ? WHERE id = ?').run(s.verifiedDob || s.dob, id);
    } else if (source === 'unknown') decision = 'Awaiting clarification from the student';
    else decision = 'Academic value proposed — identity evidence requires correction';
    c.db.prepare('UPDATE discrepancies SET status=?, decision=?, reason=?, decided_by=?, decided_at=? WHERE id=?')
      .run(status, decision, reason, c.agent, nowIso(), did);
    audit(c.db, id, c.agent, 'discrepancy decision', `${decision} · ${reason}`);
    const v = bumpVersion(c.db, id);
    syncIssueHistory(c.db, id, c.today);
    return v;
  });
}

export function recordRenewal(c: Ctx, id: number) {
  return tx(c.db, () => {
    const s = rowToStudent(requireEditable(c.db, id));
    if (passportState(s.expiry, { today: c.today }) !== 'expiring') throw new HttpError(409, 'No renewal warning to follow up.');
    c.db.prepare('UPDATE students SET renewal_follow_up = 1 WHERE id=?').run(id);
    audit(c.db, id, c.agent, 'renewal follow-up recorded');
    return afterMutation(c, id);
  });
}

export function saveNotes(c: Ctx, id: number, text: string) {
  requireStudent(c.db, id);
  if (typeof text !== 'string' || text.length > 5000) throw new HttpError(400, 'Notes are too long');
  c.db.prepare('INSERT INTO notes (student_id, text) VALUES (?,?) ON CONFLICT(student_id) DO UPDATE SET text=excluded.text').run(id, text);
  audit(c.db, id, c.agent, 'notes updated');
}

/** Server-side gate: the client may show the button, but only this check authorizes conversion. */
export function convertStudent(c: Ctx, id: number) {
  return tx(c.db, () => {
    requireStudent(c.db, id);
    const input = ruleInput(c.db, id)!;
    if (input.student.converted) throw new HttpError(409, 'This student has already been converted.');
    const state = conversionState(input, { ...ctxOf(c), saved: true, lockedByOther: lockedByOther(c, id) });
    if (!state.canConvert) {
      throw new HttpError(409, 'Conversion requirements are not satisfied.', {
        checks: state.checks, blockers: state.blockers.map((b: Issue) => ({ id: b.id, title: b.title, detail: b.detail })),
      });
    }
    c.db.prepare('UPDATE students SET converted=1, converted_at=? WHERE id=?').run(nowIso(), id);
    const warnings = evaluate(input, ctxOf(c)).filter((i) => !i.blocking).map((i) => i.title).join(', ');
    audit(c.db, id, c.agent, 'converted', warnings ? `Open warnings: ${warnings}` : '');
    return bumpVersion(c.db, id);
  });
}
