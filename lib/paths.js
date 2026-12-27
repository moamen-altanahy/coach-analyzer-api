"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.repoRoot = repoRoot;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
// The project root, found rather than assumed: the same source runs from src/ (Jest and the
// typecheck) and from lib/ (the compiled app), and both have to read status.json and docs/ from
// the repository root. Walking up to the nearest package.json gives the same answer in each.
function repoRoot(start = __dirname) {
    let dir = start;
    for (let i = 0; i < 6; i += 1) {
        if (node_fs_1.default.existsSync(node_path_1.default.join(dir, 'package.json')))
            return dir;
        const up = node_path_1.default.dirname(dir);
        if (up === dir)
            break;
        dir = up;
    }
    return start;
}
