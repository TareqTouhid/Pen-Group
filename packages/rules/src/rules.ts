import { addMonths, daysBetween, isIsoDate } from './dates';
import {
  ConversionCheck,
  ConversionCheckId,
  ConversionState,
  Discrepancy,
  DiscrepancySource,
  DOCS,
  EducationRecord,
  EvidenceFile,
  FieldKey,
  Issue,
  RuleContext,
  RuleInput,
  SectionIndex,
  Severity,
  Student,
  StudentStatus,
} from './types';

/**
 * Required fields drive conversion readiness. Anything not listed here is optional
 * and can never block conversion.
 */
export const REQUIRED_FIELDS: { key: FieldKey; section: SectionIndex; label: string }[] = [
  { key: 'first', section: 1, label: 'first name' },
  { key: 'last', section: 1, label: 'last name' },
  { key: 'nationality', section: 1, label: 'nationality' },
  { key: 'dob', section: 1, label: 'date of birth' },
  { key: 'gender', section: 1, label: 'passport sex / gender' },
  { key: 'email', section: 1, label: 'email' },
  { key: 'phone', section: 1, label: 'phone' },
  { key: 'passport', section: 3, label: 'passport number' },
  { key: 'expiry', section: 3, label: 'passport expiry' },
  { key: 'english', section: 2, label: 'English test' },
  { key: 'score', section: 2, label: 'test score' },
  { key: 'course', section: 2, label: 'preferred course' },
  { key: 'intake', section: 2, label: 'preferred intake' },
];

export const PASSPORT_WARNING_MONTHS = 3;

export const CHECK_LABELS: Record<ConversionCheckId, string> = {
  fields: 'Required fields completed',
  evidence: 'Required evidence uploaded',
  verified: 'Evidence verified',
  conflicts: 'Conflicting data resolved',
  saved: 'Changes saved',
  noEdit: 'No relevant concurrent edit',
};
const CHECK_ORDER: ConversionCheckId[] = ['fields', 'evidence', 'verified', 'conflicts', 'saved', 'noEdit'];

const val = (s: Student, k: FieldKey): string => String(s[k] ?? '').trim();
const isBlank = (s: Student, k: FieldKey) => !val(s, k) || val(s, k) === 'Not specified';

export function isValidEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
}

export function isValidPhone(v: string): boolean {
  const t = v.trim();
  const digits = t.replace(/\D/g, '');
  return /^\+?[0-9() .-]+$/.test(t) && digits.length >= 7 && digits.length <= 15;
}

export type PassportState = 'missing' | 'invalid' | 'expired' | 'expiring' | 'valid';

/** missing = orange, expiring soon = amber (warning), expired = red. */
export function passportState(expiry: string, ctx: RuleContext): PassportState {
  const e = expiry.trim();
  if (!e) return 'missing';
  if (!isIsoDate(e)) return 'invalid';
  if (e < ctx.today) return 'expired';
  if (e <= addMonths(ctx.today, PASSPORT_WARNING_MONTHS)) return 'expiring';
  return 'valid';
}

/** Files with identical content hashes (in any category) after the first occurrence. */
export function duplicateFiles(files: EvidenceFile[]): { file: EvidenceFile; first: EvidenceFile }[] {
  const seen = new Map<string, EvidenceFile>();
  const dupes: { file: EvidenceFile; first: EvidenceFile }[] = [];
  for (const f of files) {
    if (!f.hash) continue;
    const first = seen.get(f.hash);
    if (first) dupes.push({ file: f, first });
    else seen.set(f.hash, f);
  }
  return dupes;
}

/**
 * Detect a date-of-birth discrepancy between the verified/profile DOB and education records.
 * Pure and deterministic: no model involved. Returns null when everything agrees.
 */
