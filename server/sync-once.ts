// One sync, then a summary of counts, time and cost. Prints no message text.
import { createRunner, loadConfig } from "./config.ts";
import { openDb, recentRuns } from "./db.ts";
import { runSync } from "./jobs/sync.ts";
import { runReport } from "./report.ts";

const config = loadConfig(process.env);
const db = openDb(config.dbPath);
const out = await runSync({ db, runner: createRunner(config), now: Date.now });
const run = recentRuns(db, 1)[0]!;
const created = db
	.prepare("SELECT kind, status, count(*) AS n FROM tickets WHERE created_at >= ? GROUP BY kind, status ORDER BY kind")
	.all(run.startedAt);

console.log(`db: ${config.dbPath}`);
console.log(runReport(db, run));
console.table(created);
process.exit(out.ok ? 0 : 1);
