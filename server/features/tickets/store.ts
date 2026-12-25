import type { SQLInputValue } from "node:sqlite";
import { numOrNull, sqlList, str, strOrNull, tx, type Db, type Row } from "../../db.ts";
import { recordEvent, type JudgementSource } from "./history.ts";
import { keptSince, listedSince } from "../../retention.ts";
import { parseChannelId, parseSlackTs, parseUserId, tsToMs, type SlackMessage } from "../../slack.ts";
import {
	CLAIMS_CONVERSATION,
	DRAFT_EDITABLE,
	SYNC_OWNED,
	TICKET_STATUSES,
	conversationKey,
	parseTicketId,
	replyTarget,
	ticketKey,
	transition,
	type PendingResearch,
	type Research,
	type Ticket,
	type TicketEvent,
	type TicketId,
	type TicketPatch,
	type TicketStatus,
} from "./ticket.ts";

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
		draftAuthor: strOrNull(r.draft_author!) as Ticket["draftAuthor"],
		research: r.research_json === null ? null : (JSON.parse(str(r.research_json!)) as Research),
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
	const row = db.prepare("SELECT * FROM tickets WHERE id = ?").get(id);
	return row ? rowToTicket(row) : null;
}

export function ticketsWithStatus(db: Db, statuses: readonly TicketStatus[]): Ticket[] {
	const rows = db
		.prepare(`SELECT * FROM tickets WHERE status IN (${statuses.map(() => "?").join(",")}) ORDER BY received_at`)
		.all(...statuses);
	return rows.map(rowToTicket);
}

// Statuses that wait for nothing from me. A ticket in one leaves the list, and later the database, with age.
const SETTLED: readonly TicketStatus[] = ["not_needed", "sent", "dismissed", "auto_done"];

export function listTickets(db: Db, now: number): Ticket[] {
	const live = ticketsWithStatus(db, TICKET_STATUSES.filter((s) => !SETTLED.includes(s)));
	const settled = db
		.prepare(`SELECT * FROM tickets WHERE status IN (${sqlList(SETTLED)}) AND updated_at >= ? ORDER BY updated_at DESC`)
		.all(listedSince(now));
	return [...live, ...settled.map(rowToTicket)];
}

// Every message a ticket holds, as its trigger or in its context.
const messagesOf = (where = "") => `SELECT channel_id, trigger_ts AS ts FROM tickets ${where}
	UNION SELECT channel_id, json_extract(m.value, '$.ts') FROM tickets, json_each(context_json) AS m ${where}`;

// Deletes old settled tickets with their text, and leaves their messages in seen_messages so that they stay settled.
// One the draft step still has to look at again may turn out to need me, so it stays.
export function forgetOldTickets(db: Db, now: number): void {
	const old = `WHERE status IN (${sqlList(SETTLED)}) AND updated_at < ?1 AND NOT (status = 'not_needed' AND needs_redraft = 1)`;
	tx(db, () => {
		db.prepare(`INSERT OR IGNORE INTO seen_messages (channel_id, ts) ${messagesOf(old)}`).run(keptSince(now));
		db.prepare(`DELETE FROM tickets ${old}`).run(keptSince(now));
	});
}

export type ExistingTickets = {
	// ticketKey of every message a ticket holds or, before it was forgotten, held.
	keys: ReadonlySet<string>;
	// conversationKey of each ticket in CLAIMS_CONVERSATION, to the ticket that claims it.
	claimed: ReadonlyMap<string, TicketId>;
};

// The conversations of the tickets in the given statuses, each to its latest ticket.
function conversations(db: Db, statuses: readonly TicketStatus[]): Map<string, TicketId> {
	return new Map(ticketsWithStatus(db, statuses).map((t) => [conversationKey(t), t.id]));
}

export function existingTickets(db: Db): ExistingTickets {
	const rows = db
		.prepare(`${messagesOf()} UNION SELECT channel_id, ts FROM seen_messages`)
		.all();
	const keys = rows.map((r) => ticketKey({ channelId: parseChannelId(str(r.channel_id!)), triggerTs: parseSlackTs(str(r.ts!)) }));
	return { keys: new Set(keys), claimed: conversations(db, CLAIMS_CONVERSATION) };
}

type NewTicket = Pick<
	Ticket,
	"channelId" | "channelName" | "channelKind" | "triggerTs" | "threadTs" | "permalink" | "authorId" | "authorName" | "context"
>;

// Returns false when (channel_id, trigger_ts) already exists, so a finished ticket never comes back.
export function insertTicket(db: Db, id: TicketId, t: NewTicket, now: number): boolean {
	const res = db
		.prepare(
			`INSERT INTO tickets (id, channel_id, channel_name, channel_kind, trigger_ts, thread_ts, permalink,
				author_id, author_name, received_at, context_json, status, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'drafting', ?, ?)
			ON CONFLICT (channel_id, trigger_ts) DO NOTHING`,
		)
		.run(
			id,
			t.channelId,
			t.channelName,
			t.channelKind,
			t.triggerTs,
			t.threadTs,
			t.permalink,
			t.authorId,
			t.authorName,
			tsToMs(t.triggerTs),
			JSON.stringify(t.context),
			now,
			now,
		);
	return res.changes === 1;
}

