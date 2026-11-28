// Page 1, public: type a certificate number (or arrive from the QR code at /verify/SP-…) and see its status.
// Asks the verification service, which answers from its own data even when the other services are down.
import { useEffect, useState } from 'react';
import { API, call } from './api';

interface Answer {
  certNo: string;
  status: 'valid' | 'cancelled' | 'replaced' | 'not_found';
  holderName: string | null;
  courseName: string | null;
  issuedAt: string | null;
  replacedBy: string | null;
}

export function VerifyPage({ initialCertNo }: { initialCertNo: string }) {
  const [certNo, setCertNo] = useState(initialCertNo);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState('');

  async function check(number: string) {
    setError('');
    setAnswer(null);
    try {
      setAnswer(await call<Answer>(`${API.verification}/verify/${encodeURIComponent(number.trim())}`));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    if (initialCertNo) void check(initialCertNo); // opened from a QR code link
  }, [initialCertNo]);

  return (
    <section>
      <h1>Verify a SkillPass certificate</h1>
      <form onSubmit={(e) => { e.preventDefault(); void check(certNo); }}>
        <input value={certNo} onChange={(e) => setCertNo(e.target.value)} placeholder="SP-XXXXXXXXXX" size={20} />
        <button type="submit">Verify</button>
      </form>
      {error && <p className="status bad">Could not check right now: {error}</p>}
      {answer && <Result answer={answer} />}
    </section>
  );
}

function Result({ answer }: { answer: Answer }) {
  if (answer.status === 'not_found') {
    return <p className="status bad">✗ No certificate with number {answer.certNo} exists.</p>;
  }
  const details = (
    <p>
      {answer.holderName ?? 'Unknown holder'} · {answer.courseName ?? 'unknown course'}
      {answer.issuedAt && ` · issued ${answer.issuedAt.slice(0, 10)}`}
    </p>
  );
  if (answer.status === 'valid') {
    return (<div><p className="status valid">✓ Valid certificate {answer.certNo}</p>{details}</div>);
  }
  if (answer.status === 'cancelled') {
    return (<div><p className="status bad">✗ Certificate {answer.certNo} was CANCELLED and is not valid.</p>{details}</div>);
  }
  return (
    <div>
      <p className="status bad">✗ Certificate {answer.certNo} was REPLACED (e.g. name correction).</p>
      {details}
      {answer.replacedBy && <p>The valid certificate is <a href={`/verify/${answer.replacedBy}`}>{answer.replacedBy}</a>.</p>}
    </div>
  );
}
