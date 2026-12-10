export class ApiError extends Error {
  constructor(public status: number, message: string, public body: any = {}) { super(message); }
}

let agent = localStorage.getItem('pen-agent') ?? 'rafiq';
export const getAgent = () => agent;
export const setAgent = (a: string) => { agent = a; localStorage.setItem('pen-agent', a); };

async function req<T>(method: string, url: string, body?: unknown, raw?: BodyInit): Promise<T> {
  const headers: Record<string, string> = { 'x-pen-agent': agent };
  let payload: BodyInit | undefined = raw;
  if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(url, { method, headers, body: payload });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`, data);
  return data as T;
}

export const api = {
  get: <T,>(u: string) => req<T>('GET', u),
  post: <T,>(u: string, b: unknown = {}) => req<T>('POST', u, b),
  put: <T,>(u: string, b: unknown) => req<T>('PUT', u, b),
  patch: <T,>(u: string, b: unknown) => req<T>('PATCH', u, b),
  del: <T,>(u: string) => req<T>('DELETE', u),
  upload: <T,>(u: string, file: File) => req<T>('POST', u, undefined, file),
};

export interface Issue {
  id: string; section: number; title: string; detail: string; severity: 'missing' | 'error' | 'warning';
  blocking: boolean; fieldKey?: string; check: string | null;
}
export interface FileInfo { id: number; category: string; name: string; size: number; hash: string | null; sample: boolean; url: string }
export interface Rec { id?: number | string; qualification: string; institution: string; year: string; dob: string }
export interface Discrepancy {
  id: number; kind: string; fields: string[]; sources: { key: string; label: string; value: string }[];
  status: 'open' | 'resolved'; decision?: string; reason?: string; decidedBy?: string; decidedAt?: string;
}
export interface Profile {
  today: string; agent: { id: string; name: string }; version: number;
  student: Record<string, any>;
  files: FileInfo[]; records: Rec[]; discrepancies: Discrepancy[]; issues: Issue[];
  conversion: { checks: { id: string; label: string; met: boolean }[]; canConvert: boolean; blockers: Issue[] };
  locks: { field: string; agent: string; agentName: string; mine: boolean }[];
  notes: string;
  reviewNotes: { key: string; title: string; note: string; section: number; blocking: boolean; openedAt: string; resolvedAt: string | null }[];
  activity: { at: string; agent: string; action: string; detail: string }[];
}
export interface QueueRow {
  id: number; name: string; nationality: string; phone: string; email: string; intake: string;
  deadlineDays: number | null; status: string; needsReview: boolean; passportWarning: boolean; critical: boolean;
}
export interface Queue {
  rows: QueueRow[]; total: number; page: number; pages: number; pageSize: number; today: string;
  counts: { total: number; urgent: number; missing: number; ready: number };
}
