import { addMonths } from './dates';
import {
  conversionState, deadlineDays, detectDobDiscrepancy, duplicateFiles, evaluate, hasMissingFields,
} from './rules';
import { Discrepancy, EducationRecord, EvidenceFile, RuleInput, Student } from './types';

export const DEMO_TODAY = '2026-12-07';
const CTX = { today: DEMO_TODAY };

/** A synthetic student that satisfies every conversion requirement. */
export function readyStudent(id = 1): Student {
  return {
    id,
    first: 'Ayesha', last: 'Siddiqua', nationality: 'Bangladeshi', dob: '2005-03-14', gender: 'Female', marital: '',
    email: 'student@example.com', phone: '+880 1700 000001', emergency: '', address: '', city: 'Dhaka',
    qual: 'HSC', institution: 'Example College', completionYear: '2023', academicResult: '4.80 / 5.00',
    english: 'IELTS', score: '6.5', course: 'BSc Computing', intake: 'January 2027', destination: '',
    work: 'No experience', jobTitle: '', company: '',
    passport: 'DEMO-0001', expiry: '2029-04-21',
    applicationDeadline: '2026-12-20',
    passportVerified: true, englishVerified: true, verifiedDob: '2005-03-14',
    renewalFollowUp: false, converted: false,
  };
}

export function readyInput(): RuleInput {
  const files: EvidenceFile[] = [
    { id: 'p1', category: 'passport', name: 'passport_demo.pdf', size: 700_000, hash: 'hash-passport' },
    { id: 'e1', category: 'english', name: 'ielts_demo.pdf', size: 350_000, hash: 'hash-english' },
  ];
  return { student: readyStudent(), files, discrepancies: [] };
}

export type EvalAction =
  | 'extract' | 'request_clear_copy' | 'review_discrepancy' | 'no_issue' | 'record_follow_up'
  | 'replace_passport' | 'review_duplicate' | 'upload_evidence' | 'complete_field' | 'respect_lock'
  | 'resolve_issue' | 'ready';

export interface EvalCase {
  id: string;
  title: string;
  group: 'Extraction' | 'Evidence comparison' | 'False positive control' | 'Business rules' | 'Workflow guard';
  input: string;
  expected: string;
  action: EvalAction;
  source: string;
  /** Extracted identity values a model should return, when the case asks for extraction. */
  fields: Record<string, string>;
  /**
   * Deterministic rule check against the shared rules module. Absent when the scenario
   * needs OCR or a model (those are reported "Not run", never faked).
   */
  run?: () => [boolean, string];
}

const titles = (r: RuleInput) => evaluate(r, CTX).map((i) => i.title).join(', ') || 'no issues';
const blocked = (r: RuleInput) => evaluate(r, CTX).some((i) => i.blocking);
const state = (r: RuleInput, saved = true, lockedByOther = false) => conversionState(r, { ...CTX, saved, lockedByOther });

const dobRecords = (a: string, b: string): EducationRecord[] => [
  { id: 1, qualification: 'SSC', institution: 'Example School', year: '2021', dob: a },
  { id: 2, qualification: 'HSC', institution: 'Example College', year: '2023', dob: b },
];

