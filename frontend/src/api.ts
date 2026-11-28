// Where the services are, and one small fetch helper that sends the token and turns errors into readable text.
// The browser runs on the host, so the services are reached on localhost ports (override with VITE_* env vars).
export const API = {
  workflow: import.meta.env.VITE_WORKFLOW_URL ?? 'http://localhost:4001',
  certificate: import.meta.env.VITE_CERTIFICATE_URL ?? 'http://localhost:4002',
  verification: import.meta.env.VITE_VERIFICATION_URL ?? 'http://localhost:4004',
};

export async function call<T = any>(
  url: string,
  opts: { method?: string; token?: string; json?: unknown; csv?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }
  if (opts.csv !== undefined) {
    headers['content-type'] = 'text/csv';
    body = opts.csv;
  }
  const res = await fetch(url, { method: opts.method ?? 'GET', headers, body });
  const data = await res.json();
  if (!res.ok) {
    // CSV errors come as a list of {row, field, message}; everything else has an `error` text.
    const details = data.errors?.map((e: any) => `line ${e.row}, ${e.field}: ${e.message}`).join('\n');
    throw new Error(details ? `${data.error}\n${details}` : (data.error ?? `HTTP ${res.status}`));
  }
  return data as T;
}