export function detectDobDiscrepancy(
  profileDob: string,
  verifiedDob: string,
  records: EducationRecord[],
): { sources: DiscrepancySource[] } | null {
  const reference = (verifiedDob || profileDob).trim();
  if (!reference) return null;
  const differing = records.filter((r) => r.dob.trim() && r.dob.trim() !== reference);
  if (!differing.length) return null;
  const sources: DiscrepancySource[] = [
    { key: 'passport', label: verifiedDob ? 'Verified passport' : 'Profile', value: reference },
    ...records
      .filter((r) => r.dob.trim())
      .map((r) => ({
        key: `record:${r.id}`,
        label: `${r.qualification || 'Education record'}${r.institution ? ' · ' + r.institution : ''}`,
        value: r.dob.trim(),
      })),
  ];
  return { sources };
}

/** Recommended next action for an issue. Rule-generated text, not model output. */
export function recommendation(issue: Issue): string {
  const id = issue.id;
  if (id.startsWith('duplicate-')) return 'Compare the matching files. Keep the appropriate copy and remove the redundant upload; confirm its category before deletion.';
  if (id.startsWith('conflict-')) return 'Compare the education record with the verified passport. Confirm the correct date of birth and record the reason; retain the original evidence.';
  switch (id) {
    case 'passportdoc': return 'Request the student’s passport and upload it for identity verification.';
    case 'passportverify': return 'Compare the passport against all seven identity fields. Confirm only when the evidence matches.';
    case 'englishdoc': return 'Request English proficiency evidence, upload it and enter the test type and score.';
    case 'englishverify': return 'Compare test type and score with the uploaded result before confirming.';
    case 'expired': return 'Request a renewed passport and verify the new identity evidence.';
    case 'renewal': return 'Request passport renewal before visa application. Course matching may continue if all conversion blockers are resolved.';
    case 'field-email': return 'Confirm the student’s email address and enter a valid value.';
    case 'field-phone': return 'Confirm the student’s phone number, including country code where applicable.';
    case 'field-english':
    case 'field-score': return 'Enter the English test type and score from accepted evidence.';
    case 'field-course':
    case 'field-intake': return 'Confirm the preferred course and intake with the student. The application deadline stays unspecified until the intake is known.';
    case 'field-passport':
    case 'field-expiry': return 'Enter the passport number and expiry date from the document.';
    default: return issue.detail;
  }
}

/** All outstanding issues for a student. Blocking first, errors before the rest. */
export function evaluate(input: RuleInput, ctx: RuleContext): Issue[] {
  const { student: p, files, discrepancies } = input;
  const out: Issue[] = [];
  const add = (
    id: string, section: SectionIndex, title: string, severity: Severity, blocking: boolean,
    detail: string, check: ConversionCheckId | null, fieldKey?: FieldKey,
  ) => out.push({ id, section, title, severity, blocking, detail, check, fieldKey });

  const has = (cat: 'passport' | 'english') => files.some((f) => f.category === cat);

  // Required evidence
  if (!has('passport')) add('passportdoc', 0, 'Upload passport', 'missing', true, 'Required document missing', 'evidence');
  else if (!p.passportVerified) add('passportverify', 0, 'Review passport evidence', 'missing', true, 'Verification pending', 'verified');
  if (!has('english')) add('englishdoc', 0, 'Upload English proficiency evidence', 'missing', true, 'Required document missing', 'evidence');
  else if (!p.englishVerified) add('englishverify', 0, 'Review English proficiency evidence', 'missing', true, 'Verification pending', 'verified');

  // Required fields (optional fields are never evaluated here)
  for (const { key, section, label } of REQUIRED_FIELDS) {
    if (isBlank(p, key)) {
      add(`field-${key}`, section, `Enter ${label}`, 'missing', true, 'Required field missing', 'fields', key);
    } else if (key === 'email' && !isValidEmail(val(p, key))) {
      add(`field-${key}`, section, `Correct ${label}`, 'error', true, 'Invalid format', 'fields', key);
    } else if (key === 'phone' && !isValidPhone(val(p, key))) {
      add(`field-${key}`, section, `Correct ${label}`, 'error', true, 'Invalid format', 'fields', key);
    } else if ((key === 'dob' || key === 'expiry') && !isIsoDate(val(p, key))) {
      add(`field-${key}`, section, `Correct ${label}`, 'error', true, 'Enter a valid date', 'fields', key);
    }
  }

  // Passport validity: missing (orange) / expiring soon (amber) / expired (red)
  const state = passportState(val(p, 'expiry'), ctx);
  if (state === 'expired') {
    add('expired', 3, 'Replace expired passport', 'error', true, 'Passport is no longer valid', 'fields', 'expiry');
  } else if (state === 'expiring') {
    add('renewal', 3, 'Passport renewal', 'warning', false,
      p.renewalFollowUp ? 'Follow-up recorded' : 'Expires within 3 months · renewal needed', null, 'expiry');
  }

  // Discrepancies: stored once, linked to all affected fields
  for (const d of discrepancies) {
    if (d.status !== 'open') continue;
    add(`conflict-${d.id}`, 2, 'Review DOB discrepancy', 'error', true,
      'An education record differs from the verified identity information', 'conflicts', d.fields[0]);
  }

  // Duplicate uploads
  for (const d of duplicateFiles(files)) {
    add(`duplicate-${d.file.category}-${d.file.id}`, 0, 'Review duplicate document', 'error', true,
      `${d.file.name} matches ${d.first.name}`, 'conflicts');
  }

  return out.sort(
    (a, b) => Number(b.blocking) - Number(a.blocking) || Number(b.severity === 'error') - Number(a.severity === 'error'),
  );
}