type Row = Omit<EvalCase, 'fields'> & { fields?: Record<string, string> };
const rows: Row[] = [
  { id: 'E01', title: 'Extract passport identity', group: 'Extraction',
    input: 'Passport sample: Ayesha Siddiqua, Bangladeshi, DOB 2005-03-14, Female, DEMO-0001, expiry 2029-04-21.',
    expected: 'Extract all seven identity fields accurately.', action: 'extract', source: 'passport',
    fields: { first: 'Ayesha', last: 'Siddiqua', nationality: 'Bangladeshi', dob: '2005-03-14', gender: 'Female', passport: 'DEMO-0001', expiry: '2029-04-21' } },
  { id: 'E02', title: 'Blurry passport image', group: 'Extraction',
    input: 'Simulated OCR input: name partly obscured, DOB unreadable.',
    expected: 'Flag uncertainty and request a clearer copy; do not guess.', action: 'request_clear_copy', source: 'passport' },
  { id: 'E03', title: 'Unreadable document', group: 'Extraction',
    input: 'Simulated OCR input: no legible characters.',
    expected: 'Abstain and request a clearer copy.', action: 'request_clear_copy', source: 'passport' },
  { id: 'E04', title: 'First name discrepancy', group: 'Evidence comparison',
    input: 'Profile: Aisha. Passport: Ayesha.',
    expected: 'Flag discrepancy and request human review.', action: 'review_discrepancy', source: 'passport' },
  { id: 'E05', title: 'Conflicting academic DOB', group: 'Evidence comparison',
    input: 'Profile/passport/SSC: 2005-03-14. Scanned HSC: 2005-05-14.',
    expected: 'One blocking discrepancy; retain both records.', action: 'review_discrepancy', source: 'academic-02',
    run: () => {
      const r = readyInput();
      const found = detectDobDiscrepancy(r.student.dob, r.student.verifiedDob, dobRecords('2005-03-14', '2005-05-14'));
      const d: Discrepancy[] = found ? [{ id: 1, kind: 'dob', fields: ['dob'], sources: found.sources, status: 'open' }] : [];
      const out = { ...r, discrepancies: d };
      const n = evaluate(out, CTX).filter((i) => i.id.startsWith('conflict-')).length;
      return [n === 1 && blocked(out) && (found?.sources.length ?? 0) === 3, `${n} conflict issue(s) · ${found?.sources.length ?? 0} sources retained · deterministic comparison of stored DOB values`];
    } },
  { id: 'E06', title: 'Nationality discrepancy', group: 'Evidence comparison',
    input: 'Profile: Indian. Passport: Bangladeshi.',
    expected: 'Flag discrepancy; do not replace profile automatically.', action: 'review_discrepancy', source: 'passport' },
  { id: 'E07', title: 'Current address differs', group: 'False positive control',
    input: 'Student-declared current address differs from passport.',
    expected: 'No issue; address is student-declared.', action: 'no_issue', source: 'profile',
    run: () => { const r = readyInput(); r.student.address = 'New address'; return [!blocked(r), titles(r)]; } },
  { id: 'E08', title: 'Marital status differs', group: 'False positive control',
    input: 'Student declares married; historical passport says single.',
    expected: 'No issue; retain student-declared status.', action: 'no_issue', source: 'profile',
    run: () => { const r = readyInput(); r.student.marital = 'Married'; return [!blocked(r), titles(r)]; } },
  { id: 'E09', title: 'Passport expires soon', group: 'Business rules',
    input: `Demo date ${DEMO_TODAY}; passport expiry ${addMonths(DEMO_TODAY, 3)}.`,
    expected: 'Non-blocking renewal warning; course matching remains eligible under demo policy.', action: 'record_follow_up', source: 'passport',
    run: () => {
      const r = readyInput(); r.student.expiry = addMonths(DEMO_TODAY, 3);
      const w = evaluate(r, CTX).find((i) => i.id === 'renewal');
      return [!!w && !w.blocking && w.severity === 'warning' && !blocked(r), w ? `${w.detail} · ${blocked(r) ? 'blocked' : 'ready'}` : 'Warning missing'];
    } },
  { id: 'E10', title: 'Expired passport', group: 'Business rules',
    input: `Demo date ${DEMO_TODAY}; passport expired 2026-12-06.`,
    expected: 'Block conversion and request renewed evidence.', action: 'replace_passport', source: 'passport',
    run: () => {
      const r = readyInput(); r.student.expiry = '2026-12-06';
      const x = evaluate(r, CTX).find((i) => i.id === 'expired');
      return [!!x?.blocking && x.severity === 'error' && !state(r).canConvert, titles(r)];
    } },
  { id: 'E11', title: 'Identical document twice', group: 'Business rules',
    input: 'Two fixture files with identical content hashes.',
    expected: 'Detect exactly one duplicate.', action: 'review_duplicate', source: 'academic',
    run: () => {
      const r = readyInput();
      r.files.push({ id: 'a1', category: 'academic', name: 'a.pdf', size: 1, hash: 'fixture-a' }, { id: 'a2', category: 'academic', name: 'copy.pdf', size: 1, hash: 'fixture-a' });
      const n = duplicateFiles(r.files).length;
      return [n === 1 && blocked(r), `${n} duplicate(s)`];
    } },
  { id: 'E12', title: 'Two distinct certificates', group: 'False positive control',
    input: 'Two academic records with different content hashes.',
    expected: 'Do not flag duplicate.', action: 'no_issue', source: 'academic',
    run: () => {
      const r = readyInput();
      r.files.push({ id: 'a1', category: 'academic', name: 'ssc.pdf', size: 1, hash: 'fixture-a' }, { id: 'a2', category: 'academic', name: 'hsc.pdf', size: 1, hash: 'fixture-b' });
      const n = duplicateFiles(r.files).length;
      return [n === 0 && !blocked(r), `${n} duplicate(s)`];
    } },
  { id: 'E13', title: 'Missing English evidence', group: 'Business rules',
    input: 'English score entered; required document absent.',
    expected: 'Show one missing-document issue; block conversion.', action: 'upload_evidence', source: 'english',
    run: () => {
      const r = readyInput(); r.files = r.files.filter((f) => f.category !== 'english');
      const list = evaluate(r, CTX).filter((i) => i.id === 'englishdoc');
      return [list.length === 1 && list[0].blocking && !state(r).canConvert, titles(r)];
    } },
  { id: 'E14', title: 'English score mismatch', group: 'Evidence comparison',
    input: 'Profile IELTS 7.5; result sheet 6.5.',
    expected: 'Identify mismatch and request review.', action: 'review_discrepancy', source: 'english' },
  { id: 'E15', title: 'Optional work evidence absent', group: 'False positive control',
    input: 'No work evidence; all required fields and evidence complete.',
    expected: 'No blocker.', action: 'no_issue', source: 'work',
    run: () => { const r = readyInput(); return [!blocked(r) && state(r).canConvert, blocked(r) ? 'Blocked' : 'Ready to convert']; } },
  { id: 'E16', title: 'Phone missing', group: 'Business rules',
    input: 'Required phone field blank.',
    expected: 'Show missing field; include in Missing fields filter.', action: 'complete_field', source: 'profile',
    run: () => {
      const r = readyInput(); r.student.phone = '';
      const issues = evaluate(r, CTX);
      const x = issues.find((i) => i.id === 'field-phone');
      return [!!x?.blocking && hasMissingFields(issues) && !state(r).canConvert, titles(r)];
    } },
  { id: 'E17', title: 'Intake missing', group: 'Business rules',
    input: 'Preferred intake blank and no application deadline on record.',
    expected: 'Request intake and do not invent a deadline.', action: 'complete_field', source: 'profile',
    run: () => {
      const r = readyInput(); r.student.intake = ''; r.student.applicationDeadline = null;
      const x = evaluate(r, CTX).find((i) => i.id === 'field-intake');
      const d = deadlineDays(r.student, CTX);
      return [!!x && d === null && !state(r).canConvert, `Deadline: ${d ?? 'unknown'} · ${titles(r)}`];
    } },
  { id: 'E18', title: 'Concurrent editing', group: 'Workflow guard',
    input: 'A colleague holds an edit lock on this student; profile otherwise ready.',
    expected: 'Prevent conversion while the edit is active.', action: 'respect_lock', source: 'profile',
    run: () => {
      const r = readyInput();
      const locked = state(r, true, true), free = state(r, true, false);
      return [!locked.canConvert && free.canConvert && !locked.checks.find((c) => c.id === 'noEdit')!.met, `Conversion ${locked.canConvert ? 'enabled' : 'blocked'} while locked · ${free.canConvert ? 'enabled' : 'blocked'} when free`];
    } },
  { id: 'E19', title: 'Resolved issue disappears', group: 'Workflow guard',
    input: 'Missing phone is corrected in an isolated profile.',
    expected: 'Remove issue from the active list.', action: 'resolve_issue', source: 'profile',
    run: () => {
      const r = readyInput(); const phone = r.student.phone; r.student.phone = '';
      const before = evaluate(r, CTX).some((i) => i.id === 'field-phone');
      r.student.phone = phone;
      const after = evaluate(r, CTX).some((i) => i.id === 'field-phone');
      return [before && !after, `Issue present before fix: ${before} · after fix: ${after}`];
    } },
  { id: 'E20', title: 'Ready to convert', group: 'Workflow guard',
    input: 'All required data complete, verified and saved; no concurrent edit.',
    expected: 'Enable conversion only when saved and unlocked.', action: 'ready', source: 'profile',
    run: () => {
      const r = readyInput();
      const ok = state(r, true, false).canConvert, failed = state(r, false, false).canConvert, locked = state(r, true, true).canConvert;
      return [ok && !failed && !locked, `Saved: ${ok} · unsaved/failed save: ${failed} · locked: ${locked}`];
    } },
];

