import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "./db.ts";
import { listAiDrafts } from "./features/tickets/draft-log.ts";
import { getTicket, updateDraft } from "./features/tickets/store.ts";
import { parseTicketId } from "./features/tickets/ticket.ts";
import { insertTodo, listTodos } from "./features/todos/store.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempPath(): string {
	const dir = mkdtempSync(join(tmpdir(), "shukudai-db-"));
	dirs.push(dir);
	return join(dir, "old.db");
}

describe("openDb", () => {
	it("preserves old draft text without guessing its author, then remembers an edit across restarts", () => {
		const path = tempPath();
		const id = parseTicketId("00000000-0000-4000-8000-000000000001");
		const old = openDb(path);
		old.exec("ALTER TABLE tickets DROP COLUMN draft_author");
		old.prepare(
			`INSERT INTO tickets (id, channel_id, channel_name, channel_kind, trigger_ts, permalink, author_id,
				author_name, received_at, context_json, kind, draft, status, created_at, updated_at)
				VALUES (?, 'C1', 'dev', 'channel', '1.0', 'https://x', 'U1', 'a', 1, '[]', 'reply', ?, 'open', 1, 1)`,
		).run(id, "移行前の案");
		old.close();

		const db = openDb(path);
		expect(getTicket(db, id)).toMatchObject({ draft: "移行前の案", draftAuthor: null });
		expect(updateDraft(db, id, "直した文面", 2)).toBe(true);
		db.close();

		const reopened = openDb(path);
		expect(getTicket(reopened, id)).toMatchObject({ draft: "直した文面", draftAuthor: "user" });
		reopened.close();
	});

	it("adds new sync_runs columns to a database made before they existed, keeping its rows", () => {
		const path = tempPath();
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

	it("adds repeating, deleting and redrafting to a database from before them, keeping its rows", () => {
		const path = tempPath();
		const old = openDb(path);
		const todo = insertTodo(old, "請求書を送る", 5);
		old.exec("DROP INDEX todos_routine_day; DROP TABLE routines; ALTER TABLE tickets DROP COLUMN needs_redraft");
		for (const c of ["routine_id", "routine_day", "deleted_at"]) old.exec(`ALTER TABLE todos DROP COLUMN ${c}`);
		old.close();

		const db = openDb(path);
		expect(listTodos(db, 5)).toEqual([todo]);
		expect(insertTodo(db, "日報", 6, true).routineId).not.toBeNull();
		expect(db.prepare("SELECT needs_redraft FROM tickets").all()).toEqual([]);
		db.close();
	});

	it("gives a database from before todos the todos table, keeping its tickets", () => {
		const path = tempPath();
		const before = openDb(path);
		before.exec("DROP TABLE todos");
		before.exec(`INSERT INTO tickets (id, channel_id, channel_name, channel_kind, trigger_ts, permalink, author_id,
			author_name, received_at, context_json, status, created_at, updated_at)
			VALUES ('t1', 'C1', 'dev', 'channel', '1.0', 'https://x', 'U1', 'a', 1, '[]', 'drafting', 1, 1)`);
		before.close();

		const db = openDb(path);
		const todo = insertTodo(db, "請求書を送る", 5);
		expect(listTodos(db, 5)).toEqual([todo]);
		expect(db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual({ n: 1 });
		db.close();
	});

	it("fills ai_drafts from the tickets of a database made before it, without passing my text off as the AI's", () => {
		const path = tempPath();
		const old = openDb(path);
		old.exec("DROP TABLE ai_drafts");
		const add = old.prepare(
			`INSERT INTO tickets (id, channel_id, channel_name, channel_kind, trigger_ts, permalink, author_id, author_name,
				received_at, context_json, kind, draft, draft_author, status, sent_text, sent_ts, created_at, updated_at)
				VALUES (?, 'C1', 'dev', 'channel', ?, 'https://x', 'U1', 'a', 1, '[]', ?, ?, ?, ?, ?, ?, ?, 100)`,
		);
		const id = (n: number) => parseTicketId(`00000000-0000-4000-8000-00000000000${n}`);
		const ticket = (n: number, kind: string | null, draft: string | null, author: string | null, status: string, sent: string | null = null) =>
			add.run(id(n), `${n}.0`, kind, draft, author, status, sent, sent && "9.0", n);
		ticket(1, "reply", "AIの案", "ai", "open");
		ticket(2, "reply", "直した案", "user", "sent", "直した案");
		ticket(3, "reply", "作成元が不明の案", null, "open");
		ticket(4, "none", "", null, "not_needed");
		ticket(5, "reply", "AIの案", "ai", "dismissed");
		ticket(6, null, null, null, "drafting");
		old.close();

		const db = openDb(path);
		const filled = listAiDrafts(db);
		expect(filled.map((d) => [d.ticketId, d.draft, d.sentText, d.kindOverride])).toEqual([
			[id(1), "AIの案", null, null],
			[id(2), null, "直した案", null],
			[id(3), null, null, null],
			[id(4), "", null, null],
			[id(5), "AIの案", null, "dismiss"],
		]);
		expect(filled[1]).toMatchObject({ submittedText: "直した案", sentAt: 100 });
		db.close();

		const again = openDb(path);
		expect(listAiDrafts(again)).toEqual(filled);
		again.close();
	});
});
