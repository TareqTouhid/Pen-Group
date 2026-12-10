import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, Discrepancy, FileInfo, Issue, Profile as P, Rec } from './api';
import { fmtDate, fmtSize, Modal } from './ui';

type SaveState = 'saved' | 'saving' | 'failed';
type Dlg = null | { k: 'dob' } | { k: 'notes' } | { k: 'review' } | { k: 'convert' } | { k: 'dup'; fileId: number };

const SECTIONS = ['Documents', 'Personal & contact', 'Education & experience', 'Passport'];
const DOCS: Record<string, { title: string; required: boolean }> = {
  passport: { title: 'Passport', required: true },
  english: { title: 'English proficiency evidence', required: true },
  academic: { title: 'Academic documents', required: false },
  work: { title: 'Work experience evidence', required: false },
};
const CITIES = ['Dhaka', 'Chattogram', 'Sylhet', 'Rajshahi', 'Khulna', 'Barishal', 'Rangpur', 'Mymensingh', 'Cumilla', 'Gazipur', 'Narayanganj', 'Bogura', 'Cox’s Bazar', 'Jashore', 'Other'];
const COURSES = ['BSc Computing', 'MBA', 'BSc Nursing', 'MSc Data Science', 'BA Business', 'LLB Law'];
const NATIONALITIES = ['Bangladeshi', 'Indian', 'Pakistani', 'Nepalese', 'Sri Lankan', 'British', 'Canadian', 'Australian', 'Other'];
const IDENTITY = ['first', 'last', 'nationality', 'dob', 'gender', 'passport', 'expiry'];

const colorOf = (i: Issue) => (i.severity === 'error' ? 'red' : 'orange');
const symbol = (i: Issue) => (i.severity === 'error' ? '⊗' : i.blocking ? '○' : '⚠');
const issueTitle = (i: Issue) => (i.id.startsWith('conflict-') ? 'DOB discrepancy' : i.id === 'renewal' ? 'Passport renewal' : i.id.startsWith('duplicate-') ? 'Duplicate document' : i.title);

const ICONS: Record<string, string> = {
  upload: '<path d="M3 1h6l4 4v10H3zM9 1v4h4M8 13V6M5.5 8.5 8 6l2.5 2.5"/>',
  replace: '<path d="M13 6A5 5 0 0 0 4 3L2 5m0-4v4h4M3 10a5 5 0 0 0 9 3l2-2m0 4v-4h-4"/>',
  remove: '<path d="M3 4h10M6 4V2h4v2M4 4l1 10h6l1-10M7 6v6m2-6v6"/>',
  file: '<path d="M3 1h6l4 4v10H3zM9 1v4h4M5 8h6M5 11h6"/>',
};
const Icon = ({ k }: { k: string }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICONS[k] }} />
);

/** Illustrative thumbnail for synthetic sample documents. Static markup, no user content. */
function SamplePreview({ cat }: { cat: string }) {
  const tag = cat === 'passport' ? 'Passport' : cat === 'english' ? 'English test' : cat === 'work' ? 'Work letter' : 'Academic record';
  const accent = cat === 'english' ? '#a56a00' : '#244a55';
  const extra = cat === 'passport' ? '<rect x="236" y="40" width="50" height="58" fill="#dbe7f0"/><circle cx="261" cy="58" r="10" fill="#91a7bd"/><path d="M244 92q17-28 34 0" fill="#91a7bd"/>'
    : cat === 'english' ? '<rect x="230" y="50" width="54" height="38" fill="#fcf4d6" stroke="#f1c21b"/><rect x="238" y="60" width="38" height="4" fill="#a56a00"/><rect x="238" y="70" width="28" height="4" fill="#c6a24f"/>'
    : '<rect x="224" y="48" width="62" height="42" fill="#edf5ff" stroke="#a6c8ff"/><path d="M232 82h46M232 74h46M232 66h46" stroke="#5b84c6" stroke-width="3"/>';
  const svg = `<rect width="320" height="150" fill="#ffffff"/><rect x="12" y="14" width="48" height="104" fill="#eef1f4"/><rect x="72" y="14" width="236" height="104" fill="#ffffff"/><rect x="72" y="14" width="236" height="16" fill="#f8f8f8"/><text x="16" y="27" font-size="12" font-weight="600" fill="#525252">${tag}</text><rect x="88" y="40" width="148" height="6" fill="#262626" opacity=".85"/><rect x="88" y="55" width="196" height="4" fill="#c6c6c6"/><rect x="88" y="65" width="178" height="4" fill="#d9d9d9"/><rect x="88" y="75" width="188" height="4" fill="#d9d9d9"/><rect x="88" y="90" width="132" height="24" fill="#f4f4f4" stroke="#e0e0e0"/>${extra}<rect x="72" y="124" width="236" height="10" fill="${accent}" opacity=".08"/>`;
  return <svg className="paperwide" viewBox="0 0 320 150" preserveAspectRatio="xMinYMin slice" role="img" aria-label={`Illustrative ${tag.toLowerCase()} thumbnail`} dangerouslySetInnerHTML={{ __html: svg }} />;
}

