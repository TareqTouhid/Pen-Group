import { useCallback, useEffect, useState } from 'react';
import { api, Queue as Q, QueueRow } from './api';
import { Status } from './ui';

const ICONS: Record<string, string> = {
  calendar: 'M3 5h18v16H3zM16 3v4M8 3v4M3 10h18M8 15h3',
  file: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h5',
  check: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6',
};
const UiIcon = ({ name }: { name: string }) => (
  <svg className="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[name]} /></svg>
);

const STATS = [
  { f: 'urgent', label: 'Deadline approaching', sub: 'Within 7 days', icon: 'calendar', color: 'red', n: 'urgent' },
  { f: 'missing', label: 'Missing fields', sub: '', icon: 'file', color: 'orange', n: 'missing' },
  { f: 'ready', label: 'Ready to convert', sub: '', icon: 'check', color: 'green', n: 'ready' },
] as const;

function StatusCell({ r }: { r: QueueRow }) {
  return (
    <div className="table-status">
      {r.status === 'Ready to convert' ? <Status text="Ready to convert" color="green" />
        : r.status === 'Missing fields' ? <Status text="Missing fields" color="orange" />
        : r.status === 'Needs attention' ? <Status text="Needs attention" color={r.critical ? 'red' : 'orange'} />
        : <Status text="In progress" color="blue" />}
      {r.needsReview && <Status text="Needs review" color="red" />}
      {r.passportWarning && <Status text="Passport warning" color="yellow" />}
    </div>
  );
}

export function Queue() {
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [order, setOrder] = useState('deadline');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Q | null>(null);
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    const p = new URLSearchParams({ filter, q, order, page: String(page), pageSize: '40' });
    api.get<Q>(`/api/students?${p}`).then((d) => { setData(d); setErr(''); }).catch((e) => setErr(e.message));
  }, [filter, q, order, page]);
  useEffect(() => { const t = setTimeout(load, q ? 200 : 0); return () => clearTimeout(t); }, [load, q]);

  const open = (id: number) => { location.hash = `#/students/${id}`; };
  const reset = async () => { await api.post('/api/demo/reset'); setFilter('all'); setQ(''); setOrder('deadline'); setPage(1); load(); };
  const start = data ? (data.total ? (data.page - 1) * data.pageSize + 1 : 0) : 0;

  return (
    <main className="wrap">
      <section className="queue-hero" aria-label="Work queue overview"><div className="queue-overview">
      <div className="topline">
        <div>
          <div className="eyebrow">Agent workspace / Students</div>
          <h1>My work queue</h1>
          <p className="muted">{data ? `${data.counts.total} students in progress` : 'Loading…'}</p>
        </div>
        <button type="button" className="btn outline" onClick={reset}>Reset demo</button>
      </div>
      <div className="stats">
        {STATS.map((s) => (
          <button key={s.f} type="button" className={`stat ${filter === s.f ? 'active' : ''}`} aria-pressed={filter === s.f}
            onClick={() => { setFilter(filter === s.f ? 'all' : s.f); setPage(1); }}>
            <div className={`stat-icon ${s.color}`}><UiIcon name={s.icon} /></div>
            <div className="stat-copy"><span className="stat-label">{s.label}</span>
              <div className="num">{data?.counts[s.n] ?? '–'}</div>
              <div className="caption">{s.sub}</div></div>
          </button>
        ))}
      </div>
      </div><div className="queue-art"><img className="campus-art" src="/pen-editorial-art.png" alt="" aria-hidden="true" width="368" height="129" /></div></section>
      <div className="toolbar">
        <div className="search"><span aria-hidden="true">⌕</span>
          <input aria-label="Search students" placeholder="Search by name, email or intake" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        </div>
        <select aria-label="Filter students" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }}>
          {[['all', 'All students'], ['urgent', 'Deadline approaching'], ['missing', 'Missing fields'], ['documents', 'Missing documents'], ['ready', 'Ready to convert'], ['issues', 'Critical issues']]
            .map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select aria-label="Sort students" value={order} onChange={(e) => { setOrder(e.target.value); setPage(1); }}>
          <option value="deadline">Nearest deadline</option><option value="name">Name A–Z</option><option value="status">Status</option>
        </select>
      </div>
      {err && <p role="alert" style={{ color: 'var(--red)' }}>{err}</p>}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Student name</th><th>Nationality</th><th>Phone</th><th>Email</th><th>Preferred intake</th><th>Application deadline</th><th>Status</th></tr></thead>
          <tbody>
            {data?.rows.map((r) => (
              <tr key={r.id} className="clickrow" tabIndex={0} role="link" aria-label={`Open ${r.name}`} onClick={() => open(r.id)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(r.id); } }}>
                <td><span className="name">{r.name}</span></td>
                <td>{r.nationality}</td><td>{r.phone}</td><td>{r.email}</td>
                <td>{r.intake || 'Not selected'}</td>
                <td>{r.deadlineDays === null ? <span title="Application deadline not determined" aria-label="Application deadline not determined">—</span> : `${r.deadlineDays} days`}</td>
                <td><StatusCell r={r} /></td>
              </tr>
            ))}
            {data && !data.rows.length && <tr><td colSpan={7} className="empty">No students match your filters.</td></tr>}
          </tbody>
        </table>
      </div>
      {data && (
        <div className="pagination">
          <span className="caption">{data.total ? `${start}–${Math.min(data.page * data.pageSize, data.total)}` : '0'} of {data.total} students</span>
          <div className="row">
            <button type="button" className="btn ghost" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>Previous</button>
            <span className="small">Page {data.page} of {data.pages}</span>
            <button type="button" className="btn ghost" disabled={data.page >= data.pages} onClick={() => setPage(data.page + 1)}>Next</button>
          </div>
        </div>
      )}
      <p className="fineprint">Demo data · {data?.counts.total ?? 80} students · Server-backed</p>
    </main>
  );
}
