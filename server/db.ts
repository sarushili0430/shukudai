import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { CLAIMS_CONVERSATION, DRAFT_EDITABLE, SYNC_OWNED, conversationKey, ticketKey, transition } from "./domain/ticket.ts";
import type { TicketEvent, TicketPatch } from "./domain/ticket.ts";
import {
	CHANNEL_KINDS,
	TICKET_KINDS,
	TICKET_STATUSES,
	parseChannelId,
	parseSlackTs,
	parseTicketId,
	parseUserId,
	tsToMs,
	type SlackMessage,
	type Ticket,
	type TicketId,
	type TicketStatus,
	type UserId,
} from "./domain/types.ts";
import type { Breakdown, ExistingTickets, PlannedTicket } from "./domain/unreplied.ts";
import type { SearchWindow } from "./domain/window.ts";

export type Db = DatabaseSync;

const sqlList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(",");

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
	status TEXT NOT NULL CHECK (status IN (${sqlList(TICKET_STATUSES)})),
	snooze_until INTEGER,
	sent_text TEXT,
	sent_ts TEXT,
	send_mismatch INTEGER NOT NULL DEFAULT 0,
	last_error TEXT,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	UNIQUE (channel_id, trigger_ts),
	CHECK ((status = 'snoozed') = (snooze_until IS NOT NULL)),
	CHECK (status <> 'sent' OR sent_ts IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS tickets_status ON tickets (status);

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
	breakdown_json TEXT,
	pid INTEGER
);