function FilePreview({ f }: { f: FileInfo }) {
  if (f.sample) return <div className="file-preview-inner"><SamplePreview cat={f.category} /></div>;
  if (/\.(png|jpe?g)$/i.test(f.name)) return <div className="file-preview-inner"><img src={f.url} alt={`Preview of ${f.name}`} /></div>;
  return (
    <div className="file-preview-inner">
      <object data={`${f.url}#page=1&toolbar=0&navpanes=0&scrollbar=0&view=FitH`} type="application/pdf" aria-label="PDF preview">
        <div className="file-fallback"><Icon k="file" />PDF document</div>
      </object>
    </div>
  );
}

export function visibleSectionIndex(bounds: { id: number; top: number; bottom: number }[], top: number, bottom: number, preferred: number | null = null) {
  const tol = 2;
  const full = bounds.filter((r) => r.top >= top - tol && r.bottom <= bottom + tol);
  if (full.length) return (full.find((r) => r.id === preferred) ?? full[full.length - 1]).id;
  const tall = bounds.filter((r) => r.bottom - r.top > bottom - top + tol && r.top <= top + tol && r.bottom >= bottom - tol);
  return tall.length ? tall[0].id : null;
}

export function Profile({ id }: { id: number }) {
  const [p, setP] = useState<P | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [save, setSave] = useState<SaveState>('saved');
  const [note, setNote] = useState<{ text: string; kind: 'warning' | 'error' } | null>(null);
  const [live, setLive] = useState('');
  const [dlg, setDlg] = useState<Dlg>(null);
  const [section, setSection] = useState<number | null>(0);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [docErrors, setDocErrors] = useState<Record<string, string>>({});
  const draftRef = useRef(draft); draftRef.current = draft;
  const pRef = useRef(p); pRef.current = p;
  const timer = useRef<number | undefined>(undefined);
  const inflight = useRef(false);
  const lockTimer = useRef<number | undefined>(undefined);

  const fail = (e: unknown) => setNote({ kind: 'error', text: (e as Error).message });
  const load = useCallback(() => api.get<P>(`/api/students/${id}`).then(setP).catch(fail), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (!Object.keys(draftRef.current).length && !inflight.current) load(); }, 2500);
    return () => clearInterval(t);
  }, [load]);

  // ---- autosave (450 ms debounce; server rejects stale writes and locked fields)
  const flush = useCallback(async () => {
    const changes = draftRef.current;
    if (!Object.keys(changes).length || !pRef.current || inflight.current) return;
    inflight.current = true; setSave('saving');
    try {
      const next = await api.patch<P>(`/api/students/${id}/fields`, { changes, baseVersion: pRef.current.version });
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k, v]) => changes[k] !== v)));
      setP(next); setSave('saved'); setNote(null); setLive('Changes saved');
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 409) {
        const stale: string[] = err.body.stale ?? [];
        setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !stale.includes(k))));
        setP(err.body.current); setSave('saved');
        setNote({ kind: 'warning', text: `A colleague changed ${stale.join(', ')} while you were editing. Their saved value is shown; your edit was not applied.` });
      } else if (err.status === 423) {
        const f: string = err.body.field;
        setDraft((d) => { const n = { ...d }; delete n[f]; return n; });
        setSave('saved'); setNote({ kind: 'warning', text: err.message }); load();
      } else { setSave('failed'); setLive('Changes could not be saved. Retry.'); }
    } finally {
      inflight.current = false;
      if (Object.keys(draftRef.current).length && timer.current === undefined) timer.current = window.setTimeout(() => { timer.current = undefined; flush(); }, 450);
    }
  }, [id, load]);

  const edit = (k: string, v: string) => {
    setDraft((d) => ({ ...d, [k]: v })); setSave('saving');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { timer.current = undefined; flush(); }, 450);
  };
  const onFocus = (k: string) => {
    api.post(`/api/students/${id}/locks`, { field: k }).catch(() => {});
    window.clearInterval(lockTimer.current);
    lockTimer.current = window.setInterval(() => api.post(`/api/students/${id}/locks`, { field: k }).catch(() => {}), 10000);
  };
  const onBlur = (k: string) => {
    window.clearInterval(lockTimer.current);
    flush();
    api.del(`/api/students/${id}/locks/${k}`).catch(() => {});
  };
  useEffect(() => () => window.clearInterval(lockTimer.current), []);

  const run = async (fn: () => Promise<P>) => { try { setP(await fn()); setNote(null); } catch (e) { fail(e); } };

  // ---- scrollspy against the unobstructed viewport
  const sync = useCallback((preferred: number | null = null) => {
    const shell = document.querySelector('.shell'), footer = document.querySelector('.bottom');
    const top = Math.max(0, shell?.getBoundingClientRect().bottom || 0);
    const bottom = Math.min(window.innerHeight, footer?.getBoundingClientRect().top ?? window.innerHeight);
    const bounds = [0, 1, 2, 3].map((i) => { const el = document.getElementById('section-' + i); if (!el) return null; const r = el.getBoundingClientRect(); return { id: i, top: r.top, bottom: r.bottom }; }).filter(Boolean) as { id: number; top: number; bottom: number }[];
    setSection(visibleSectionIndex(bounds, top, bottom, preferred));
  }, []);
  useEffect(() => {
    const f = () => sync();
    window.addEventListener('scroll', f, { passive: true }); window.addEventListener('resize', f, { passive: true });
    return () => { window.removeEventListener('scroll', f); window.removeEventListener('resize', f); };
  }, [sync]);

  const goto = (i: number, focus?: string) => {
    document.getElementById('section-' + i)?.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior });
    if (focus) {
      const f = document.getElementById('field-' + focus);
      if (f) { f.classList.add('flash'); f.scrollIntoView({ block: 'center' }); (f.querySelector('input,select,textarea') as HTMLElement | null)?.focus({ preventScroll: true }); }
    }
    sync(i);
  };

  if (!p) return <main className="wrap">{note ? <p role="alert">{note.text}</p> : <p className="muted">Loading…</p>}</main>;

  const stu = p.student;
  const converted = !!stu.converted;
  const val = (k: string) => draft[k] ?? String(stu[k] ?? '');
  const issuesAll = p.issues;
  const others = p.locks.filter((l) => !l.mine);
  const pending = Object.keys(draft).length > 0 || save !== 'saved';
  const checksOk = p.conversion.checks.every((c) => (c.id === 'saved' || c.id === 'noEdit' ? true : c.met));
  const canConvert = !converted && checksOk && !pending && others.length === 0;
  const nonBlocking = issuesAll.filter((i) => !i.blocking);
  const openDob = p.discrepancies.find((d) => d.kind === 'dob' && d.status === 'open');
  const decided = p.discrepancies.filter((d) => d.status === 'resolved' || d.decision);

  // ---- tasks (click an issue)
  const task = (i: Issue) => {
    setDlg(null);
    if (i.fieldKey && !['expired', 'renewal'].includes(i.id) && !i.id.startsWith('conflict-')) return goto(i.section, i.fieldKey);
    goto(i.section);
    if (i.id.startsWith('duplicate-')) return setDlg({ k: 'dup', fileId: Number(i.id.split('-').pop()) });
    if (i.id.startsWith('conflict-')) return setDlg({ k: 'dob' });
    if (i.id === 'passportverify' || i.id === 'englishverify') return setReviewing(i.id === 'passportverify' ? 'passport' : 'english');
    if (i.id === 'passportdoc' || i.id === 'englishdoc') return (document.querySelector(`#doc-${i.id === 'passportdoc' ? 'passport' : 'english'} .upload-tile`) as HTMLElement | null)?.focus({ preventScroll: true });
    if (i.id === 'expired' || i.id === 'renewal') return goto(3, 'expiry');
  };

  // ---- fields
  const field = (k: string, label: string, o: { required?: boolean; type?: string; options?: string[]; list?: string; placeholder?: string; disabled?: boolean } = {}): ReactNode => {
    const v = val(k);
    const lock = p.locks.find((l) => l.field === k && !l.mine);
    const iss = issuesAll.filter((i) => i.fieldKey === k);
    const conflict = iss.find((i) => i.id.startsWith('conflict-'));
    const expired = iss.find((i) => i.id === 'expired');
    const renewal = iss.find((i) => i.id === 'renewal');
    const invalid = iss.find((i) => i.id === `field-${k}` && i.severity === 'error');
    const missing = iss.find((i) => i.id === `field-${k}` && i.severity === 'missing');
    const cls = conflict || expired || invalid ? 'error' : renewal ? 'warning' : missing ? 'missing' : '';
    const help = lock ? `${lock.agentName} is editing this field.`
      : conflict ? 'Does not match education record 02.'
      : expired ? 'Passport expired. Upload a renewed passport.'
      : renewal ? (stu.renewalFollowUp ? 'Expires within 3 months. Renewal follow-up recorded.' : 'Expires within 3 months. Renew before visa application.')
      : invalid ? (k === 'email' ? 'Enter a valid email address.' : k === 'phone' ? 'Enter a valid phone number.' : 'Enter a valid date.')
      : missing ? 'Required field is empty.' : '';
    const attrs = {
      id: `f-${k}`, 'data-field': k, value: v, disabled: converted || !!lock || !!o.disabled, required: o.required,
      'aria-describedby': `h-${k}`, 'aria-invalid': conflict || expired || invalid ? true : undefined,
      onChange: (e: { target: { value: string } }) => edit(k, e.target.value), onFocus: () => onFocus(k), onBlur: () => onBlur(k),
    } as const;
    let opts = o.options;
    if (opts && v && !opts.includes(v)) opts = [...opts, v];
    return (
      <div className={`field ${cls}`} id={`field-${k}`} key={k}>
        <div className="fieldtop"><label htmlFor={`f-${k}`}>{label}{o.required ? ' *' : ''}</label></div>
        {opts
          ? <select {...attrs}><option value="">Select an option</option>{opts.map((x) => <option key={x} value={x}>{x}</option>)}</select>
          : <input {...attrs} type={o.type ?? 'text'} list={o.list} placeholder={o.placeholder ?? ''} />}
        {lock && <span className="cursorlabel">{lock.agentName.split(' ')[0]}</span>}
        <div className="help" id={`h-${k}`} hidden={!help}>
          {cls === 'error' ? <span className="issue-mark" aria-hidden="true">⊗</span> : cls === 'warning' ? <span className="issue-mark" aria-hidden="true">⚠</span> : null}
          <span className="issue-message">{help}</span>
          {conflict && !lock && <button type="button" className="btn issue-action" onClick={() => setDlg({ k: 'dob' })}>Review</button>}
          {renewal && !stu.renewalFollowUp && <button type="button" className="btn issue-action" onClick={() => run(() => api.post<P>(`/api/students/${id}/renewal`))}>Record follow-up</button>}
        </div>
      </div>
    );
  };

  // ---- documents
  const upload = async (cat: string, file: File, replaceId?: number) => {
    if (!/\.(pdf|jpe?g|png)$/i.test(file.name) || file.size === 0) return setDocErrors((d) => ({ ...d, [cat]: 'Choose a valid, non-empty PDF, JPG or PNG file.' }));
    if (file.size > 10 * 1024 * 1024) return setDocErrors((d) => ({ ...d, [cat]: 'File exceeds 10 MB. Choose a smaller file.' }));
    try {
      let next = await api.upload<P>(`/api/students/${id}/files/${cat}?name=${encodeURIComponent(file.name)}`, file);
      if (replaceId) next = await api.del<P>(`/api/students/${id}/files/${replaceId}`);
      setP(next); setDocErrors((d) => { const n = { ...d }; delete n[cat]; return n; }); setReviewing(null);
    } catch (e) { setDocErrors((d) => ({ ...d, [cat]: (e as Error).message })); }
  };
  const pick = (cat: string, replaceId?: number) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';
    input.onchange = () => { const f = input.files?.[0]; if (f) upload(cat, f, replaceId); };
    input.click();
  };
  const removeFile = (fid: number) => { setReviewing(null); run(() => api.del<P>(`/api/students/${id}/files/${fid}`)); };
  const dupIds = new Set(issuesAll.filter((i) => i.id.startsWith('duplicate-')).map((i) => Number(i.id.split('-').pop())));

  const uploadTile = (cat: string) => (
    <button type="button" className="upload-tile" disabled={converted} aria-label={`Upload ${DOCS[cat].title}`} onClick={() => pick(cat)}
      onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('dragover'); }} onDragLeave={(e) => e.currentTarget.classList.remove('dragover')}
      onDrop={(e) => { e.preventDefault(); e.currentTarget.classList.remove('dragover'); const f = e.dataTransfer.files[0]; if (f) upload(cat, f); }}>
      <Icon k="upload" /><span className="upload-label">Upload file</span><span className="caption">PDF, JPG, PNG · Max 10 MB</span>
    </button>
  );
  const fileTile = (cat: string, f: FileInfo) => (
    <div className="file-tile">
      <div className="file-preview"><FilePreview f={f} /></div>
      {!converted && <div className="file-tools">
        <button type="button" className="file-icon" aria-label={`Replace ${f.name}`} title="Replace" onClick={() => pick(cat, f.id)}><Icon k="replace" /></button>
        <button type="button" className="file-icon" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => removeFile(f.id)}><Icon k="remove" /></button>
      </div>}
      <div className="file-meta">
        {f.sample ? <span className="file-name" title={f.name}>{f.name}</span> : <a className="file-name" href={`${f.url}?download=1`} title={`Download ${f.name}`}>{f.name}</a>}
        <small>{f.name.split('.').pop()!.toUpperCase()} · {fmtSize(f.size)}</small>
      </div>
    </div>
  );
  const cards: ReactNode[] = [];
  for (const cat of Object.keys(DOCS)) {
    const fs = p.files.filter((f) => f.category === cat);
    const verified = cat === 'passport' ? stu.passportVerified : cat === 'english' ? stu.englishVerified : null;
    const needsReview = (cat === 'passport' || cat === 'english') && fs.length > 0 && !verified && !converted;
    const head = (
      <div className="doc-category-head"><strong>{DOCS[cat].title}{DOCS[cat].required ? ' *' : ''}</strong>
        {!DOCS[cat].required && <span className="doc-required">Optional</span>}
        {verified && <span className="plain-status green"><span className="dot" />Verified</span>}
      </div>
    );
    if (!fs.length) cards.push(<article key={cat} className="doc-category empty-file" id={`doc-${cat}`} data-category={cat} data-error={!!docErrors[cat]}>{head}{uploadTile(cat)}</article>);
    fs.forEach((f, i) => cards.push(
      <article key={`${cat}-${f.id}`} className="doc-category has-file" id={i === 0 ? `doc-${cat}` : `doc-${cat}-${i}`} data-category={cat} data-error={!!docErrors[cat]}>
        {head}{fileTile(cat, f)}
        {i === 0 && needsReview && <button type="button" className="btn ghost" onClick={() => { setReviewing(cat); setTimeout(() => document.getElementById('doc-review')?.scrollIntoView({ block: 'center' }), 0); }}>Review &amp; verify</button>}
        {i === fs.length - 1 && !DOCS[cat].required && !converted && <button type="button" className="btn ghost" onClick={() => pick(cat)}>Add another file</button>}
        {dupIds.has(f.id as number) && <div className="duplicate-note">Duplicate file. <button type="button" className="btn issue-action" onClick={() => setDlg({ k: 'dup', fileId: f.id as number })}>Review</button></div>}
      </article>));
  }

  const dup = dlg?.k === 'dup' ? (() => {
    const f = p.files.find((x) => x.id === dlg.fileId);
    const first = f && p.files.find((x) => x.hash && x.hash === f.hash && x.id !== f.id);
    return f && first ? { f, first } : null;
  })() : null;

  const workDisabled = val('work') === 'No experience';
  const initials = ((stu.first?.[0] || '') + (stu.last?.[0] || '')).toUpperCase();
  const countOf = (s: number) => issuesAll.filter((i) => i.section === s);

  return (
    <>
      <header className="profile-head compact-head">
        <div>
          <button type="button" className="backlink" aria-label="Back to all students" onClick={() => {
            if (pending) { setDlg(null); setNote({ kind: 'warning', text: 'Changes not yet saved. Wait for saving to finish or retry.' }); return; }
            location.hash = '#/';
          }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg><span>Back to all students</span></button>
          <div className="student-head">
            <div className="student-avatar" aria-hidden="true">{initials}</div>
            <div className="student-meta">
              <div className="student-sub">Student ID · PEN-{String(id).padStart(4, '0')} · Deadline: {stu.applicationDeadline ? fmtDate(stu.applicationDeadline) : '— not determined'}</div>
              <h1 className="name">{`${stu.first} ${stu.last}`.trim() || `Student ${id}`}</h1>
            </div>
          </div>
        </div>
      </header>
      <main className="onepage">
        <aside className="profile-nav" aria-label="Profile summary">
          <section className="nav-card">
            <div className="profile-nav-head"><h2>Profile summary</h2></div>
            <nav aria-label="Profile sections">
              {[0, 1, 2, 3].map((i) => { const l = countOf(i); return (
                <div className="nav-group" key={i}>
                  <button type="button" className={`nav-section ${section === i ? 'active' : ''}`} data-section={i} aria-current={section === i ? 'location' : undefined} onClick={() => goto(i)}>
                    <span>{SECTIONS[i]}</span>{l.length > 0 && <span className={`nav-count ${l.some((x) => x.blocking) ? 'problem' : 'warn'}`}>{l.length}</span>}
                  </button>
                </div>); })}
            </nav>
          </section>
          {issuesAll.length > 0 && (
            <section className="nav-card issues-card">
              <div className="profile-nav-head"><h3>Outstanding issues</h3></div>
              {issuesAll.map((i) => (
                <button type="button" key={i.id} className={`nav-issue ${i.blocking ? colorOf(i) : 'visa'}`} onClick={() => task(i)}>
                  <span className="sym" aria-hidden="true">{symbol(i)}</span><span>{issueTitle(i)}</span>
                </button>))}
            </section>)}
        </aside>
        <div className="workspace-content">
          {note && <div className={`notice ${note.kind}`} role="alert" style={{ marginBottom: 16 }}><div><strong>{note.text}</strong></div></div>}
          <div className="section-grid">
            <section className="section single-section s0" id="section-0" aria-labelledby="section-title-0">
              <div className="sectionhead"><h2 id="section-title-0">Documents</h2></div>
              <div className="docgrid">{cards}</div>
              {Object.keys(docErrors).length > 0 && <div className="doc-errors">{Object.entries(docErrors).map(([k, m]) => <div className="doc-error" role="alert" key={k}>{DOCS[k].title}: {m}</div>)}</div>}
              {reviewing && (
                <div className="doc-review" id="doc-review">
                  <div className="grow"><strong>Review {DOCS[reviewing].title.toLowerCase()}</strong><div className="caption">Compare the file with the entered details. Upload alone does not verify information.</div></div>
                  <ReviewConfirm onCancel={() => setReviewing(null)} onConfirm={() => run(async () => { const r = await api.post<P>(`/api/students/${id}/verify`, { category: reviewing, confirmed: true }); setReviewing(null); return r; })} />
                </div>)}
              {!converted && <div className="row" style={{ marginTop: 16 }}>
                {['passport', 'english', 'academic'].map((c) => <button key={c} type="button" className="btn ghost" onClick={() => run(() => api.post<P>(`/api/students/${id}/files/${c}/sample`))}>Use sample {c === 'english' ? 'English result' : c}</button>)}
              </div>}
            </section>

            <section className="section single-section s1" id="section-1" aria-labelledby="section-title-1">
              <div className="sectionhead"><h2 id="section-title-1">Personal &amp; contact</h2></div>
              <div className="fields identity-fields">
                {field('first', 'First name', { required: true })}{field('last', 'Last name', { required: true })}
                {field('nationality', 'Nationality', { required: true, list: 'nationalities' })}
                {field('dob', 'Date of birth', { required: true, type: 'date' })}
                {field('gender', 'Passport sex / gender', { required: true, options: ['Female', 'Male', 'X', 'Not specified'] })}
                {field('marital', 'Marital status', { options: ['Single', 'Married', 'Other', 'Prefer not to say'] })}
              </div>
              <div className="group"><div className="fields contact-fields">
                {field('email', 'Email', { required: true, type: 'email' })}{field('phone', 'Phone', { required: true, type: 'tel' })}{field('emergency', 'Emergency contact', { type: 'tel' })}
              </div></div>
              <div className="group"><div className="fields address-fields">
                {field('address', 'Address line 1')}{field('city', 'City', { options: CITIES })}
              </div></div>
              <datalist id="nationalities">{NATIONALITIES.map((x) => <option key={x} value={x} />)}</datalist>
            </section>

            <section className="section single-section s2" id="section-2" aria-labelledby="section-title-2">
              <div className="sectionhead"><h2 id="section-title-2">Education &amp; experience</h2></div>
              <div className="academic-group"><h3>Academic background</h3>
                <div className="fields academic-fields">
                  {field('qual', 'Highest qualification', { options: ['SSC', 'HSC', 'Diploma', 'Bachelor', 'Master', 'Doctorate', 'Other'] })}
                  {field('institution', 'Institution')}
                  {field('completionYear', 'Completion year', { placeholder: 'YYYY' })}
                  {field('academicResult', 'Result / Grade', { placeholder: 'e.g. 4.80 / 5.00' })}
                </div>
                {openDob && <div className="academic-conflict help error" role="status"><span className="issue-mark" aria-hidden="true">⊗</span><span className="issue-message">An education record’s DOB differs from the verified identity information.</span><button type="button" className="btn issue-action" onClick={() => setDlg({ k: 'dob' })}>Review</button></div>}
                {decided.length > 0 && <div className="caption auditline"><button type="button" className="btn issue-action" onClick={() => setDlg({ k: 'notes' })}>View resolution history</button></div>}
                <Records p={p} disabled={converted} onSaved={setP} onError={fail} id={id} />
              </div>
              <div className="group"><h3>English proficiency</h3><div className="fields english-fields">
                {field('english', 'English test', { required: true, options: ['IELTS', 'TOEFL', 'PTE', 'Other'] })}{field('score', 'Score / result', { required: true })}
              </div></div>
              <div className="group"><h3>Study preferences</h3><div className="fields prefs-fields">
                {field('course', 'Preferred course', { required: true, list: 'courses' })}
                {field('intake', 'Preferred intake', { required: true, options: ['January 2027', 'May 2027', 'September 2027', 'January 2028'] })}
                {field('destination', 'Preferred destination', { options: ['United Kingdom', 'Australia', 'Canada', 'United States', 'Other'] })}
              </div><datalist id="courses">{COURSES.map((x) => <option key={x} value={x} />)}</datalist></div>
              <div className="group"><h3>Work experience</h3><div className="fields work-fields">
                {field('work', 'Total work experience', { options: ['No experience', 'Less than 1 year', '1–2 years', '2–3 years', '3–5 years', '5–10 years', '10+ years'] })}
                {field('jobTitle', 'Most recent job title', { disabled: workDisabled, placeholder: 'Enter job title' })}
                {field('company', 'Company name', { disabled: workDisabled, placeholder: 'Enter company name' })}
              </div></div>
            </section>

            <section className="section single-section s3" id="section-3" aria-labelledby="section-title-3">
              <div className="sectionhead"><h2 id="section-title-3">Passport</h2></div>
              <div className="fields passport-fields">{field('passport', 'Passport number', { required: true })}{field('expiry', 'Passport expiry', { required: true, type: 'date' })}</div>
            </section>
          </div>
          <div className="profile-end"><p className="caption footnote">* Required. Demo data · synthetic sample documents are marked as samples.</p></div>
        </div>
      </main>

      <footer className="bottom">
        <div className="footer-tools"><div className="prototype-tools">
          <button type="button" className="btn outline" onClick={() => setDlg({ k: 'notes' })}>Notes</button>
          <button type="button" className="btn ghost" onClick={() => setDlg({ k: 'review' })}>Review notes</button>
          <span className={`unsaved ${save === 'failed' ? 'err' : ''}`} role="status" id="savestatus">{save === 'saving' ? 'Saving changes…' : save === 'failed' ? 'Changes could not be saved.' : 'All changes saved'}</span>
          {save === 'failed' && <button type="button" className="btn outline" onClick={flush}>Retry</button>}
          {others.length > 0 && <span className="unsaved">{others[0].agentName} is editing this record.</span>}
        </div></div>
        <div className="footer-actions"><button type="button" className="btn" disabled={!canConvert} data-act="convert" onClick={() => setDlg({ k: 'convert' })}>{converted ? 'Converted' : 'Convert student'}</button></div>
      </footer>
      <div id="live" className="sr-only" aria-live="polite">{live}</div>

      {dlg?.k === 'dob' && openDob && <DobModal d={openDob} p={p} onClose={() => setDlg(null)} onRecord={(src, reason) => run(async () => { const r = await api.post<P>(`/api/students/${id}/discrepancies/${openDob.id}/resolve`, { source: src, reason }); setDlg(null); return r; })} onError={fail} />}
      {dlg?.k === 'notes' && <NotesModal p={p} decided={decided} onClose={() => setDlg(null)} onDone={(t) => { run(() => api.put<P>(`/api/students/${id}/notes`, { text: t })); setDlg(null); }} />}
      {dlg?.k === 'review' && (
        <Modal title="Review notes" onClose={() => setDlg(null)}>
          <div className="caption">Generated by rules from profile checks, not by a model · {p.reviewNotes.filter((n) => !n.resolvedAt).length} open</div>
          <div className="auto-notes-list">
            {p.reviewNotes.filter((n) => !n.resolvedAt).map((n) => <article className="auto-note" key={n.key}><div className="caption">{SECTIONS[n.section]} · {n.blocking ? 'Blocks conversion' : 'Passport warning'}</div><strong>{n.title}</strong><p>{n.note}</p></article>)}
            {!p.reviewNotes.some((n) => !n.resolvedAt) && <p style={{ padding: '16px 0' }}>No outstanding issues.</p>}
            {p.reviewNotes.some((n) => n.resolvedAt) && <details style={{ marginTop: 16 }}><summary>Resolved notes ({p.reviewNotes.filter((n) => n.resolvedAt).length})</summary>
              {p.reviewNotes.filter((n) => n.resolvedAt).map((n) => <article className="auto-note" key={n.key}><div className="caption">{SECTIONS[n.section]} · Resolved</div><strong>{n.title}</strong><p>{n.note}</p></article>)}</details>}
          </div>
        </Modal>)}
      {dlg?.k === 'convert' && (
        <Modal title="Convert student" onClose={() => setDlg(null)} foot={<>
          <button type="button" className="btn secondary" onClick={() => setDlg(null)}>Cancel</button>
          <button type="button" className="btn" onClick={async () => { try { setP(await api.post<P>(`/api/students/${id}/convert`)); setLive('Student converted'); } catch (e) { fail(e); load(); } setDlg(null); }}>Confirm conversion</button></>}>
          <p>Move {`${stu.first} ${stu.last}`} to course matching and offers?</p>
          {nonBlocking.length > 0 && <div className="notice warning" style={{ marginTop: 16 }}><div><strong>Passport renewal follow-up remains</strong><p>Passport renewal is required before visa application. Course matching can proceed under the assumed policy.</p></div></div>}
          <p className="caption" style={{ marginTop: 16 }}>Conversion is recorded in the activity log. No application is submitted to an institution.</p>
        </Modal>)}
      {dlg?.k === 'dup' && (
        <Modal title="Review duplicate document" onClose={() => setDlg(null)} foot={<>
          <button type="button" className="btn secondary" onClick={() => setDlg(null)}>Cancel</button>
          {dup && <button type="button" className="btn" onClick={() => { removeFile(dup.f.id as number); setDlg(null); }}>Remove duplicate</button>}</>}>
          {dup ? <>
            <p>These files have matching content.</p>
            <div className="compare"><div className="record"><div className="caption">Existing · {DOCS[dup.first.category].title}</div><strong>{dup.first.name}</strong></div>
              <div className="record"><div className="caption">Duplicate · {DOCS[dup.f.category].title}</div><strong>{dup.f.name}</strong></div></div>
            <p className="caption">Confirm which category is correct. Removing a required document may require a new upload.</p></> : <p>This duplicate has already been resolved.</p>}
        </Modal>)}
    </>
  );
}

