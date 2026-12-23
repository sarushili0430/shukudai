import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createOnlineCheck, createRunner, loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { reconcileSending } from "./features/send/send.ts";
import { createSyncer } from "./features/sync/sync.ts";

const config = loadConfig(process.env);
const db = openDb(config.dbPath);
const runner = createRunner(config);
const now = Date.now;

const syncer = createSyncer({
	db,
	runner,
	online: createOnlineCheck(config),
	now,
	syncTimeoutMs: config.syncTimeoutMs,
	researchPerSync: config.researchPerSync,
});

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

// Offline is tried again every 30 seconds, and logged only the first time.
let offlineLogged = false;

function kick() {
	syncer
		.trigger()
		?.then((out) => {
			if (out.kind === "offline") {
				if (!offlineLogged) console.log("offline: sync waits for a connection");
				offlineLogged = true;
				return;
			}
			offlineLogged = false;
			console.log(
				out.kind === "busy"
					? `sync skipped: run ${out.heldBy.runId} (pid ${out.heldBy.pid}) is still in progress`
					: `sync run ${out.runId}: ${out.ok ? "ok" : "failed"}${out.error ? ` (${out.error})` : ""}`,
			);
		})
		.catch((err) => console.error("sync crashed", err));
}

// Finish sends a previous process left in sending before the first sync.
reconcileSending(db, runner, now)
	.catch((err) => console.error("reconcile failed", err))
	.finally(kick);
setInterval(kick, config.intervalMs);
// Offline, look for the connection more often than that, so sync starts soon after it is back.
setInterval(() => {
	if (syncer.offline()) kick();
}, 30_000);

// 宿題.app runs the server with a pipe on stdin, in its own process group. The pipe closes when the app quits or crashes;
// stopping the whole process group then takes any claude run down with the server.
if (config.exitWithStdin) {
	process.stdin.on("end", () => process.kill(-process.pid, "SIGTERM")).resume();
}
