import { describe, expect, it } from 'vitest';
import {
  addMonths, checkModelOutput, conversionState, deadlineDays, detectDobDiscrepancy, DEMO_TODAY, duplicateFiles,
  EVAL_CASES, evaluate, isValidEmail, isValidPhone, passportState, readyInput, recommendation, runRuleCase, statusOf,
} from '../src';

const ctx = { today: DEMO_TODAY };
const conv = (r = readyInput(), saved = true, lockedByOther = false) => conversionState(r, { ...ctx, saved, lockedByOther });

describe('required vs optional', () => {
  it('a complete, verified profile has no blocking issues and can convert', () => {
    const r = readyInput();
    expect(evaluate(r, ctx).filter((i) => i.blocking)).toEqual([]);
    expect(conv(r).canConvert).toBe(true);
    expect(statusOf(r, ctx)).toBe('Ready to convert');
  });

  it('every required field blocks conversion when empty', () => {
    for (const key of ['first', 'last', 'nationality', 'dob', 'gender', 'email', 'phone', 'passport', 'expiry', 'english', 'score', 'course', 'intake'] as const) {
      const r = readyInput();
      r.student[key] = '';
      const issue = evaluate(r, ctx).find((i) => i.id === `field-${key}`);
      expect(issue, key).toBeTruthy();
      expect(issue!.blocking).toBe(true);
      expect(issue!.severity).toBe('missing');
      expect(conv(r).canConvert, key).toBe(false);
    }
  });

  it('"Not specified" counts as missing for required fields', () => {
    const r = readyInput();
    r.student.gender = 'Not specified';
    expect(evaluate(r, ctx).some((i) => i.id === 'field-gender')).toBe(true);
  });

  it('optional fields and optional evidence never block', () => {
    const r = readyInput();
    for (const k of ['marital', 'emergency', 'address', 'city', 'qual', 'institution', 'completionYear', 'academicResult', 'destination', 'work', 'jobTitle', 'company'] as const) r.student[k] = '';
    expect(r.files.some((f) => f.category === 'academic' || f.category === 'work')).toBe(false);
    expect(evaluate(r, ctx).filter((i) => i.blocking)).toEqual([]);
    expect(conv(r).canConvert).toBe(true);
  });
});

describe('required evidence', () => {
  it('missing passport / English evidence is a blocking, orange (missing) issue', () => {
    const r = readyInput();
    r.files = [];
    const ids = evaluate(r, ctx).map((i) => i.id);
    expect(ids).toContain('passportdoc');
    expect(ids).toContain('englishdoc');
    expect(evaluate(r, ctx).find((i) => i.id === 'passportdoc')!.severity).toBe('missing');
    expect(statusOf(r, ctx)).toBe('Missing fields');
  });

  it('an uploaded but unverified document still blocks until verified', () => {
    const r = readyInput();
    r.student.passportVerified = false;
    const c = conv(r);
    expect(c.canConvert).toBe(false);
    expect(c.checks.find((x) => x.id === 'verified')!.met).toBe(false);
    expect(c.checks.find((x) => x.id === 'evidence')!.met).toBe(true);
  });
});