// A thread has one ticket at a time, so a new message in a not_needed one takes that ticket over instead of
// leaving a row behind for every message. A DM without threads never ends, so there each request keeps its own.
export function takeOverIdleThread(db: Db, t: NewTicket, now: number): boolean {
	if (replyTarget(t).threadTs === null) return false;
	const id = conversations(db, ["not_needed"]).get(conversationKey(t));
	if (id === undefined) return false;
	const res = db
		.prepare(
			`UPDATE tickets SET trigger_ts = ?, thread_ts = ?, permalink = ?, author_id = ?, author_name = ?, received_at = ?,
				context_json = ?, needs_redraft = 1, updated_at = ? WHERE id = ? AND status = 'not_needed'`,
		)
		.run(t.triggerTs, t.threadTs, t.permalink, t.authorId, t.authorName, tsToMs(t.triggerTs), JSON.stringify(t.context), now, id);
	return res.changes === 1;
}

const PATCH_COLUMNS: { [K in keyof TicketPatch]-?: string } = {
	status: "status",
	snoozeUntil: "snooze_until",
	lastError: "last_error",
	kind: "kind",
	summary: "summary",
	draft: "draft",
	draftAuthor: "draft_author",
	research: "research_json",
	sentText: "sent_text",
	sentTs: "sent_ts",
	sendMismatch: "send_mismatch",
	needsRedraft: "needs_redraft",
};

const column = (key: keyof TicketPatch, v: unknown): SQLInputValue => {
	if (key === "research") return v === null ? null : JSON.stringify(v);
	return (typeof v === "boolean" ? Number(v) : v) as SQLInputValue;
};

export type ApplyResult =
	| { ok: true; ticket: Ticket }
	| { ok: false; reason: "not_found" | "rejected" | "conflict" | "claimed" };

// Compare-and-set: the UPDATE only lands if the status is still the one the transition was computed from.
// A transition and its row in ticket_events land together. source says where a drafted or redrafted event came from.
export function applyEvent(db: Db, id: TicketId, event: TicketEvent, now: number, source: JudgementSource | null = null): ApplyResult {
	return tx(db, () => applyInTx(db, id, event, now, source));
}

function applyInTx(db: Db, id: TicketId, event: TicketEvent, now: number, source: JudgementSource | null): ApplyResult {
	const current = getTicket(db, id);
	if (!current) return { ok: false, reason: "not_found" };
	const patch = transition(current.status, event);
	if (!patch) return { ok: false, reason: "rejected" };
	// A direct send can pin different text without saving a draft first. Keep its author on failure.
	if (event.type === "send_started" && event.text !== current.draft) patch.draftAuthor = "user";
	// One live ticket per conversation: a ticket coming back (reopen) yields to one that took its place.
	if (!CLAIMS_CONVERSATION.includes(current.status) && CLAIMS_CONVERSATION.includes(patch.status)) {
		const owner = conversations(db, CLAIMS_CONVERSATION).get(conversationKey(current));
		if (owner !== undefined && owner !== id) return { ok: false, reason: "claimed" };
	}
	const entries = Object.entries(patch).filter(([, v]) => v !== undefined) as [keyof TicketPatch, unknown][];
	const sets = entries.map(([k]) => `${PATCH_COLUMNS[k]} = ?`).join(", ");
	const values = entries.map(([k, v]) => column(k, v));
	const res = db
		.prepare(`UPDATE tickets SET ${sets}, updated_at = ? WHERE id = ? AND status = ?`)
		.run(...values, now, id, current.status);
	if (res.changes !== 1) return { ok: false, reason: "conflict" };
	recordEvent(db, { ticketId: id, event, from: current.status, to: patch.status, at: now, source });
	return { ok: true, ticket: getTicket(db, id)! };
}

export function updateDraft(db: Db, id: TicketId, draft: string, now: number): boolean {
	const editable = [...DRAFT_EDITABLE];
	const res = db
		.prepare(
			`UPDATE tickets SET draft = ?, draft_author = 'user', updated_at = ?
			WHERE id = ? AND status IN (${editable.map(() => "?").join(",")})`,
		)
		.run(draft, now, id, ...editable);
	return res.changes === 1;
}

// The conversation moved on, so the summary and the draft are out of date until the draft step looks again.
export function updateContext(db: Db, id: TicketId, context: SlackMessage[], now: number): void {
	db.prepare(
		`UPDATE tickets SET context_json = ?, needs_redraft = 1, updated_at = ? WHERE id = ? AND status IN (${SYNC_OWNED.map(() => "?").join(",")})`,
	).run(JSON.stringify(context), now, id, ...SYNC_OWNED);
}

export function ticketsAwaitingDraft(db: Db): Ticket[] {
	return db
		.prepare(
			`SELECT * FROM tickets WHERE status = 'drafting'
				OR (needs_redraft = 1 AND status IN ('open', 'snoozed', 'not_needed')) ORDER BY received_at`,
		)
		.all()
		.map(rowToTicket);
}

export function ticketsAwaitingResearch(db: Db, limit: number): { ticket: Ticket; pending: PendingResearch }[] {
	return db
		.prepare(
			`SELECT * FROM tickets WHERE json_extract(research_json, '$.status') = 'pending' AND status IN ('open', 'snoozed')
			ORDER BY received_at LIMIT ?`,
		)
		.all(limit)
		.map(rowToTicket)
		.map((ticket) => ({ ticket, pending: ticket.research as PendingResearch }));
}

export function finishResearch(db: Db, id: TicketId, research: Research, now: number): boolean {
	const res = db
		.prepare(
			`UPDATE tickets SET research_json = ?, updated_at = ?
			WHERE id = ? AND json_extract(research_json, '$.status') = 'pending'`,
		)
		.run(JSON.stringify(research), now, id);
	return res.changes === 1;
}
