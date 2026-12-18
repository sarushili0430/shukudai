import { canApply } from "../../server/domain/ticket.ts";
import {
	compareTs,
	type SlackMessage,
	type Ticket,
	type TicketId,
	type TicketKind,
	type TicketStatus,
} from "../../server/domain/types.ts";
import type { Status } from "./api.ts";

export type Tab = "todo" | "snoozed" | "not_needed" | "done";

export const TABS: readonly { id: Tab; label: string }[] = [
	{ id: "todo", label: "未対応" },
	{ id: "snoozed", label: "スヌーズ中" },
	{ id: "not_needed", label: "不要に分類" },
	{ id: "done", label: "完了" },
];

// Every status is listed in exactly one tab.
const TAB_OF: Record<TicketStatus, Tab> = {
	drafting: "todo",
	open: "todo",
	sending: "todo",
	snoozed: "snoozed",
	not_needed: "not_needed",
	sent: "done",
	dismissed: "done",
	auto_done: "done",
};

export const tabOf = (s: TicketStatus) => TAB_OF[s];

// 未対応 and スヌーズ中 group rows by kind. A ticket with no kind is still waiting for its draft.
const KIND_GROUPS: Record<TicketKind | "pending", { label: string; keepEmpty: boolean }> = {
	reply: { label: "返信", keepEmpty: true },
	action: { label: "確認・作業", keepEmpty: true },
	none: { label: "その他", keepEmpty: false },
	pending: { label: "返信案を作成中", keepEmpty: false },
};

export type Group = { label: string; tickets: Ticket[] };

export function groupsFor(tab: Tab, tickets: readonly Ticket[]): Group[] {
	const inTab = tickets.filter((t) => TAB_OF[t.status] === tab);
	if (tab === "done") return [{ label: "", tickets: inTab.sort((a, b) => b.updatedAt - a.updatedAt) }];
	const oldestFirst = inTab.sort((a, b) => a.receivedAt - b.receivedAt);
	if (tab === "not_needed") return [{ label: "", tickets: oldestFirst }];
	const groups: Group[] = [];
	for (const [key, { label, keepEmpty }] of Object.entries(KIND_GROUPS)) {
		const rows = oldestFirst.filter((t) => (t.kind ?? "pending") === key);
		if (keepEmpty || rows.length > 0) groups.push({ label, tickets: rows });
	}
	return groups;
}

export function countsFor(tickets: readonly Ticket[]): Record<Tab, number> {
	const counts: Record<Tab, number> = { todo: 0, snoozed: 0, not_needed: 0, done: 0 };
	for (const t of tickets) counts[TAB_OF[t.status]]++;
	return counts;
}

// The list cursor. index is where the selected row was last seen, so when its ticket leaves the list
// (sent, snoozed, or changed by a poll) the row that took its place is selected.
export type Selection = { id: TicketId | null; index: number };

export function resolveSelection(rows: readonly Ticket[], sel: Selection): Selection {
	const at = rows.findIndex((t) => t.id === sel.id);
	if (at >= 0) return { id: sel.id, index: at };
	const index = Math.max(0, Math.min(sel.index, rows.length - 1));
	return { id: rows[index]?.id ?? null, index };
}

export const isTrigger = (t: Ticket, m: SlackMessage) => compareTs(m.ts, t.triggerTs) === 0;

export const triggerText = (t: Ticket) => t.context.find((m) => isTrigger(t, m))?.text ?? "";

// Only a ticket that can still be sent has a composer to type into.
export const canSend = (s: TicketStatus) => canApply(s, "send_started");

export type SaveState = "dirty" | "saving" | "error";

// Text typed into a composer that the server does not hold yet. It lives here, not in the composer,
// so switching tickets or a poll never loses it.
export type Edit = { text: string; state: SaveState };

export type Inbox = {
	tickets: readonly Ticket[] | null; // null until the first load succeeds
	status: Status | null;
	// Requests take a number from one counter when issued. A list older than the last applied result is stale.
	seq: number;
	edits: ReadonlyMap<TicketId, Edit>;
};

export const EMPTY_INBOX: Inbox = { tickets: null, status: null, seq: 0, edits: new Map() };

export type InboxEvent =
	| { type: "loaded"; seq: number; tickets: Ticket[]; status: Status }
	// A write answered with its ticket. seq is taken on arrival, so every list fetched before it is stale.
	| { type: "changed"; seq: number; ticket: Ticket }
	| { type: "saved"; seq: number; ticket: Ticket; text: string }
	| { type: "edited"; id: TicketId; text: string }
	| { type: "saving"; id: TicketId; text: string }
	| { type: "save_failed"; id: TicketId };

export function reduce(s: Inbox, e: InboxEvent): Inbox {
	switch (e.type) {
		case "loaded":
			if (e.seq <= s.seq) return s;
			return { tickets: e.tickets, status: e.status, seq: e.seq, edits: liveEdits(s.edits, e.tickets) };
		case "changed":
			return patch(s, e.seq, e.ticket);
		case "saved": {
			const next = patch(s, e.seq, e.ticket);
			return next.edits.get(e.ticket.id)?.text === e.text ? withEdit(next, e.ticket.id, null) : next;
		}
		case "edited":
			return withEdit(s, e.id, { text: e.text, state: "dirty" });
		case "saving":
			return s.edits.get(e.id)?.text === e.text ? withEdit(s, e.id, { text: e.text, state: "saving" }) : s;
		case "save_failed": {
			const edit = s.edits.get(e.id);
			return edit ? withEdit(s, e.id, { text: edit.text, state: "error" }) : s;
		}
	}
}

// What the composer shows: the unsaved text, else the server's draft.
export const shownDraft = (s: Inbox, t: Ticket) => s.edits.get(t.id)?.text ?? t.draft ?? "";

export const isBusy = (s: Inbox) =>
	s.tickets === null || s.status?.running === true || s.tickets.some((t) => t.status === "sending" || t.status === "drafting");

// What became of the sends the page was waiting on, for the screen reader.
export function sendResult(before: readonly Ticket[] | null, after: readonly Ticket[] | null): string | null {
	if (!before || !after) return null;
	const waiting = new Set(before.filter((t) => t.status === "sending").map((t) => t.id));
	const settled = after.filter((t) => waiting.has(t.id));
	if (settled.some((t) => t.status === "open")) return "送信できませんでした";
	if (settled.some((t) => t.status === "sent")) return "送信しました";
	return null;
}

function patch(s: Inbox, seq: number, ticket: Ticket): Inbox {
	const tickets = s.tickets?.map((t) => (t.id === ticket.id ? ticket : t)) ?? null;
	return { ...s, tickets, seq: Math.max(s.seq, seq), edits: tickets ? liveEdits(s.edits, tickets) : s.edits };
}

// A finished or vanished ticket has nowhere to save its text to.
function liveEdits(edits: ReadonlyMap<TicketId, Edit>, tickets: readonly Ticket[]): ReadonlyMap<TicketId, Edit> {
	const dead = [...edits.keys()].filter((id) => {
		const t = tickets.find((x) => x.id === id);
		return !t || !canSend(t.status);
	});
	if (dead.length === 0) return edits;
	const next = new Map(edits);
	for (const id of dead) next.delete(id);
	return next;
}

function withEdit(s: Inbox, id: TicketId, edit: Edit | null): Inbox {
	const edits = new Map(s.edits);
	if (edit) edits.set(id, edit);
	else edits.delete(id);
	return { ...s, edits };
}