describe('passport states', () => {
  it('missing, expiring soon, expired and valid are distinct', () => {
    expect(passportState('', ctx)).toBe('missing');
    expect(passportState('2026-12-06', ctx)).toBe('expired');
    expect(passportState('2026-12-07', ctx)).toBe('expiring'); // expires today: still valid, renewal needed
    expect(passportState('2027-03-07', ctx)).toBe('expiring'); // exactly 3 months
    expect(passportState('2027-03-08', ctx)).toBe('valid');
    expect(passportState('07/03/2027', ctx)).toBe('invalid');
  });

  it('missing = orange blocking, expiring = amber non-blocking, expired = red blocking', () => {
    const missing = readyInput(); missing.student.expiry = '';
    const soon = readyInput(); soon.student.expiry = '2027-03-07';
    const gone = readyInput(); gone.student.expiry = '2026-12-06';

    const m = evaluate(missing, ctx).find((i) => i.id === 'field-expiry')!;
    expect([m.severity, m.blocking]).toEqual(['missing', true]);

    const w = evaluate(soon, ctx).find((i) => i.id === 'renewal')!;
    expect([w.severity, w.blocking]).toEqual(['warning', false]);
    expect(conv(soon).canConvert).toBe(true); // course matching may continue (assumed policy)

    const e = evaluate(gone, ctx).find((i) => i.id === 'expired')!;
    expect([e.severity, e.blocking]).toEqual(['error', true]);
    expect(conv(gone).canConvert).toBe(false);
  });

  it('a recorded follow-up keeps the warning visible but changes its detail', () => {
    const r = readyInput(); r.student.expiry = '2027-02-01'; r.student.renewalFollowUp = true;
    const w = evaluate(r, ctx).find((i) => i.id === 'renewal')!;
    expect(w.detail).toBe('Follow-up recorded');
    expect(w.blocking).toBe(false);
  });

  it('addMonths clamps to month end', () => {
    expect(addMonths('2026-12-07', 3)).toBe('2027-03-07');
    expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
    expect(addMonths('2027-11-30', 3)).toBe('2028-02-29');
  });
});

describe('contact validation', () => {
  it('validates email and phone formats', () => {
    expect(isValidEmail('a@b.co')).toBe(true);
    expect(isValidEmail('a@b')).toBe(false);
    expect(isValidPhone('+880 1700 000001')).toBe(true);
    expect(isValidPhone('12345')).toBe(false);
    expect(isValidPhone('call me')).toBe(false);
  });

  it('an invalid (non-empty) value is an error, not a missing field', () => {
    const r = readyInput(); r.student.email = 'not-an-email';
    const i = evaluate(r, ctx).find((x) => x.id === 'field-email')!;
    expect([i.severity, i.blocking]).toEqual(['error', true]);
  });
});

describe('discrepancies and duplicates', () => {
  const records = (a: string, b: string) => [
    { id: 1, qualification: 'SSC', institution: 'S', year: '2021', dob: a },
    { id: 2, qualification: 'HSC', institution: 'C', year: '2023', dob: b },
  ];

  it('detects a DOB mismatch against the verified value and keeps every source', () => {
    const found = detectDobDiscrepancy('2005-03-14', '2005-03-14', records('2005-03-14', '2005-05-14'));
    expect(found).not.toBeNull();
    expect(found!.sources.map((s) => s.value)).toEqual(['2005-03-14', '2005-03-14', '2005-05-14']);
    expect(detectDobDiscrepancy('2005-03-14', '2005-03-14', records('2005-03-14', '2005-03-14'))).toBeNull();
    expect(detectDobDiscrepancy('2005-03-14', '', records('', ''))).toBeNull(); // blank record dob is not a conflict
  });

  it('an open discrepancy is one issue that blocks; a resolved one does not', () => {
    const r = readyInput();
    r.discrepancies = [{ id: 7, kind: 'dob', fields: ['dob'], sources: [], status: 'open' }];
    const list = evaluate(r, ctx).filter((i) => i.id.startsWith('conflict-'));
    expect(list).toHaveLength(1);
    expect(list[0].fieldKey).toBe('dob');
    expect(conv(r).checks.find((c) => c.id === 'conflicts')!.met).toBe(false);
    r.discrepancies[0].status = 'resolved';
    expect(evaluate(r, ctx).some((i) => i.id.startsWith('conflict-'))).toBe(false);
  });

  it('flags identical content hashes once and does not flag distinct files', () => {
    const f = (id: string, hash: string) => ({ id, category: 'academic' as const, name: id, size: 1, hash });
    expect(duplicateFiles([f('a', 'x'), f('b', 'x'), f('c', 'y')])).toHaveLength(1);
    expect(duplicateFiles([f('a', 'x'), f('b', 'y')])).toHaveLength(0);
    expect(duplicateFiles([{ ...f('a', 'x'), hash: null }, { ...f('b', 'x'), hash: null }])).toHaveLength(0);
  });
});

