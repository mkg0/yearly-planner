import { defineConfig } from 'vite';

// The development server, for working on the code. It keeps the plan in the browser.
// It has its own port so that it never stands in for the real server (server.js, port 5173):
// browser storage is tied to the address, and the two must not share it.
export default defineConfig({
  server: { port: 5174, strictPort: true },
  preview: { port: 5174, strictPort: true },
});
