// The TypeScript source lives in src/ and compiles to dist/. This copies the compiled files to the
// paths the app, the tests and the host already use: api/server.js and lib/.
// Only the compiled .js files move: api/openapi.json, api/docs.html and api/index.js are not built
// from TypeScript and are left exactly where they are.
import { copyFileSync, cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const from = 'dist/api';
const to = 'api';
mkdirSync(to, { recursive: true });
for (const name of readdirSync(from)) {
  if (name.endsWith('.js')) copyFileSync(join(from, name), join(to, name));
}

rmSync('lib', { recursive: true, force: true });
cpSync('dist/lib', 'lib', { recursive: true });

console.log('copied the compiled output to api/*.js and lib/');
