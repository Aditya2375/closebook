// Vercel build: copy the static site into dist/ and leave the API function alone.
import fs from 'node:fs';
import path from 'node:path';

const from = path.join(process.cwd(), 'public');
const to = path.join(process.cwd(), 'dist');
fs.rmSync(to, { recursive: true, force: true });
fs.mkdirSync(to, { recursive: true });
for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
  fs.cpSync(path.join(from, entry.name), path.join(to, entry.name), { recursive: true });
}
console.log(`built ${fs.readdirSync(to).length} files into dist`);
