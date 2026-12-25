import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { TICKET_KINDS, TICKET_STATUSES } from "./features/tickets/ticket.ts";
import { TODO_STATUSES } from "./features/todos/todo.ts";
import { CHANNEL_KINDS, parseUserId, type UserId } from "./slack.ts";

export type Db = DatabaseSync;

export const sqlList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(",");

// Existing drafts have no reliable author. Leave them NULL when migrating.
const DRAFT_AUTHOR = "TEXT CHECK (draft_author IN ('ai', 'user'))";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tickets (
	id TEXT PRIMARY KEY,
	channel_id TEXT NOT NULL,
	channel_name TEXT NOT NULL,
	channel_kind TEXT NOT NULL CHECK (channel_kind IN (${sqlList(CHANNEL_KINDS)})),
	trigger_ts TEXT NOT NULL,
	thread_ts TEXT,
	permalink TEXT NOT NULL,
	author_id TEXT NOT NULL,
	author_name TEXT NOT NULL,
	received_at INTEGER NOT NULL,
	context_json TEXT NOT NULL,
	kind TEXT CHECK (kind IN (${sqlList(TICKET_KINDS)})),
	summary TEXT,
	draft TEXT,
	draft_author ${DRAFT_AUTHOR},
	research_json TEXT,
	status TEXT NOT NULL CHECK (status IN (${sqlList(TICKET_STATUSES)})),
	snooze_until INTEGER,
	sent_text TEXT,
	sent_ts TEXT,
	send_mismatch INTEGER NOT NULL DEFAULT 0,
	last_error TEXT,
	needs_redraft INTEGER NOT NULL DEFAULT 0,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	UNIQUE (channel_id, trigger_ts),
	CHECK ((status = 'snoozed') = (snooze_until IS NOT NULL)),
	CHECK (status <> 'sent' OR sent_ts IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS tickets_status ON tickets (status);

-- Messages whose ticket was forgotten: only where and when, never text. Keeps any later search from filing them again.
CREATE TABLE IF NOT EXISTS seen_messages (
	channel_id TEXT NOT NULL,
	ts TEXT NOT NULL,
	PRIMARY KEY (channel_id, ts)
) WITHOUT ROWID;

-- Todos I write down myself. Added after the first release, so an existing database gains the table on its next start.
CREATE TABLE IF NOT EXISTS todos (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL CHECK (title <> ''),
	status TEXT NOT NULL CHECK (status IN (${sqlList(TODO_STATUSES)})),
	snooze_until INTEGER,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	routine_id TEXT,
	routine_day TEXT,
	deleted_at INTEGER,
	CHECK ((status = 'snoozed') = (snooze_until IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS todos_status ON todos (status);

-- Todos that come back every weekday. Each day's one is a todos row with this id in routine_id.
CREATE TABLE IF NOT EXISTS routines (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL CHECK (title <> ''),
	created_at INTEGER NOT NULL,
	deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS sync_runs (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	started_at INTEGER NOT NULL,
	finished_at INTEGER,
	status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
	error TEXT,
	my_user_id TEXT,
	searched_after INTEGER NOT NULL,
	searched_until INTEGER,
	items_found INTEGER,
	tickets_created INTEGER,
	auto_done INTEGER,
	snoozes_expired INTEGER,
	drafted INTEGER,
	collect_cost_usd REAL,
	collect_duration_ms INTEGER,
	draft_cost_usd REAL,
	draft_duration_ms INTEGER,
	researched INTEGER,
	research_cost_usd REAL,
	research_duration_ms INTEGER,
	breakdown_json TEXT,
	pid INTEGER
);

-- The days the catch-up on @channel and @here goes through. Empty until the first sync that lays them out.
CREATE TABLE IF NOT EXISTS broadcast_days (
	after_sec INTEGER PRIMARY KEY,
	before_sec INTEGER NOT NULL,
	attempts INTEGER NOT NULL DEFAULT 0,
	done_at INTEGER,
	error TEXT
);

-- What the draft step said about a ticket, one row per answer, with everything it was given. Unlike the ticket, a row is
-- never overwritten or deleted, so it can be judged later. Only for evaluation: no route reads this table or the next.
CREATE TABLE IF NOT EXISTS judgements (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	ticket_id TEXT NOT NULL,
	at INTEGER NOT NULL,
	input_json TEXT NOT NULL,
	kind TEXT NOT NULL CHECK (kind IN (${sqlList(TICKET_KINDS)})),
	summary TEXT NOT NULL,
	draft TEXT NOT NULL,
	research TEXT,
	-- 0 when the ticket kept the text I had written instead of this draft.
	draft_used INTEGER NOT NULL,
	model TEXT NOT NULL,
	prompt_hash TEXT NOT NULL
);

-- What then happened to the ticket, one row per transition. What it says about a judgement is decided in history.ts.
CREATE TABLE IF NOT EXISTS ticket_events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	ticket_id TEXT NOT NULL,
	at INTEGER NOT NULL,
	type TEXT NOT NULL,
	from_status TEXT NOT NULL,
	to_status TEXT NOT NULL,
	-- Set on drafted and redrafted.
	judgement_id INTEGER REFERENCES judgements (id),
	-- What I wrote: the text I pressed send on, or my replies found in Slack.
	texts_json TEXT
);
CREATE INDEX IF NOT EXISTS ticket_events_ticket ON ticket_events (ticket_id, id);

-- The parsed claude output behind a run, for explaining it later. Holds message text, so only the latest few stay.
CREATE TABLE IF NOT EXISTS sync_run_raw (
	run_id INTEGER PRIMARY KEY REFERENCES sync_runs (id),
	raw_json TEXT NOT NULL
);
`;

// Columns added after the first release. CREATE TABLE IF NOT EXISTS leaves an existing table as it was.
const ADDED_COLUMNS = [
	["tickets", "draft_author", DRAFT_AUTHOR],
	["tickets", "research_json", "TEXT"],
	["tickets", "needs_redraft", "INTEGER NOT NULL DEFAULT 0"],
	["todos", "routine_id", "TEXT"],
	["todos", "routine_day", "TEXT"],
	["todos", "deleted_at", "INTEGER"],
	["sync_runs", "breakdown_json", "TEXT"],
	["sync_runs", "pid", "INTEGER"],
	["sync_runs", "researched", "INTEGER"],
	["sync_runs", "research_cost_usd", "REAL"],
	["sync_runs", "research_duration_ms", "INTEGER"],
] as const;

function addMissingColumns(db: Db): void {
	for (const [table, column, type] of ADDED_COLUMNS) {
		const columns = db.prepare(`PRAGMA table_info(${table})`).all();
		if (!columns.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
	}
}

// Indexes over added columns, so they come after those columns exist.
const LATE_INDEXES = "CREATE UNIQUE INDEX IF NOT EXISTS todos_routine_day ON todos (routine_id, routine_day);";

export function openDb(path: string): Db {
	if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
	const db = new DatabaseSync(path);
	db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
	db.exec(SCHEMA);
	addMissingColumns(db);
	db.exec(LATE_INDEXES);
	return db;
}

// Inside another tx, fn is part of that one.
export function tx<T>(db: Db, fn: () => T): T {
	if (db.isTransaction) return fn();
	db.exec("BEGIN IMMEDIATE");
	try {
		const out = fn();
		db.exec("COMMIT");
		return out;
	} catch (err) {
		db.exec("ROLLBACK");
		throw err;
	}
}

export type Row = Record<string, SQLOutputValue>;

export const str = (v: SQLOutputValue) => v as string;
export const strOrNull = (v: SQLOutputValue) => (v === null ? null : (v as string));
export const numOrNull = (v: SQLOutputValue) => (v === null ? null : Number(v));

// My Slack user id, from the latest successful sync. Here rather than in features/sync because send reads it too.
export function myUserId(db: Db): UserId | null {
	const row = db
		.prepare("SELECT my_user_id FROM sync_runs WHERE status = 'ok' ORDER BY id DESC LIMIT 1")
		.get();
	return row?.my_user_id ? parseUserId(str(row.my_user_id)) : null;
}
