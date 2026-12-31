import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // Auth0 allows only the exact address you listed, so stop rather than move to another port.
  server: { host: 'localhost', port: 5173, strictPort: true },
});