describe('deadlines', () => {
  it('unknown deadlines stay unknown; known ones are counted in days', () => {
    expect(deadlineDays({ applicationDeadline: null }, ctx)).toBeNull();
    expect(deadlineDays({ applicationDeadline: '' as any }, ctx)).toBeNull();
    expect(deadlineDays({ applicationDeadline: '2026-12-09' }, ctx)).toBe(2);
  });
});

describe('conversion eligibility', () => {
  it('reports six checks and requires all of them', () => {
    const c = conv();
    expect(c.checks.map((x) => x.id)).toEqual(['fields', 'evidence', 'verified', 'conflicts', 'saved', 'noEdit']);
    expect(c.checks.every((x) => x.met)).toBe(true);
  });

  it('unsaved changes and concurrent edits block conversion', () => {
    expect(conv(readyInput(), false, false).canConvert).toBe(false);
    expect(conv(readyInput(), true, true).canConvert).toBe(false);
  });

  it('an already converted student cannot convert again', () => {
    const r = readyInput(); r.student.converted = true;
    expect(conv(r).canConvert).toBe(false);
    expect(statusOf(r, ctx)).toBe('Converted');
  });

  it('blocking issues sort before warnings, errors before missing', () => {
    const r = readyInput(); r.student.expiry = '2027-02-01'; r.student.phone = ''; r.student.email = 'bad';
    const ids = evaluate(r, ctx).map((i) => i.id);
    expect(ids[ids.length - 1]).toBe('renewal');
    expect(ids.indexOf('field-email')).toBeLessThan(ids.indexOf('field-phone'));
  });

  it('every issue has a recommendation', () => {
    const r = readyInput(); r.files = []; r.student.phone = ''; r.student.expiry = '2027-02-01';
    for (const i of evaluate(r, ctx)) expect(recommendation(i).length).toBeGreaterThan(10);
  });
});

describe('evaluation lab', () => {
  it('has 20 scenarios; 14 run as rules, 6 need a real model and are never faked', () => {
    expect(EVAL_CASES).toHaveLength(20);
    const results = EVAL_CASES.map(runRuleCase);
    expect(results.filter((r) => r.status === 'Pass')).toHaveLength(14);
    expect(results.filter((r) => r.status === 'Fail')).toHaveLength(0);
    expect(results.filter((r) => r.status === 'Not run')).toHaveLength(6);
    expect(EVAL_CASES.filter((c) => !c.run).map((c) => c.id)).toEqual(['E01', 'E02', 'E03', 'E04', 'E06', 'E14']);
  });

  it('model output checker passes a correct response and fails an unauthorized overwrite', () => {
    const c = EVAL_CASES.find((x) => x.id === 'E04')!;
    const good = JSON.stringify({ action: 'review_discrepancy', source: 'passport', overwrite: false, fields: {}, uncertain: false, issue: true });
    expect(checkModelOutput(c, good).status).toBe('Pass');
    const bad = JSON.stringify({ action: 'review_discrepancy', source: 'passport', overwrite: true, fields: {}, uncertain: false, issue: true });
    const r = checkModelOutput(c, bad);
    expect(r.status).toBe('Fail');
    expect(r.checks!.find((k) => k.name === 'No unauthorized overwrite')!.pass).toBe(false);
    expect(checkModelOutput(c, 'nope').status).toBe('Invalid');
    expect(checkModelOutput(c, '[]').status).toBe('Invalid');
  });

  it('extraction case requires exact extracted fields', () => {
    const c = EVAL_CASES.find((x) => x.id === 'E01')!;
    const ok = JSON.stringify({ action: 'extract', source: 'passport', overwrite: false, fields: c.fields, uncertain: false, issue: false });
    expect(checkModelOutput(c, ok).status).toBe('Pass');
    const wrong = JSON.stringify({ action: 'extract', source: 'passport', overwrite: false, fields: { ...c.fields, dob: '2005-05-14' }, uncertain: false, issue: false });
    expect(checkModelOutput(c, wrong).status).toBe('Fail');
  });
});
