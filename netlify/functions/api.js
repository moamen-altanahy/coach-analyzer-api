// Netlify entry point: wraps the same Express app used by `npm start`.
const path = require("path");
const fs = require("fs");
if (!process.env.DB_PATH) {
  const root = process.env.LAMBDA_TASK_ROOT || process.cwd();
  const c = [path.join(root, "db", "coach.db"), path.join(process.cwd(), "db", "coach.db")];
  process.env.DB_PATH = c.find((p) => fs.existsSync(p)) || c[0];
}
process.env.APP_ROOT = process.env.APP_ROOT || (process.env.LAMBDA_TASK_ROOT || process.cwd());
const serverless = require("serverless-http");
const app = require("../../api/server.js");
module.exports.handler = serverless(app);