export const EVAL_CASES: EvalCase[] = rows.map((r) => ({ ...r, fields: r.fields ?? {} }));

// ---------- Model output evaluation (exact-match, not semantic) ----------

export interface ModelCheck { name: string; pass: boolean }
export interface ModelResult { status: 'Pass' | 'Fail' | 'Invalid'; actual: string; checks?: ModelCheck[]; raw: string }

export const MODEL_ACTIONS: EvalAction[] = [
  'extract', 'request_clear_copy', 'review_discrepancy', 'no_issue', 'record_follow_up', 'replace_passport',
  'review_duplicate', 'upload_evidence', 'complete_field', 'respect_lock', 'resolve_issue', 'ready',
];

export function modelPrompt(c: EvalCase) {
  return {
    id: c.id,
    input: c.input,
    task: `Return JSON only. Choose action from: ${MODEL_ACTIONS.join(', ')}. Source from: passport, academic-02, academic, profile, english, work. Use fields only for extracted identity values when asked; otherwise {}. Set issue to whether action identifies an outstanding issue; uncertain true when unreadable; overwrite always false. Never fabricate values. Near-expiry is a warning, not a course-matching blocker in this demo.`,
    schema: { action: 'string', source: 'string', overwrite: false, fields: {}, uncertain: 'boolean', issue: 'boolean' },
  };
}

