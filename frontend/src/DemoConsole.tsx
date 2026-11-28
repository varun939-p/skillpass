// Page 2, demo console: log in as a demo user and drive the workflow. Centre: create a batch, paste CSV, submit.
// Officers / state: the queue with Approve / Return. State: list certificates and cancel one. Plain on purpose.
import { useEffect, useState } from 'react';
import { API, call } from './api';

const DEMO_USERS = ['centre-hyd-1', 'officer-hyd-1', 'officer-hyd-2', 'officer-wgl-1', 'state-1'];

interface User { id: string; name: string; role: 'centre' | 'district_officer' | 'state'; district: string | null }

/** A sample CSV with random phone numbers, so the demo can be repeated (one valid certificate per phone + course). */
function sampleCsv(): string {
  const phone = () => `9${Math.floor(100_000_000 + Math.random() * 899_999_999)}`;
  return [
    'name,phone,attendancePct,marks,practicalPassed',
    `Asha Rani,${phone()},92,78,yes`,
    `Ravi Kumar,${phone()},62,55,yes`,
    `Meena Devi,${phone()},88,59,no`,
  ].join('\n');
}

export function DemoConsole() {
  const [token, setToken] = useState('');
  const [user, setUser] = useState<User | null>(null);
  const [message, setMessage] = useState('');

  async function login(userId: string) {
    const result = await call<{ token: string; user: User }>(`${API.workflow}/auth/demo-login`, { method: 'POST', json: { userId } });
    setToken(result.token);
    setUser(result.user);
    setMessage('');
  }

  /** Run an action and show its result (or error) in the message box. */
  async function run(action: () => Promise<unknown>) {
    try {
      const result = await action();
      setMessage(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
    } catch (err) {
      setMessage(`Error: ${(err as Error).message}`);
    }
  }

  return (
    <>
      <section>
        <h1>Demo console</h1>
        <label>
          Log in as{' '}
          <select value={user?.id ?? ''} onChange={(e) => void run(() => login(e.target.value).then(() => `Logged in as ${e.target.value}`))}>
            <option value="" disabled>choose a demo user</option>
            {DEMO_USERS.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>
        {user && <p className="muted">{user.name} · role {user.role}{user.district ? ` · ${user.district}` : ''}</p>}
      </section>

      {user?.role === 'centre' && <CentrePanel token={token} run={run} />}
      {(user?.role === 'district_officer' || user?.role === 'state') && <QueuePanel token={token} run={run} />}
      {user?.role === 'state' && <CertificatesPanel token={token} run={run} />}
      {message && <section><h3>Result</h3><pre>{message}</pre></section>}
    </>
  );
}

type PanelProps = { token: string; run: (action: () => Promise<unknown>) => Promise<void> };

function CentrePanel({ token, run }: PanelProps) {
  const [courses, setCourses] = useState<{ id: string; code: string; name: string }[]>([]);
  const [courseId, setCourseId] = useState('');
  const [csv, setCsv] = useState(sampleCsv);

  useEffect(() => {
    void call(`${API.workflow}/courses`, { token }).then((list) => {
      setCourses(list);
      setCourseId(list[0]?.id ?? '');
    });
  }, [token]);

  const createUploadSubmit = () =>
    run(async () => {
      const batch = await call(`${API.workflow}/batches`, { method: 'POST', token, json: { courseId } });
      await call(`${API.workflow}/batches/${batch.id}/candidates`, { method: 'POST', token, csv });
      const submitted = await call(`${API.workflow}/batches/${batch.id}/submit`, { method: 'POST', token });
      setCsv(sampleCsv()); // fresh phone numbers for the next batch
      return submitted;
    });

  return (
    <section>
      <h2>Centre: new batch</h2>
      <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
        {courses.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
      </select>
      <p className="muted">CSV columns: name, phone, attendancePct, marks, practicalPassed (yes/no). Every row is checked; one bad row saves nothing.</p>
      <textarea rows={6} value={csv} onChange={(e) => setCsv(e.target.value)} />
      <button onClick={() => void createUploadSubmit()}>Create batch, upload CSV and submit</button>
    </section>
  );
}

function QueuePanel({ token, run }: PanelProps) {
  const [queue, setQueue] = useState<{ id: string; courseName: string; centreId: string; district: string; status: string; round: number }[]>([]);
  const load = () => call(`${API.workflow}/queue`, { token }).then(setQueue);

  useEffect(() => { void load(); }, [token]);

  const decide = (batchId: string, decision: 'approve' | 'return') =>
    run(async () => {
      const reason = decision === 'return' ? window.prompt('Why is this batch returned?') ?? '' : undefined;
      const result = await call(`${API.workflow}/batches/${batchId}/decision`, { method: 'POST', token, json: { decision, reason } });
      await load();
      return result;
    });

  return (
    <section>
      <h2>Waiting for me <button onClick={() => void load()}>Refresh</button></h2>
      {queue.length === 0 && <p className="muted">Nothing waiting.</p>}
      <table>
        <tbody>
          {queue.map((b) => (
            <tr key={b.id}>
              <td>{b.courseName}<br /><span className="muted">{b.centreId} · {b.district} · round {b.round} · {b.id.slice(0, 8)}</span></td>
              <td>{b.status}</td>
              <td>
                <button onClick={() => void decide(b.id, 'approve')}>Approve</button>
                <button onClick={() => void decide(b.id, 'return')}>Return</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function CertificatesPanel({ token, run }: PanelProps) {
  const [certificates, setCertificates] = useState<{ certNo: string; holderName: string; courseName: string; status: string }[]>([]);
  const load = () => call(`${API.certificate}/certificates`, { token }).then(setCertificates);

  useEffect(() => { void load(); }, [token]);

  const cancel = (certNo: string) =>
    run(async () => {
      const reason = window.prompt(`Why is ${certNo} cancelled?`);
      if (!reason) return 'Not cancelled (no reason given).';
      const result = await call(`${API.certificate}/certificates/${certNo}/cancel`, { method: 'POST', token, json: { reason } });
      await load();
      return result;
    });

  return (
    <section>
      <h2>State: certificates <button onClick={() => void load()}>Refresh</button></h2>
      {certificates.length === 0 && <p className="muted">No certificates yet. They appear a moment after the state approves a batch.</p>}
      <table>
        <tbody>
          {certificates.map((c) => (
            <tr key={c.certNo}>
              <td><a href={`/verify/${c.certNo}`}>{c.certNo}</a></td>
              <td>{c.holderName}</td>
              <td>{c.courseName}</td>
              <td>{c.status}</td>
              <td>{c.status === 'valid' && <button onClick={() => void cancel(c.certNo)}>Cancel</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
