// Vercel entry point: the whole app (pages, API, docs) is served by the Express app.
//
// The Postgres driver is required here, at the top level, on purpose. The app loads it lazily
// inside db/pg.js, and the host's file tracing stopped bundling it once the server moved to
// compiled TypeScript: the deployment then answered "Cannot find module 'pg'" on /health even
// though pg is a declared dependency. Requiring it from the traced entry keeps it in the function.
require("pg");
module.exports = require("./server");
