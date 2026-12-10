import { createHash } from 'node:crypto';
import { addDays, addMonths, DocCategory, FIELD_KEYS } from '@pen/rules';
import { Db, resetDb, tx } from './db';
import { NAMES } from './names';
import { syncDiscrepancies, syncIssueHistory } from './service';

const COURSES = ['BSc Computing', 'MBA', 'BSc Nursing', 'MSc Data Science', 'BA Business', 'LLB Law'];

const pdfEscape = (s: string) => s.replace(/[\\()]/g, '\\$&');

/** A tiny valid single-page PDF that says what it is: fictional test evidence. */
export function samplePdf(lines: string[]): Buffer {
  const content = lines.map((l, i) => `BT /F1 14 Tf 60 ${740 - i * 22} Td (${pdfEscape(l)}) Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const TITLES: Record<DocCategory, string> = {
  passport: 'SAMPLE PASSPORT (FICTIONAL TEST EVIDENCE)',
  english: 'SAMPLE ENGLISH TEST RESULT (FICTIONAL TEST EVIDENCE)',
  academic: 'SAMPLE ACADEMIC RECORD (FICTIONAL TEST EVIDENCE)',
  work: 'SAMPLE WORK EXPERIENCE LETTER (FICTIONAL TEST EVIDENCE)',
};
export const SAMPLE_NAMES: Record<DocCategory, string> = {
  passport: 'passport_demo.pdf', english: 'english_test_result_demo.pdf',
  academic: 'academic_record_demo.pdf', work: 'work_experience_demo.pdf',
};

/** Deterministic per student and category, so adding the same sample twice triggers the duplicate rule. */
export function sampleFile(studentId: number, category: DocCategory) {
  const data = samplePdf([TITLES[category], `Student record PEN-${String(studentId).padStart(4, '0')}`, 'Not an official document.']);
  return { name: SAMPLE_NAMES[category], data, hash: createHash('sha256').update(data).digest('hex') };
}

export function seed(db: Db, today: string, count = 80) {
  tx(db, () => {
    resetDb(db);
    const insertFile = db.prepare('INSERT INTO files (student_id, category, name, size, mime, hash, sample, data, created_at) VALUES (?,?,?,?,?,?,?,?,?)');
    for (let i = 0; i < count; i++) {
      const id = i + 1;
      const [first, ...rest] = NAMES[i].split(' ');
      const missing = i % 4 === 1;
      const complete = i % 5 === 2 && !missing;
      const conflict = (i === 0 || i % 9 === 4) && !complete;
      const withBasics = i === 0 || complete;
      const f: Record<string, string> = {};
      for (const k of FIELD_KEYS) f[k] = '';
      Object.assign(f, {
        first, last: rest.join(' '), nationality: 'Bangladeshi', dob: '2005-03-14',
        gender: i % 2 === 0 ? 'Female' : 'Male', city: i === 0 ? 'Chattogram' : 'Dhaka',
        address: i === 0 ? 'House 12, Road 4' : '',
        email: i === 0 ? 'ayesha.siddiqua@example.com' : `student${id}@example.com`,
        phone: withBasics ? `+880 1700 ${String(id).padStart(6, '0')}` : '',
        passport: missing ? '' : `DEMO-${String(id).padStart(4, '0')}`,
        expiry: missing ? '' : '2029-04-21',
        english: withBasics ? 'IELTS' : '', score: withBasics ? '6.5' : '',
        qual: 'HSC', institution: i === 0 || conflict ? 'Example College' : '', completionYear: i === 0 || conflict ? '2023' : '',
        academicResult: i === 0 ? '4.80 / 5.00' : '', work: i === 0 ? 'No experience' : '',
        course: COURSES[i % 6], intake: withBasics ? 'January 2027' : '',
      });
      if (i === 0) f.expiry = addMonths(today, 3);                // amber warning
      if (complete && i % 10 === 7) f.expiry = addDays(today, 70); // ready, with a renewal warning
      if (i === 22) f.expiry = addDays(today, -10);                // expired: red, blocks
      const deadline = f.intake === 'January 2027' ? addDays(today, i === 0 ? 2 : 3 + (i % 22)) : null;
      const passportFile = i === 0 || complete || (!missing && i % 3 === 0);

      const cols = ['id', ...FIELD_KEYS.map((k) => `"${k}"`), 'application_deadline', 'passport_verified', 'english_verified', 'verified_dob'];
      db.prepare(`INSERT INTO students (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(
        id, ...FIELD_KEYS.map((k) => f[k]), deadline, complete || i === 0 ? 1 : 0, complete ? 1 : 0, complete || i === 0 ? f.dob : '',
      );
      const addFile = (cat: DocCategory) => {
        const s = sampleFile(id, cat);
        insertFile.run(id, cat, s.name, s.data.length, 'application/pdf', s.hash, 1, s.data, new Date().toISOString());
      };
      if (passportFile) addFile('passport');
      if (complete) addFile('english');
      if (i === 0 || conflict) {
        const rec = db.prepare('INSERT INTO records (student_id, qualification, institution, year, dob) VALUES (?,?,?,?,?)');
        rec.run(id, 'SSC', 'Example School', '2021', '2005-03-14');
        rec.run(id, 'HSC', 'Example College', '2023', '2005-05-14');
        addFile('academic');
      }
      syncDiscrepancies(db, id);
      syncIssueHistory(db, id, today);
    }
  });
}
