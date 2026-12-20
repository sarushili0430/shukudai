// One sync, then a summary of counts, time and cost. Prints no message text. Refuses while another sync runs.
import { createRunner, loadConfig } from "../../config.ts";
import { openDb } from "../../db.ts";
import { runReport } from "./report.ts";
import { recentRuns } from "./runs.ts";
import { runSync } from "./sync.ts";

const config = loadConfig(process.env);
const db = openDb(config.dbPath);
const out = await runSync({
	db,
	runner: createRunner(config),
	now: Date.now,
	syncTimeoutMs: config.syncTimeoutMs,
	researchPerSync: config.researchPerSync,
});
if (out.kind === "busy") {
	const { runId, pid, startedAt } = out.heldBy;
	console.error(`refused: sync run ${runId} (pid ${pid}) started ${new Date(startedAt).toISOString()} is still in progress`);
	process.exit(2);
}
const run = recentRuns(db, 1)[0]!;
const created = db
	.prepare("SELECT kind, status, count(*) AS n FROM tickets WHERE created_at >= ? GROUP BY kind, status ORDER BY kind")
	.all(run.startedAt);

console.log(`db: ${config.dbPath}`);
console.log(runReport(db, run));
console.table(created);
process.exit(out.ok ? 0 : 1);