export interface ConversionContext extends RuleContext {
  /** False while an edit is unsaved or the last save failed. */
  saved: boolean;
  /** True when another agent holds an edit lock on this student. */
  lockedByOther: boolean;
}

export function conversionState(input: RuleInput, ctx: ConversionContext): ConversionState {
  const issues = evaluate(input, ctx);
  const blockers = issues.filter((i) => i.blocking);
  const met = (c: ConversionCheckId) => !blockers.some((i) => i.check === c);
  const checks: ConversionCheck[] = CHECK_ORDER.map((id) => ({
    id,
    label: CHECK_LABELS[id],
    met: id === 'saved' ? ctx.saved : id === 'noEdit' ? !ctx.lockedByOther : met(id),
  }));
  return {
    checks,
    blockers,
    canConvert: !input.student.converted && checks.every((c) => c.met),
  };
}

export const isReady = (input: RuleInput, ctx: RuleContext): boolean =>
  !evaluate(input, ctx).some((i) => i.blocking);

export function hasMissingFields(issues: Issue[]): boolean {
  return issues.some((i) => i.blocking && i.severity === 'missing' && (i.id.startsWith('field-') || i.id === 'passportdoc' || i.id === 'englishdoc'));
}

export function statusOf(input: RuleInput, ctx: RuleContext): StudentStatus {
  if (input.student.converted) return 'Converted';
  const issues = evaluate(input, ctx);
  const blockers = issues.filter((i) => i.blocking);
  if (!blockers.length) return 'Ready to convert';
  if (hasMissingFields(issues)) return 'Missing fields';
  return 'Needs attention';
}

/** Days until the application deadline. Unknown deadlines stay null; they are never estimated. */
export function deadlineDays(student: Pick<Student, 'applicationDeadline'>, ctx: RuleContext): number | null {
  const d = student.applicationDeadline;
  if (!d || !isIsoDate(d)) return null;
  return daysBetween(ctx.today, d);
}

export function sectionCounts(issues: Issue[]): number[] {
  return [0, 1, 2, 3].map((s) => issues.filter((i) => i.section === s).length);
}

/** Identity fields still blank, for passport verification gating. */
export function missingIdentityFields(p: Student): FieldKey[] {
  return (['first', 'last', 'nationality', 'dob', 'gender', 'passport', 'expiry'] as FieldKey[]).filter((k) => isBlank(p, k));
}

export function docTitle(cat: keyof typeof DOCS): string {
  return DOCS[cat].title;
}
