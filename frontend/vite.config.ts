// Vite settings: React support. Any unknown path (like /verify/SP-…) serves index.html, so QR links open directly.
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
});
