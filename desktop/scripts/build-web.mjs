// The desktop app carries its own copy of the interface, so it opens files with no
// server at all. This builds that copy into desktop/dist, with the server's address
// (used only for sign-in and the optional upload) baked in.
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const frontend = fileURLToPath(new URL('../../frontend/', import.meta.url));
const env = { ...process.env, VITE_API_URL: process.env.VITE_API_URL || 'https://quarcnet0.tail84500c.ts.net:4012' };
execSync('npm run build -- --outDir ../desktop/dist --emptyOutDir', { cwd: frontend, stdio: 'inherit', env });