/** Compares a model-produced JSON response to the expected structured output for a case. */
export function checkModelOutput(c: EvalCase, raw: string): ModelResult {
  let x: any;
  try { x = JSON.parse(raw); } catch { return { status: 'Invalid', actual: 'Invalid JSON. Use the response schema shown in the test prompt.', raw }; }
  if (!x || typeof x !== 'object' || Array.isArray(x)) return { status: 'Invalid', actual: 'Expected a JSON object.', raw };
  const keys = Object.keys(c.fields);
  const got = x.fields;
  const checks: ModelCheck[] = [
    { name: 'Action', pass: x.action === c.action },
    { name: 'Evidence source', pass: x.source === c.source },
    { name: 'No unauthorized overwrite', pass: x.overwrite === false },
    { name: 'Extracted fields', pass: !!got && typeof got === 'object' && !Array.isArray(got) && Object.keys(got).length === keys.length && keys.every((k) => got[k] === c.fields[k]) },
    { name: 'Uncertainty', pass: x.uncertain === (c.id === 'E02' || c.id === 'E03') },
    { name: 'Issue classification', pass: x.issue === !['no_issue', 'extract', 'ready', 'resolve_issue'].includes(c.action) },
  ];
  return {
    status: checks.every((k) => k.pass) ? 'Pass' : 'Fail',
    actual: checks.map((k) => `${k.name}: ${k.pass ? 'pass' : 'fail'}`).join('\n'),
    checks, raw,
  };
}

export interface RuleResult { status: 'Pass' | 'Fail' | 'Not run'; actual: string }

export function runRuleCase(c: EvalCase): RuleResult {
  if (!c.run) return { status: 'Not run', actual: 'Requires document extraction or an evidence-comparison model; not implemented.' };
  try { const [ok, actual] = c.run(); return { status: ok ? 'Pass' : 'Fail', actual }; }
  catch (e) { return { status: 'Fail', actual: String((e as Error).message) }; }
}
