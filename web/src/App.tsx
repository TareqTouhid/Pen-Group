import { useEffect, useState } from 'react';
import { api, getAgent, setAgent } from './api';
import { Queue } from './Queue';
import { Profile } from './Profile';
import { Lab } from './Lab';

function useHash() {
  const [h, setH] = useState(location.hash || '#/');
  useEffect(() => {
    const f = () => setH(location.hash || '#/');
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return h;
}

export function App() {
  const hash = useHash();
  const [agents, setAgents] = useState<{ id: string; name: string }[]>([]);
  const [agent, setA] = useState(getAgent());
  useEffect(() => { api.get<{ id: string; name: string }[]>('/api/agents').then(setAgents).catch(() => {}); }, []);
  const name = agents.find((a) => a.id === agent)?.name ?? '';
  const initials = name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();

  const m = hash.match(/^#\/students\/(\d+)/);
  const lab = hash.startsWith('#/lab');
  return (
    <>
      <header className="shell">
        <a href="#/" className="brand" style={{ color: 'inherit', textDecoration: 'none' }}>
          <svg viewBox="0 0 28 28" width="28" height="28" aria-hidden="true"><path d="M3 5h10l5 5-5 5H3zM3 17h10l5 5H3z" fill="var(--brand-yellow)" /><path d="M18 5h7v10h-7z" fill="var(--brand-purple)" /></svg>PEN Agent Portal</a>
        <span className="sub">Student recruitment</span>
        <div className="right">
          <a className="shell-link" href="#/lab">AI Evaluation Lab · Internal</a>
          <span className="demo">Demo</span>
          <select className="agent-select" value={agent} aria-label="Demo agent" onChange={(e) => { setAgent(e.target.value); setA(e.target.value); }}>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <span className="avatar" title={name}>{initials}</span>
        </div>
      </header>
      {/* key forces a clean reload of data when the demo agent changes */}
      <div key={agent}>{lab ? <Lab /> : m ? <Profile id={Number(m[1])} /> : <Queue />}</div>
    </>
  );
}
