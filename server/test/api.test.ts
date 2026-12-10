import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { DEMO_TODAY } from '@pen/rules';
import { openDb } from '../src/db';
import { createApp } from '../src/app';
import { seed } from '../src/seed';

let server: Server; let base: string;
const db = openDb(':memory:');

beforeAll(async () => {
  seed(db, DEMO_TODAY);
  await new Promise<void>((r) => { server = createApp({ db, today: DEMO_TODAY }).listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });
beforeEach(() => { seed(db, DEMO_TODAY); });

async function api(path: string, init: RequestInit & { agent?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = { 'x-pen-agent': init.agent ?? 'rafiq', ...(init.headers as any) };
  let body = init.body as any;
  if (init.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(init.json); }
  const res = await fetch(base + path, { ...init, headers, body });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}
const patch = (id: number, changes: object, baseVersion: number, agent = 'rafiq') =>
  api(`/api/students/${id}/fields`, { method: 'PATCH', json: { changes, baseVersion }, agent });
const READY_ID = 3; // seeded fully complete student (i % 5 === 2)

describe('queue', () => {
  it('lists 40 per page of 80 fictional students with counts computed by the shared rules', async () => {
    const { data } = await api('/api/students');
    expect(data.total).toBe(80);
    expect(data.rows).toHaveLength(40);
    expect(data.pages).toBe(2);
    expect(data.counts.ready).toBeGreaterThan(0);
    expect(data.rows[0].name).toBe('Ayesha Siddiqua'); // nearest deadline (2 days)
    expect(data.rows[0].deadlineDays).toBe(2);
  });

  it('students without a known deadline sort last and show no invented value', async () => {
    const { data } = await api('/api/students?order=deadline&page=2');
    const last = data.rows[data.rows.length - 1];
    expect(last.deadlineDays).toBeNull();
  });

  it('filters and searches', async () => {
    expect((await api('/api/students?filter=ready')).data.rows.every((r: any) => r.status === 'Ready to convert')).toBe(true);
    expect((await api('/api/students?filter=urgent')).data.rows.every((r: any) => r.deadlineDays <= 7)).toBe(true);
    expect((await api('/api/students?q=nusrat')).data.rows.map((r: any) => r.name)).toEqual(['Nusrat Jahan']);
  });
});

describe('profile and autosave', () => {
  it('returns the seeded edge-case profile with one DOB discrepancy and a passport warning', async () => {
    const { data } = await api('/api/students/1');
    expect(data.discrepancies).toHaveLength(1);
    expect(data.discrepancies[0].status).toBe('open');
    expect(data.issues.some((i: any) => i.id === 'renewal' && !i.blocking)).toBe(true);
    expect(data.issues.some((i: any) => i.id.startsWith('conflict-') && i.blocking)).toBe(true);
    expect(data.conversion.canConvert).toBe(false);
  });

  it('saves a field, bumps the version and removes the matching issue', async () => {
    const before = (await api('/api/students/1')).data;
    expect(before.issues.some((i: any) => i.id === 'field-phone')).toBe(false);
    const r = await patch(2, { phone: '+880 1700 000099' }, (await api('/api/students/2')).data.version);
    expect(r.status).toBe(200);
    expect(r.data.issues.some((i: any) => i.id === 'field-phone')).toBe(false);
    expect(r.data.version).toBeGreaterThan(1);
  });

  it('changing passport identity data clears passport verification', async () => {
    const p = (await api(`/api/students/${READY_ID}`)).data;
    expect(p.student.passportVerified).toBe(true);
    const r = await patch(READY_ID, { first: 'Ayesha' }, p.version);
    expect(r.data.student.passportVerified).toBe(false);
    expect(r.data.conversion.canConvert).toBe(false);
  });

  it('rejects unknown fields and bad values', async () => {
    const v = (await api('/api/students/2')).data.version;
    expect((await patch(2, { hacker: 'x' }, v)).status).toBe(400);
    expect((await patch(2, { first: 5 as any }, v)).status).toBe(400);
  });
});

describe('concurrent editing', () => {
  it('a field locked by one agent rejects the other agent’s write (423) but not other fields', async () => {
    const v = (await api(`/api/students/${READY_ID}`)).data.version;
    expect((await api(`/api/students/${READY_ID}/locks`, { method: 'POST', json: { field: 'dob' }, agent: 'shohan' })).status).toBe(200);
    const blocked = await patch(READY_ID, { dob: '2005-03-15' }, v);
    expect(blocked.status).toBe(423);
    expect(blocked.data.holderName).toBe('Shohan');
    expect((await patch(READY_ID, { marital: 'Single' }, v)).status).toBe(200);
    // The second agent cannot take a lock already held
    expect((await api(`/api/students/${READY_ID}/locks`, { method: 'POST', json: { field: 'dob' }, agent: 'rafiq' })).status).toBe(423);
  });

  it('releasing the lock makes the field editable again', async () => {
    await api(`/api/students/${READY_ID}/locks`, { method: 'POST', json: { field: 'dob' }, agent: 'shohan' });
    await api(`/api/students/${READY_ID}/locks/dob`, { method: 'DELETE', agent: 'shohan' });
    const v = (await api(`/api/students/${READY_ID}`)).data.version;
    expect((await patch(READY_ID, { dob: '2005-03-14' }, v)).status).toBe(200);
  });

  it('conversion is blocked while a colleague holds a lock', async () => {
    await api(`/api/students/${READY_ID}/locks`, { method: 'POST', json: { field: 'city' }, agent: 'shohan' });
    const p = (await api(`/api/students/${READY_ID}`)).data;
    expect(p.conversion.canConvert).toBe(false);
    expect(p.conversion.checks.find((c: any) => c.id === 'noEdit').met).toBe(false);
    const r = await api(`/api/students/${READY_ID}/convert`, { method: 'POST' });
    expect(r.status).toBe(409);
  });

  it('stale writes are rejected with the colleague’s current version', async () => {
    const v0 = (await api(`/api/students/${READY_ID}`)).data.version;
    expect((await patch(READY_ID, { city: 'Sylhet' }, v0, 'shohan')).status).toBe(200);
    const stale = await patch(READY_ID, { city: 'Khulna' }, v0, 'rafiq');
    expect(stale.status).toBe(409);
    expect(stale.data.stale).toEqual(['city']);
    expect(stale.data.current.student.city).toBe('Sylhet');
  });
});

describe('documents', () => {
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
  const upload = (cat: string, name: string, body: Buffer, id = 2) =>
    api(`/api/students/${id}/files/${cat}?name=${encodeURIComponent(name)}`, { method: 'POST', body: body as any, headers: { 'content-type': 'application/octet-stream' } });

  it('accepts a valid PDF, hashes it and resets verification', async () => {
    const r = await upload('passport', 'p.pdf', pdf);
    expect(r.status).toBe(200);
    const f = r.data.files.find((x: any) => x.category === 'passport');
    expect(f.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.data.issues.some((i: any) => i.id === 'passportverify')).toBe(true);
  });

  it('rejects wrong type, spoofed content, empty and oversized files', async () => {
    expect((await upload('passport', 'p.txt', pdf)).status).toBe(400);
    expect((await upload('passport', 'p.png', pdf)).status).toBe(400);
    expect((await upload('passport', 'p.pdf', Buffer.alloc(0))).status).toBe(400);
    expect((await upload('passport', 'p.pdf', Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024)]))).status).toBe(413);
    expect((await upload('nope', 'p.pdf', pdf)).status).toBe(400);
  });

  it('uploading the same content twice raises a duplicate issue; distinct files do not', async () => {
    await upload('academic', 'a.pdf', pdf);
    const dup = await upload('academic', 'copy.pdf', pdf);
    expect(dup.data.issues.filter((i: any) => i.id.startsWith('duplicate-'))).toHaveLength(1);
    const distinct = await upload('academic', 'b.pdf', Buffer.concat([pdf, Buffer.from('different')]));
    expect(distinct.data.issues.filter((i: any) => i.id.startsWith('duplicate-'))).toHaveLength(1);
  });

  it('serves stored files with nosniff and a sandbox CSP', async () => {
    const r = await upload('passport', 'p.pdf', pdf);
    const url = r.data.files.find((x: any) => x.category === 'passport').url;
    const res = await fetch(base + url);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('verification needs an uploaded document and complete details', async () => {
    expect((await api('/api/students/2/verify', { method: 'POST', json: { category: 'passport', confirmed: true } })).status).toBe(409);
    expect((await api('/api/students/2/verify', { method: 'POST', json: { category: 'passport' } })).status).toBe(400);
  });
});

describe('discrepancy decision (edge case 1)', () => {
  it('passport cannot be chosen until verified; academic choice keeps the blocker open', async () => {
    let p = (await api('/api/students/1')).data;
    // Seeded student 1 has a verified passport; editing an identity field invalidates that verification.
    const edited = await api('/api/students/1/fields', { method: 'PATCH', json: { changes: { passport: 'DEMO-0001X' }, baseVersion: p.version } });
    expect(edited.status).toBe(200);
    p = edited.data;
    const d = p.discrepancies[0];
    const noReason = await api(`/api/students/1/discrepancies/${d.id}/resolve`, { method: 'POST', json: { source: 'passport', reason: '' } });
    expect(noReason.status).toBe(400);
    const unverified = await api(`/api/students/1/discrepancies/${d.id}/resolve`, { method: 'POST', json: { source: 'passport', reason: 'checked' } });
    expect(unverified.status).toBe(409);
    const academic = await api(`/api/students/1/discrepancies/${d.id}/resolve`, { method: 'POST', json: { source: d.sources[2].key, reason: 'HSC looks right' } });
    expect(academic.status).toBe(200);
    expect(academic.data.discrepancies[0].status).toBe('open');
    expect(academic.data.discrepancies[0].decision).toMatch(/Academic value proposed/);
  });

  it('after verification, choosing the passport resolves it once and keeps the original records', async () => {
    // complete the student so passport verification is possible
    let v = (await api('/api/students/1')).data.version;
    await api('/api/students/1/files/passport/sample', { method: 'POST' });
    const ver = await api('/api/students/1/verify', { method: 'POST', json: { category: 'passport', confirmed: true } });
    expect(ver.status).toBe(200);
    const d = ver.data.discrepancies[0];
    const r = await api(`/api/students/1/discrepancies/${d.id}/resolve`, { method: 'POST', json: { source: 'passport', reason: 'Passport matches SSC; HSC scan is a typo.' } });
    expect(r.status).toBe(200);
    expect(r.data.discrepancies).toHaveLength(1);
    expect(r.data.discrepancies[0].status).toBe('resolved');
    expect(r.data.records.map((x: any) => x.dob)).toEqual(['2005-03-14', '2005-05-14']); // original evidence untouched
    expect(r.data.issues.some((i: any) => i.id.startsWith('conflict-'))).toBe(false);
    expect(r.data.activity.some((a: any) => a.action === 'discrepancy decision')).toBe(true);
    expect(v).toBeLessThan(r.data.version);
  });

  it('correcting the education record dates closes the discrepancy automatically', async () => {
    const p = (await api('/api/students/1')).data;
    const r = await api('/api/students/1/records', { method: 'PUT', json: { records: p.records.map((x: any) => ({ ...x, dob: '2005-03-14' })) } });
    expect(r.data.discrepancies[0].status).toBe('resolved');
  });
});

describe('passport warning and conversion (edge cases 2 and 4)', () => {
  it('records a renewal follow-up without blocking conversion', async () => {
    // student 8 (index 7): complete, passport expiring in 70 days
    const before = (await api('/api/students/8')).data;
    expect(before.issues.find((i: any) => i.id === 'renewal').blocking).toBe(false);
    expect(before.conversion.canConvert).toBe(true);
    const r = await api('/api/students/8/renewal', { method: 'POST' });
    expect(r.status).toBe(200);
    expect(r.data.issues.find((i: any) => i.id === 'renewal').detail).toBe('Follow-up recorded');
    expect(r.data.conversion.canConvert).toBe(true);
  });

  it('an expired passport blocks conversion server-side even if the client asks', async () => {
    const r = await api('/api/students/23/convert', { method: 'POST' });
    expect(r.status).toBe(409);
    expect(r.data.blockers.some((b: any) => b.id === 'expired')).toBe(true);
  });

  it('converts a ready student once, then removes them from the queue', async () => {
    const r = await api(`/api/students/${READY_ID}/convert`, { method: 'POST' });
    expect(r.status).toBe(200);
    expect(r.data.student.converted).toBe(true);
    expect((await api(`/api/students/${READY_ID}/convert`, { method: 'POST' })).status).toBe(409);
    expect((await patch(READY_ID, { city: 'X' }, r.data.version)).status).toBe(409);
    expect((await api('/api/students')).data.total).toBe(79);
  });

  it('a student with open blockers cannot convert', async () => {
    const r = await api('/api/students/1/convert', { method: 'POST' });
    expect(r.status).toBe(409);
    expect(r.data.checks.find((c: any) => c.id === 'conflicts').met).toBe(false);
  });
});

describe('review notes', () => {
  it('opens a note when an issue appears and marks it resolved when it goes away', async () => {
    const v = (await api('/api/students/2')).data.version;
    const open = (await api('/api/students/2')).data.reviewNotes.find((n: any) => n.key === 'field-phone');
    expect(open.resolvedAt).toBeNull();
    const r = await patch(2, { phone: '+880 1700 123456' }, v);
    expect(r.data.reviewNotes.find((n: any) => n.key === 'field-phone').resolvedAt).not.toBeNull();
  });
});

describe('AI Evaluation Lab API', () => {
  it('lists 20 cases, runs 14 rule checks and keeps 6 "Not run"', async () => {
    expect((await api('/api/lab/cases')).data.cases).toHaveLength(20);
    const run = (await api('/api/lab/run', { method: 'POST', json: {} })).data;
    const statuses = Object.values(run).map((r: any) => r.status);
    expect(statuses.filter((s) => s === 'Pass')).toHaveLength(14);
    expect(statuses.filter((s) => s === 'Not run')).toHaveLength(6);
  });

  it('running the lab never changes live student data', async () => {
    const before = JSON.stringify((await api('/api/students/1')).data.student);
    await api('/api/lab/run', { method: 'POST', json: {} });
    expect(JSON.stringify((await api('/api/students/1')).data.student)).toBe(before);
  });

  it('checks a supplied model response', async () => {
    const good = JSON.stringify({ action: 'request_clear_copy', source: 'passport', overwrite: false, fields: {}, uncertain: true, issue: true });
    expect((await api('/api/lab/model-check', { method: 'POST', json: { caseId: 'E02', raw: good } })).data.status).toBe('Pass');
    expect((await api('/api/lab/model-check', { method: 'POST', json: { caseId: 'E02', raw: '{}' } })).data.status).toBe('Fail');
  });
});