-- The parsed claude output behind a run, for explaining it later. Holds message text, so only the latest few stay.
CREATE TABLE IF NOT EXISTS sync_run_raw (
	run_id INTEGER PRIMARY KEY REFERENCES sync_runs (id),
	raw_json TEXT NOT NULL
);
`;

// Columns added after the first release. CREATE TABLE IF NOT EXISTS leaves an existing table as it was.
const ADDED_COLUMNS = [
	["sync_runs", "breakdown_json", "TEXT"],
	["sync_runs", "pid", "INTEGER"],
] as const;

function addMissingColumns(db: Db): void {
	for (const [table, column, type] of ADDED_COLUMNS) {
		const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
		if (!columns.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
	}
}

export const RAW_RUNS_KEPT = 20;

export function openDb(path: string): Db {
	if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
	const db = new DatabaseSync(path);
	db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
	db.exec(SCHEMA);
	addMissingColumns(db);
	return db;
}

export function tx<T>(db: Db, fn: () => T): T {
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

type Row = Record<string, SQLInputValue>;

const str = (v: SQLInputValue) => v as string;
const strOrNull = (v: SQLInputValue) => (v === null ? null : (v as string));
const numOrNull = (v: SQLInputValue) => (v === null ? null : Number(v));

function rowToTicket(r: Row): Ticket {
	return {
		id: parseTicketId(str(r.id!)),
		channelId: parseChannelId(str(r.channel_id!)),
		channelName: str(r.channel_name!),
		channelKind: str(r.channel_kind!) as Ticket["channelKind"],
		triggerTs: parseSlackTs(str(r.trigger_ts!)),
		threadTs: r.thread_ts === null ? null : parseSlackTs(str(r.thread_ts!)),
		permalink: str(r.permalink!),
		authorId: parseUserId(str(r.author_id!)),
		authorName: str(r.author_name!),
		receivedAt: Number(r.received_at),
		context: JSON.parse(str(r.context_json!)) as SlackMessage[],
		kind: strOrNull(r.kind!) as Ticket["kind"],
		summary: strOrNull(r.summary!),
		draft: strOrNull(r.draft!),
		status: str(r.status!) as TicketStatus,
		snoozeUntil: numOrNull(r.snooze_until!),
		sentText: strOrNull(r.sent_text!),
		sentTs: r.sent_ts === null ? null : parseSlackTs(str(r.sent_ts!)),
		sendMismatch: Number(r.send_mismatch) === 1,
		lastError: strOrNull(r.last_error!),
		createdAt: Number(r.created_at),
		updatedAt: Number(r.updated_at),
	};
}

export function getTicket(db: Db, id: TicketId): Ticket | null {
	const row = db.prepare("SELECT * FROM tickets WHERE id = ?").get(id) as Row | undefined;
	return row ? rowToTicket(row) : null;
}

export function ticketsWithStatus(db: Db, statuses: readonly TicketStatus[]): Ticket[] {
	const rows = db
		.prepare(`SELECT * FROM tickets WHERE status IN (${statuses.map(() => "?").join(",")}) ORDER BY received_at`)
		.all(...statuses) as Row[];
	return rows.map(rowToTicket);
}

const TERMINAL = ["sent", "dismissed", "auto_done"] as const;

// Every live ticket plus the most recent finished ones.
export function listTickets(db: Db, finishedLimit = 100): Ticket[] {
	const live = ticketsWithStatus(db, TICKET_STATUSES.filter((s) => !(TERMINAL as readonly string[]).includes(s)));
	const done = db
		.prepare(`SELECT * FROM tickets WHERE status IN (${sqlList(TERMINAL)}) ORDER BY updated_at DESC LIMIT ?`)
		.all(finishedLimit) as Row[];
	return [...live, ...done.map(rowToTicket)];
}

export function existingTickets(db: Db): ExistingTickets {
	const rows = db.prepare("SELECT id, channel_id, channel_kind, trigger_ts, thread_ts, status FROM tickets").all() as Row[];
	const keys = new Set<string>();
	const claimed = new Map<string, TicketId>();
	for (const r of rows) {
		const located = {
			channelId: parseChannelId(str(r.channel_id!)),
			channelKind: str(r.channel_kind!) as Ticket["channelKind"],
			triggerTs: parseSlackTs(str(r.trigger_ts!)),
			threadTs: r.thread_ts === null ? null : parseSlackTs(str(r.thread_ts!)),
		};
		keys.add(ticketKey(located));
		if (CLAIMS_CONVERSATION.includes(str(r.status!) as TicketStatus)) {
			claimed.set(conversationKey(located), parseTicketId(str(r.id!)));
		}
	}
	return { keys, claimed };
}

// Returns false when (channel_id, trigger_ts) already exists, so a finished ticket never comes back.
export function insertTicket(db: Db, id: TicketId, planned: PlannedTicket, now: number): boolean {
	const { item, trigger } = planned;
	const res = db
		.prepare(
			`INSERT INTO tickets (id, channel_id, channel_name, channel_kind, trigger_ts, thread_ts, permalink,
				author_id, author_name, received_at, context_json, status, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'drafting', ?, ?)
			ON CONFLICT (channel_id, trigger_ts) DO NOTHING`,
		)
		.run(
			id,
			item.channelId,
			item.channelName,
			item.channelKind,
			item.triggerTs,
			item.threadTs,
			item.permalink,
			trigger.userId,
			item.authorName,
			tsToMs(item.triggerTs),
			JSON.stringify(item.context),
			now,
			now,
		);
	return res.changes === 1;
}

const PATCH_COLUMNS: { [K in keyof TicketPatch]-?: string } = {
	status: "status",
	snoozeUntil: "snooze_until",
	lastError: "last_error",
	kind: "kind",
	summary: "summary",
	draft: "draft",
	sentText: "sent_text",
	sentTs: "sent_ts",
	sendMismatch: "send_mismatch",
};

export type ApplyResult =
	| { ok: true; ticket: Ticket }
	| { ok: false; reason: "not_found" | "rejected" | "conflict" | "claimed" };

// Compare-and-set: the UPDATE only lands if the status is still the one the transition was computed from.
export function applyEvent(db: Db, id: TicketId, event: TicketEvent, now: number): ApplyResult {
	const current = getTicket(db, id);
	if (!current) return { ok: false, reason: "not_found" };
	const patch = transition(current.status, event);
	if (!patch) return { ok: false, reason: "rejected" };
	// One live ticket per conversation: a ticket coming back (reopen) yields to one that took its place.
	if (!CLAIMS_CONVERSATION.includes(current.status) && CLAIMS_CONVERSATION.includes(patch.status)) {
		const owner = existingTickets(db).claimed.get(conversationKey(current));
		if (owner !== undefined && owner !== id) return { ok: false, reason: "claimed" };
	}
	const entries = Object.entries(patch).filter(([, v]) => v !== undefined) as [keyof TicketPatch, unknown][];
	const sets = entries.map(([k]) => `${PATCH_COLUMNS[k]} = ?`).join(", ");
	const values = entries.map(([, v]) => (typeof v === "boolean" ? Number(v) : v) as SQLInputValue);
	const res = db
		.prepare(`UPDATE tickets SET ${sets}, updated_at = ? WHERE id = ? AND status = ?`)
		.run(...values, now, id, current.status);
	if (res.changes !== 1) return { ok: false, reason: "conflict" };
	return { ok: true, ticket: getTicket(db, id)! };
}

export function updateDraft(db: Db, id: TicketId, draft: string, now: number): boolean {
	const editable = [...DRAFT_EDITABLE];
	const res = db
		.prepare(`UPDATE tickets SET draft = ?, updated_at = ? WHERE id = ? AND status IN (${editable.map(() => "?").join(",")})`)
		.run(draft, now, id, ...editable);
	return res.changes === 1;
}

export function updateContext(db: Db, id: TicketId, context: SlackMessage[], now: number): void {
	db.prepare(
		`UPDATE tickets SET context_json = ?, updated_at = ? WHERE id = ? AND status IN (${SYNC_OWNED.map(() => "?").join(",")})`,
	).run(JSON.stringify(context), now, id, ...SYNC_OWNED);
}

// ---- sync_runs

export type SyncRun = {
	id: number;
	startedAt: number;
	finishedAt: number | null;
	status: "running" | "ok" | "failed";
	error: string | null;
	searchedAfter: number;
	searchedUntil: number | null;
	itemsFound: number | null;
	ticketsCreated: number | null;
	autoDone: number | null;
	snoozesExpired: number | null;
	drafted: number | null;
	collectCostUsd: number | null;
	collectDurationMs: number | null;
	draftCostUsd: number | null;
	draftDurationMs: number | null;
	breakdown: Breakdown | null;
	pid: number | null;
};

function rowToRun(r: Row): SyncRun {
	return {
		id: Number(r.id),
		startedAt: Number(r.started_at),
		finishedAt: numOrNull(r.finished_at!),
		status: str(r.status!) as SyncRun["status"],
		error: strOrNull(r.error!),
		searchedAfter: Number(r.searched_after),
		searchedUntil: numOrNull(r.searched_until!),
		itemsFound: numOrNull(r.items_found!),
		ticketsCreated: numOrNull(r.tickets_created!),
		autoDone: numOrNull(r.auto_done!),
		snoozesExpired: numOrNull(r.snoozes_expired!),
		drafted: numOrNull(r.drafted!),
		collectCostUsd: numOrNull(r.collect_cost_usd!),
		collectDurationMs: numOrNull(r.collect_duration_ms!),
		draftCostUsd: numOrNull(r.draft_cost_usd!),
		draftDurationMs: numOrNull(r.draft_duration_ms!),
		breakdown: r.breakdown_json === null ? null : (JSON.parse(str(r.breakdown_json!)) as Breakdown),
		pid: numOrNull(r.pid!),
	};
}

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

// A sync is in progress until finished_at is set; status turns ok before the draft phase ends. An unfinished
// run holds the lock while its process lives and it is younger than staleMs. A crash leaves a row that fails
// either test, so the next sync takes over at once.
const holdsLock = (r: SyncRun, now: number, staleMs: number) =>
	r.finishedAt === null && r.pid !== null && now - r.startedAt < staleMs && pidAlive(r.pid);

const unfinishedRuns = (db: Db) =>
	(db.prepare("SELECT * FROM sync_runs WHERE finished_at IS NULL").all() as Row[]).map(rowToRun);

export const syncLockHolder = (db: Db, now: number, staleMs: number): SyncRun | null =>
	unfinishedRuns(db).find((r) => holdsLock(r, now, staleMs)) ?? null;

export type SyncStart = { runId: number; window: SearchWindow } | { heldBy: SyncRun };

// Check and insert in one write transaction, so two processes cannot both start a run.
export function startSyncRun(
	db: Db,
	now: number,
	staleMs: number,
	windowFrom: (lastSearchedUntil: number | null) => SearchWindow,
): SyncStart {
	return tx(db, () => {
		const unfinished = unfinishedRuns(db);
		const holder = unfinished.find((r) => holdsLock(r, now, staleMs));
		if (holder) return { heldBy: holder };
		for (const r of unfinished) {
			db.prepare(
				`UPDATE sync_runs SET finished_at = ?, status = CASE status WHEN 'running' THEN 'failed' ELSE status END,
					error = coalesce(error, 'interrupted') WHERE id = ?`,
			).run(now, r.id);
		}
		const window = windowFrom(lastSearchedUntil(db));
		const res = db
			.prepare("INSERT INTO sync_runs (started_at, status, searched_after, pid) VALUES (?, 'running', ?, ?)")
			.run(now, window.afterSec, process.pid);
		return { runId: Number(res.lastInsertRowid), window };
	});
}

export function recordSnoozesExpired(db: Db, runId: number, n: number): void {
	db.prepare("UPDATE sync_runs SET snoozes_expired = ? WHERE id = ?").run(n, runId);
}

export function recordCollectFailure(db: Db, runId: number, now: number, error: string, cost: number, ms: number): void {
	db.prepare(
		`UPDATE sync_runs SET status = 'failed', finished_at = ?, error = ?, collect_cost_usd = ?, collect_duration_ms = ?
		WHERE id = ?`,
	).run(now, error, cost, ms, runId);
}

export function recordCollectSuccess(
	db: Db,
	runId: number,
	r: {
		myUserId: UserId;
		searchedUntil: number;
		breakdown: Breakdown;
		ticketsCreated: number;
		autoDone: number;
		cost: number;
		ms: number;
	},
): void {
	db.prepare(
		`UPDATE sync_runs SET status = 'ok', my_user_id = ?, searched_until = ?, items_found = ?, breakdown_json = ?,
			tickets_created = ?, auto_done = ?, collect_cost_usd = ?, collect_duration_ms = ? WHERE id = ?`,
	).run(
		r.myUserId,
		r.searchedUntil,
		r.breakdown.total,
		JSON.stringify(r.breakdown),
		r.ticketsCreated,
		r.autoDone,
		r.cost,
		r.ms,
		runId,
	);
}

export function recordRaw(db: Db, runId: number, raw: unknown): void {
	db.prepare("INSERT OR REPLACE INTO sync_run_raw (run_id, raw_json) VALUES (?, ?)").run(runId, JSON.stringify(raw));
	db.prepare(
		"DELETE FROM sync_run_raw WHERE run_id NOT IN (SELECT run_id FROM sync_run_raw ORDER BY run_id DESC LIMIT ?)",
	).run(RAW_RUNS_KEPT);
}

export function getRaw(db: Db, runId: number): unknown {
	const row = db.prepare("SELECT raw_json FROM sync_run_raw WHERE run_id = ?").get(runId) as Row | undefined;
	return row ? JSON.parse(str(row.raw_json!)) : null;
}

export function recordDraft(
	db: Db,
	runId: number,
	now: number,
	r: { drafted: number; cost: number; ms: number; error: string | null },
): void {
	db.prepare(
		`UPDATE sync_runs SET finished_at = ?, drafted = ?, draft_cost_usd = ?, draft_duration_ms = ?, error = ? WHERE id = ?`,
	).run(now, r.drafted, r.cost, r.ms, r.error, runId);
}

export function lastSearchedUntil(db: Db): number | null {
	const row = db
		.prepare("SELECT searched_until FROM sync_runs WHERE status = 'ok' ORDER BY id DESC LIMIT 1")
		.get() as Row | undefined;
	return row ? numOrNull(row.searched_until!) : null;
}

export function myUserId(db: Db): UserId | null {
	const row = db
		.prepare("SELECT my_user_id FROM sync_runs WHERE status = 'ok' ORDER BY id DESC LIMIT 1")
		.get() as Row | undefined;
	return row?.my_user_id ? parseUserId(str(row.my_user_id)) : null;
}

export function recentRuns(db: Db, limit = 20): SyncRun[] {
	return (db.prepare("SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?").all(limit) as Row[]).map(rowToRun);
}

export function failRun(db: Db, runId: number, now: number, error: string): void {
	db.prepare("UPDATE sync_runs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?").run(now, error, runId);
}
