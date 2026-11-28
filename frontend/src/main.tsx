// Starts React and picks the page from the URL: /verify or /verify/SP-… → Verify page, anything else → Demo console.
// No router library: two pages do not need one.
import { createRoot } from 'react-dom/client';
import { DemoConsole } from './DemoConsole';
import { VerifyPage } from './VerifyPage';

const path = window.location.pathname;
const isVerify = path.startsWith('/verify');
const certNo = isVerify ? decodeURIComponent(path.split('/')[2] ?? '') : '';

createRoot(document.getElementById('root')!).render(
  <>
    <nav>
      <a href="/verify">Verify certificate</a>
      <a href="/">Demo console</a>
    </nav>
    <main>{isVerify ? <VerifyPage initialCertNo={certNo} /> : <DemoConsole />}</main>
  </>,
);
