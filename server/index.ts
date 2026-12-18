import { serve } from "@hono/node-server";
import { createApp } from "./api.ts";
import { createRunner, loadConfig } from "./config.ts";
import { failInterruptedRuns, openDb } from "./db.ts";
import { reconcileSending } from "./jobs/send.ts";
import { createSyncer } from "./jobs/sync.ts";

const config = loadConfig(process.env);
const db = openDb(config.dbPath);
const runner = createRunner(config);
const now = Date.now;

failInterruptedRuns(db, now());
const syncer = createSyncer({ db, runner, now });

const app = createApp({
	db,
	runner,
	syncer,
	now,
	allowedHosts: [`127.0.0.1:${config.port}`, `localhost:${config.port}`],
	staticRoot: config.staticRoot,
	mode: config.fake ? "fake" : "real",
	intervalMs: config.intervalMs,
});

serve({ fetch: app.fetch, hostname: "127.0.0.1", port: config.port }, (info) => {
	console.log(`shukudai ${config.fake ? "(fake claude) " : ""}listening on http://127.0.0.1:${info.port}`);
});

function kick() {
	syncer
		.trigger()
		?.then((out) => console.log(`sync run ${out.runId}: ${out.ok ? "ok" : "failed"}${out.error ? ` (${out.error})` : ""}`))
		.catch((err) => console.error("sync crashed", err));
}

// Finish sends a previous process left in sending before the first sync.
reconcileSending(db, runner, now)
	.catch((err) => console.error("reconcile failed", err))
	.finally(kick);
setInterval(kick, config.intervalMs);