function ReviewConfirm({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const [ok, setOk] = useState(false);
  return <>
    <label><input type="checkbox" id="review-confirm" checked={ok} onChange={(e) => setOk(e.target.checked)} /> Details match the document</label>
    <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>
    <button type="button" className="btn" disabled={!ok} onClick={onConfirm}>Confirm review</button>
  </>;
}

function Records({ p, id, disabled, onSaved, onError }: { p: P; id: number; disabled: boolean; onSaved: (p: P) => void; onError: (e: unknown) => void }) {
  const [rows, setRows] = useState<Rec[]>(p.records);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (!dirty) setRows(p.records); }, [p.records, dirty]);
  const set = (i: number, k: keyof Rec, v: string) => { setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r))); setDirty(true); };
  return (
    <div className="group"><h3>Education records</h3>
      <p className="caption">Each record’s date of birth is compared with the verified identity. A mismatch opens one discrepancy for review; originals are never overwritten.</p>
      {rows.map((r, i) => (
        <div className="rec-row" key={r.id ?? `n${i}`}>
          {([['qualification', 'Qualification'], ['institution', 'Institution'], ['year', 'Year']] as const).map(([k, l]) =>
            <div className="field" key={k}><label htmlFor={`r-${i}-${k}`}>{l}</label><input id={`r-${i}-${k}`} value={r[k]} disabled={disabled} onChange={(e) => set(i, k, e.target.value)} /></div>)}
          <div className="field"><label htmlFor={`r-${i}-dob`}>DOB on this record</label><input id={`r-${i}-dob`} type="date" value={r.dob} disabled={disabled} onChange={(e) => set(i, 'dob', e.target.value)} /></div>
          {!disabled && <button type="button" className="btn ghost" onClick={() => { setRows(rows.filter((_, j) => j !== i)); setDirty(true); }}>Remove</button>}
        </div>))}
      {!disabled && <div className="row" style={{ marginTop: 12 }}>
        <button type="button" className="btn ghost" onClick={() => { setRows([...rows, { qualification: '', institution: '', year: '', dob: '' }]); setDirty(true); }}>Add record</button>
        <button type="button" className="btn outline" disabled={!dirty} onClick={async () => { try { onSaved(await api.put<P>(`/api/students/${id}/records`, { records: rows })); setDirty(false); } catch (e) { onError(e); } }}>Save records</button>
      </div>}
    </div>
  );
}

