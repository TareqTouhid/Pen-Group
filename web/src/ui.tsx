import { ReactNode, useEffect, useRef } from 'react';

export const esc = (x: unknown) => String(x ?? '');

/** Native <dialog>, styled by the V6 stylesheet (.body / .foot). */
export function Modal({ title, onClose, children, foot }: { title: string; onClose: () => void; children: ReactNode; foot?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    const h = () => onClose();
    d.addEventListener('close', h);
    return () => { d.removeEventListener('close', h); if (d.open) d.close(); };
  }, [onClose]);
  return (
    <dialog ref={ref} className="dialog" aria-labelledby="modalTitle" onClick={(e) => e.target === ref.current && onClose()}>
      <div className="body">
        <div className="between"><h2 id="modalTitle">{title}</h2><button type="button" className="btn ghost" aria-label="Close dialog" onClick={onClose}>✕</button></div>
        {children}
      </div>
      <div className="foot">{foot ?? <button type="button" className="btn secondary" onClick={onClose}>Close</button>}</div>
    </dialog>
  );
}

export const Status = ({ text, color = '' }: { text: string; color?: string }) =>
  <span className={`plain-status ${color}`}><span className="dot" />{text}</span>;

export const fmtDate = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00Z' : iso);
  return isNaN(+d) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
export const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
