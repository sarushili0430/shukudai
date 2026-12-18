// Where a sync run's messages went: the latest finished run, or the run id given as the first argument.
// Prints counts, times and costs only, never message text.
import { loadConfig } from "../../config.ts";
import { openDb } from "../../db.ts";
import { runReport } from "./report.ts";
import { recentRuns } from "./runs.ts";

const config = loadConfig(process.env);
const db = openDb(config.dbPath);
const wanted = process.argv[2] === undefined ? null : Number(process.argv[2]);
const runs = recentRuns(db, 100);
const run = runs.find((r) => (wanted === null ? r.status !== "running" : r.id === wanted));
if (!run) {
	console.error(wanted === null ? "no finished sync run yet" : `no sync run ${wanted} among the latest 100`);
	process.exit(1);
}
console.log(`db: ${config.dbPath}`);
console.log(runReport(db, run));
