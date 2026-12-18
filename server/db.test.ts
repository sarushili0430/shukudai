import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "./db.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("openDb", () => {
	it("adds new sync_runs columns to a database made before they existed, keeping its rows", () => {
		const dir = mkdtempSync(join(tmpdir(), "shukudai-db-"));
		dirs.push(dir);
		const path = join(dir, "old.db");
		const old = new DatabaseSync(path);
		old.exec(`CREATE TABLE sync_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER NOT NULL,
			finished_at INTEGER, status TEXT NOT NULL, error TEXT, my_user_id TEXT, searched_after INTEGER NOT NULL,
			searched_until INTEGER, items_found INTEGER, tickets_created INTEGER, auto_done INTEGER, snoozes_expired INTEGER,
			drafted INTEGER, collect_cost_usd REAL, collect_duration_ms INTEGER, draft_cost_usd REAL, draft_duration_ms INTEGER)`);
		old.exec("INSERT INTO sync_runs (started_at, status, searched_after) VALUES (1, 'ok', 0)");
		old.close();

		const db = openDb(path);
		const columns = (db.prepare("PRAGMA table_info(sync_runs)").all() as { name: string }[]).map((c) => c.name);
		expect(columns).toContain("breakdown_json");
		expect(db.prepare("SELECT count(*) AS n FROM sync_runs").get()).toEqual({ n: 1 });
		db.close();
		// Opening again is a no-op.
		openDb(path).close();
	});
});
