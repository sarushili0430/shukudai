// One sync, then a summary of counts, time and cost. Prints no message text.
import { createRunner, loadConfig } from "./config.ts";
import { openDb, recentRuns } from "./db.ts";
import { runSync } from "./jobs/sync.ts";

const config = loadConfig(process.env);
const db = openDb(config.dbPath);
const out = await runSync({ db, runner: createRunner(config), now: Date.now });
const run = recentRuns(db, 1)[0]!;
const created = db
	.prepare("SELECT kind, status, count(*) AS n FROM tickets WHERE created_at >= ? GROUP BY kind, status ORDER BY kind")
	.all(run.startedAt);

const usd = (v: number | null) => (v === null ? "-" : `$${v.toFixed(4)}`);
const sec = (v: number | null) => (v === null ? "-" : `${(v / 1000).toFixed(1)}s`);
console.log(`db: ${config.dbPath}`);
console.log(`run ${run.id}: ${run.status}${run.error ? ` (${run.error})` : ""}`);
console.log(`window: ${new Date(run.searchedAfter * 1000).toISOString()} .. ${run.searchedUntil ? new Date(run.searchedUntil * 1000).toISOString() : "-"}`);
console.log(`items found ${run.itemsFound ?? "-"}, tickets created ${run.ticketsCreated ?? "-"}, auto_done ${run.autoDone ?? "-"}, drafted ${run.drafted ?? "-"}`);
console.log(`collect ${sec(run.collectDurationMs)} ${usd(run.collectCostUsd)}, draft ${sec(run.draftDurationMs)} ${usd(run.draftCostUsd)}, wall ${sec((run.finishedAt ?? Date.now()) - run.startedAt)}`);
console.table(created);
process.exit(out.ok ? 0 : 1);
