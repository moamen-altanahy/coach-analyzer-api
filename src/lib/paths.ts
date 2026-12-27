import fs from 'node:fs';
import path from 'node:path';

// The project root, found rather than assumed: the same source runs from src/ (Jest and the
// typecheck) and from lib/ (the compiled app), and both have to read status.json and docs/ from
// the repository root. Walking up to the nearest package.json gives the same answer in each.
export function repoRoot(start: string = __dirname): string {
  let dir = start;
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return start;
}
