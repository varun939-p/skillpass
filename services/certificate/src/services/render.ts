// Renders a certificate as a simple printable HTML page with a QR code that links to the public verify URL.
// Every text from the database is HTML-escaped, so a name like "<script>" is shown as text, never run.
import QRCode from 'qrcode';
import type { Certificate } from '../db/schema';
import { verifyUrl } from './links';

export async function renderCertificateHtml(cert: Certificate): Promise<string> {
  const link = verifyUrl(cert.certNo);
  const qrDataUrl = await QRCode.toDataURL(link, { margin: 1, width: 160 }); // PNG image as a data: URL

  const banner =
    cert.status === 'cancelled' ? '<p class="banner">CANCELLED — this certificate is no longer valid</p>'
    : cert.status === 'replaced' ? `<p class="banner">REPLACED by ${escapeHtml(cert.replacedBy ?? '')}</p>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>SkillPass certificate ${cert.certNo}</title>
  <style>
    body { font-family: Georgia, serif; background: #f4f1ea; margin: 0; padding: 24px; }
    .certificate { max-width: 720px; margin: auto; background: #fff; border: 6px double #8a6d3b; padding: 40px; text-align: center; }
    h1 { font-size: 2.2em; margin: 8px 0; } h2 { margin: 8px 0 24px; }
    .label { letter-spacing: 3px; text-transform: uppercase; color: #8a6d3b; }
    .banner { background: #b00020; color: #fff; padding: 8px; font-weight: bold; }
    .small { font-size: 0.85em; color: #555; word-break: break-all; }
  </style>
</head>
<body>
  <main class="certificate">
    ${banner}
    <p class="label">SkillPass Certificate</p>
    <h1>${escapeHtml(cert.holderName)}</h1>
    <p>has successfully completed</p>
    <h2>${escapeHtml(cert.courseName)}</h2>
    <p>Issued ${cert.issuedAt.toISOString().slice(0, 10)} · Certificate No. <strong>${cert.certNo}</strong></p>
    <img src="${qrDataUrl}" alt="QR code to verify this certificate" width="160" height="160">
    <p class="small">Scan to verify, or open ${escapeHtml(link)}</p>
  </main>
</body>
</html>`;
}

function escapeHtml(text: string): string {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return text.replace(/[&<>"']/g, (char) => entities[char]);
}
