import { useEffect, useMemo, useState } from 'react';
import { api } from './api';

interface Case { id: string; title: string; group: string; input: string; expected: string; action: string; source: string; fields: Record<string, string>; executable: boolean }
interface RuleRes { status: 'Pass' | 'Fail' | 'Not run'; actual: string }
interface ModelRes { status: 'Pass' | 'Fail' | 'Invalid'; actual: string; checks?: { name: string; pass: boolean }[] }

const tag = (s: string) => (s === 'Pass' ? 'green' : s === 'Fail' ? 'red' : s === 'Invalid' ? 'yellow' : '');

export function Lab() {
  const [cases, setCases] = useState<Case[]>([]);
  const [today, setToday] = useState('');
  const [results, setResults] = useState<Record<string, RuleRes>>({});
  const [group, setGroup] = useState('all');
  const [sel, setSel] = useState('');
  const [raw, setRaw] = useState('');
  const [model, setModel] = useState<Record<string, ModelRes>>({});
  const [err, setErr] = useState('');

  useEffect(() => { api.get<{ today: string; cases: Case[] }>('/api/lab/cases').then((d) => { setCases(d.cases); setToday(d.today); setSel(d.cases[0]?.id ?? ''); }).catch((e) => setErr(e.message)); }, []);
  const groups = useMemo(() => ['all', ...new Set(cases.map((c) => c.group))], [cases]);
  const shown = cases.filter((c) => group === 'all' || c.group === group);
  const cur = cases.find((c) => c.id === sel);

  const runAll = async () => { try { setResults(await api.post<Record<string, RuleRes>>('/api/lab/run', {})); } catch (e) { setErr((e as Error).message); } };
  const checkModel = async () => {
    try { const r = await api.post<ModelRes>('/api/lab/model-check', { caseId: sel, raw }); setModel((m) => ({ ...m, [sel]: r })); setErr(''); }
    catch (e) { setErr((e as Error).message); }
  };
  const downloadPrompt = async () => {
    const pr = await api.get<unknown>(`/api/lab/prompt/${sel}`);
    save(`pen-eval-prompt-${sel}.json`, JSON.stringify(pr, null, 2));
  };
  const exportReport = () => {
    save('pen-eval-report.json', JSON.stringify({
      generatedAt: new Date().toISOString(), demoDate: today,
      note: 'Rule checks run on synthetic fixtures. Model results are exact-match comparisons of pasted output; no model was called by this tool.',
      ruleChecks: results, modelOutputChecks: model,
    }, null, 2));
  };
  const summary = Object.values(results);
  const n = (s: string) => summary.filter((r) => r.status === s).length;

  return (
    <main className="wrap lab">
      <h1>AI Evaluation Lab <span className="tag">Internal</span></h1>
      <p className="muted">A QA tool kept apart from the agent workflow. It never reads or writes live student records. AI may recommend; it never overwrites student data or authorises conversion.</p>
      <div className="banner">
        <b>What this measures.</b> Rule checks run the shared validation module on synthetic fixtures. Cases that need OCR or a model show “Not run”. Model mode compares JSON you paste in with the expected output (exact match). No accuracy figure is claimed; none has been measured.
      </div>
      {err && <div className="banner error">{err}</div>}
      <div className="bar">
        <button className="btn" onClick={runAll}>Run rule checks</button>
        <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Group">{groups.map((g) => <option key={g} value={g}>{g === 'all' ? 'All groups' : g}</option>)}</select>
        <button className="btn outline" onClick={exportReport} disabled={!summary.length && !Object.keys(model).length}>Export JSON report</button>
        {summary.length > 0 && <span className="small muted">{n('Pass')} pass · {n('Fail')} fail · {n('Not run')} not run</span>}
      </div>
      <table>
        <thead><tr><th>ID</th><th>Scenario</th><th>Group</th><th>Expected</th><th>Rule check</th></tr></thead>
        <tbody>
          {shown.map((c) => {
            const r = results[c.id];
            return (
              <tr key={c.id} className="row" onClick={() => setSel(c.id)} style={c.id === sel ? { background: 'var(--info-bg)' } : undefined}>
                <td>{c.id}</td><td><b>{c.title}</b><div className="small muted">{c.input}</div></td><td>{c.group}</td>
                <td className="pre">{c.expected}</td>
                <td>{r ? <><span className={`tag ${tag(r.status)}`}>{r.status}</span><div className="small muted pre">{r.actual}</div></> : <span className="muted small">{c.executable ? 'Not yet run' : 'Needs OCR / model'}</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {cur && (
        <div className="card" style={{ marginTop: 16 }}>
          <h2>Model output check · {cur.id} {cur.title}</h2>
          <p className="muted small">Download the prompt, run it in the model you are testing, then paste its JSON reply. This tool does not call a model.</p>
          <div className="bar"><button className="btn outline" onClick={downloadPrompt}>Download test prompt</button></div>
          <div className="field"><label htmlFor="raw">Model response (JSON)</label><textarea id="raw" rows={6} value={raw} onChange={(e) => setRaw(e.target.value)} /></div>
          <div className="bar" style={{ marginTop: 8 }}><button className="btn" disabled={!raw.trim()} onClick={checkModel}>Check response</button></div>
          {model[sel] && <div><span className={`tag ${tag(model[sel].status)}`}>{model[sel].status}</span><pre className="code">{model[sel].actual}</pre></div>}
        </div>
      )}
      <p className="small muted">Not built: image/multimodal evaluation, a Python extraction backend, API benchmarking. Proposed success-metric targets are hypotheses, not results.</p>
    </main>
  );
}

function save(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
}