function DobModal({ d, p, onClose, onRecord, onError }: { d: Discrepancy; p: P; onClose: () => void; onRecord: (src: string, reason: string) => void; onError: (e: unknown) => void }) {
  const [src, setSrc] = useState('');
  const [reason, setReason] = useState('');
  const verified = !!p.student.passportVerified;
  const submit = () => {
    if (!reason.trim()) return document.getElementById('reason')?.focus();
    if (!src) return onError(new Error('Select an evidence source or request clarification.'));
    if (src === 'passport' && !verified) return onError(new Error('Verify passport first.'));
    onRecord(src, reason);
  };
  const first = d.sources.slice(0, 2), rest = d.sources.slice(2);
  const block = (s: Discrepancy['sources'][number]) => (
    <div className="record" key={s.key}>
      <label><input type="radio" name="dob-source" value={s.key} checked={src === s.key} onChange={() => setSrc(s.key)} /> {s.label}</label>
      <h3>{s.value}</h3>
      <p className="caption" style={s.key !== 'passport' ? { color: '#a2191f' } : undefined}>{s.key === 'passport' ? (verified ? 'Verified identity source' : 'Verification required') : 'Education record'}</p>
    </div>);
  return (
    <Modal title="Review date-of-birth discrepancy" onClose={onClose} foot={<>
      <button type="button" className="btn secondary" onClick={onClose}>Cancel</button>
      <button type="button" className="btn" onClick={submit}>Record decision</button></>}>
      <p className="muted">Select the correct source. Original evidence is retained. Linked fields: {d.fields.join(', ')}.</p>
      <div className="compare">{first.map(block)}</div>
      {rest.map((s) => <div className="record" key={s.key}><div className="caption">{s.label} · {s.value}</div></div>)}
      <div className="record"><label><input type="radio" name="dob-source" value="unknown" checked={src === 'unknown'} onChange={() => setSrc('unknown')} /> Unable to confirm — request clarification</label></div>
      <label htmlFor="reason" className="small">Decision / reason *</label>
      <textarea id="reason" placeholder="Record the evidence and next action." value={reason} onChange={(e) => setReason(e.target.value)} />
      <p className="caption">Choosing an education record or awaiting clarification keeps the blocker open until identity evidence is corrected.</p>
    </Modal>
  );
}

function NotesModal({ p, decided, onClose, onDone }: { p: P; decided: Discrepancy[]; onClose: () => void; onDone: (t: string) => void }) {
  const [t, setT] = useState(p.notes);
  const history = useMemo(() => decided, [decided]);
  return (
    <Modal title="Agent notes" onClose={onClose} foot={<button type="button" className="btn" onClick={() => onDone(t)}>Done</button>}>
      <p className="caption">Notes do not affect conversion readiness.</p>
      <label htmlFor="notes" className="sr-only">Agent notes</label>
      <textarea id="notes" placeholder="Record a conversation or follow-up…" style={{ marginTop: 16 }} value={t} onChange={(e) => setT(e.target.value)} />
      {history.map((d) => <div className="audit" key={d.id}><strong>Resolution history</strong><p className="small">{d.decision} · {d.reason}{d.decidedBy ? ` · ${d.decidedBy}` : ''}</p></div>)}
      {p.student.renewalFollowUp && <div className="audit">Passport renewal follow-up recorded.</div>}
      <h3 style={{ marginTop: 16 }}>Activity</h3>
      {!p.activity.length && <p className="caption">No activity yet.</p>}
      {p.activity.slice(0, 15).map((a, i) => <p className="caption" key={i} style={{ padding: '4px 0' }}><strong>{a.action}</strong> · {a.agent} · {new Date(a.at).toLocaleString('en-GB')}{a.detail ? ` · ${a.detail}` : ''}</p>)}
    </Modal>
  );
}
