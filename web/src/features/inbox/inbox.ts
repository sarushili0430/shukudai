import {
	MAX_TEXT_LENGTH,
	canApply,
	type Ticket,
	type TicketId,
	type TicketKind,
	type TicketStatus,
} from "../../../../server/features/tickets/ticket.ts";
import { canApplyTodo, type Todo, type TodoEvent, type TodoStatus } from "../../../../server/features/todos/todo.ts";
import { compareTs, type SlackMessage } from "../../../../server/slack.ts";
import type { Status } from "../../api.ts";

// One row of the list. Every source has an id, a status, snoozeUntil and its times, so code that needs
// only those reads any item. source says which of the rest it has.
export type Item = (Ticket & { source: "slack" }) | (Todo & { source: "manual" });
export type SlackItem = Extract<Item, { source: "slack" }>;
export type ManualItem = Extract<Item, { source: "manual" }>;
export type Source = Item["source"];
export type ItemId = Item["id"];

export const slackItem = (t: Ticket): Item => ({ ...t, source: "slack" });
export const manualItem = (t: Todo): Item => ({ ...t, source: "manual" });

export type Tab = "todo" | "snoozed" | "not_needed" | "done";

export const TABS: readonly { id: Tab; label: string }[] = [
	{ id: "todo", label: "未対応" },
	{ id: "snoozed", label: "スヌーズ中" },
	{ id: "not_needed", label: "不要に分類" },
	{ id: "done", label: "完了" },
];

const TICKET_TAB: Record<TicketStatus, Tab> = {
	drafting: "todo",
	open: "todo",
	sending: "todo",
	snoozed: "snoozed",
	not_needed: "not_needed",
	sent: "done",
	dismissed: "done",
	auto_done: "done",
};

const TODO_TAB: Record<TodoStatus, Tab> = { open: "todo", snoozed: "snoozed", done: "done" };

export const tabOf = (i: Item) => (i.source === "slack" ? TICKET_TAB[i.status] : TODO_TAB[i.status]);

// A ticket the sync in progress just made, before the draft step has said whether it needs anything. It stays out of
// the list, or one that needs nothing would show up and vanish. One left over from an earlier sync failed to draft,
// so it is listed rather than missed.
export const isJudging = (i: Item, status: Status | null) =>
	i.source === "slack" && i.status === "drafting" && status !== null && status.judgingSince !== null && i.createdAt >= status.judgingSince;

// When the item started waiting: a message when it arrived, a todo when I wrote it down.
export const since = (i: Item) => (i.source === "slack" ? i.receivedAt : i.createdAt);

// 未対応 and スヌーズ中 group rows by kind. A ticket with no kind is still waiting for its draft.
const KIND_GROUPS: Record<TicketKind | "pending" | "routine" | "manual", string> = {
	reply: "返信",
	action: "確認・作業",
	none: "その他",
	pending: "返信案を作成中",
	routine: "毎日やること",
	manual: "自分のToDo",
};

const groupOf = (i: Item) => (i.source === "slack" ? (i.kind ?? "pending") : i.routineId ? "routine" : "manual");

export const kindLabel = (kind: TicketKind | "manual") => KIND_GROUPS[kind];

export const placeName = (t: Ticket) =>
	t.channelKind === "channel" ? `#${t.channelName}` : t.channelKind === "dm" ? "DM" : `グループDM（${t.channelName}）`;

export type Group = { label: string; items: Item[] };

export function groupsFor(tab: Tab, items: readonly Item[]): Group[] {
	const inTab = items.filter((i) => tabOf(i) === tab);
	if (tab === "done") return [{ label: "", items: inTab.sort((a, b) => b.updatedAt - a.updatedAt) }];
	const oldestFirst = inTab.sort((a, b) => since(a) - since(b));
	if (tab === "not_needed") return [{ label: "", items: oldestFirst }];
	const groups: Group[] = [];
	for (const [key, label] of Object.entries(KIND_GROUPS)) {
		const rows = oldestFirst.filter((i) => groupOf(i) === key);
		if (rows.length > 0) groups.push({ label, items: rows });
	}
	return groups;
}

export function countsFor(items: readonly Item[]): Record<Tab, number> {
	const counts: Record<Tab, number> = { todo: 0, snoozed: 0, not_needed: 0, done: 0 };
	for (const i of items) counts[tabOf(i)]++;
	return counts;
}

// The commands every source answers. A todo has nothing to dismiss, so dismissing one finishes it.
// Only a todo can be deleted: sync would find a deleted ticket's message again.
type ItemCommand = "snooze" | "dismiss" | "reopen";
const TODO_EVENT: Record<ItemCommand, TodoEvent["type"]> = { snooze: "snooze", dismiss: "done", reopen: "reopen" };

export const canAct = (i: Item, command: ItemCommand | "delete") => {
	if (command === "delete") return i.source === "manual";
	return i.source === "slack" ? canApply(i.status, command) : canApplyTodo(i.status, TODO_EVENT[command]);
};

// The list cursor. index is where the selected row was last seen, so when its item leaves the list
// (sent, snoozed, or changed by a poll) the row that took its place is selected.
export type Selection = { id: ItemId | null; index: number };

export function resolveSelection(rows: readonly Item[], sel: Selection): Selection {
	const at = rows.findIndex((i) => i.id === sel.id);
	if (at >= 0) return { id: sel.id, index: at };
	const index = Math.max(0, Math.min(sel.index, rows.length - 1));
	return { id: rows[index]?.id ?? null, index };
}

export const isTrigger = (t: Ticket, m: SlackMessage) => compareTs(m.ts, t.triggerTs) === 0;

export const triggerText = (t: Ticket) => t.context.find((m) => isTrigger(t, m))?.text ?? "";

// Only a ticket that can still be sent has a composer to type into.
const canSend = (s: TicketStatus) => canApply(s, "send_started");

// The server refuses an empty reply or one over the limit, so the send control never offers them.
export const sendable = (t: Ticket, text: string) =>
	canSend(t.status) && text.trim() !== "" && text.length <= MAX_TEXT_LENGTH;

// Only fold history when we can identify the message that prompted the ticket.
export function foldThread(t: Ticket) {
	const at = Math.max(0, t.context.findIndex((m) => isTrigger(t, m)));
	return { earlier: t.context.slice(0, at), open: t.context.slice(at) };
}

// What the toast offers after an action. Reopen always lands in 未対応, so it is only an exact undo
// when the item came from there.
export function undoLabel(before: Item, after: Item): string | null {
	if (!canAct(after, "reopen")) return null;
	return before.status === "open" ? "元に戻す" : "未対応に戻す";
}

export function nextWake(items: readonly Item[]): { count: number; at: number } | null {
	const times = items.flatMap((i) => (i.status === "snoozed" && i.snoozeUntil !== null ? [i.snoozeUntil] : []));
	return times.length === 0 ? null : { count: times.length, at: Math.min(...times) };
}

// What I finished by hand: a sent or dismissed ticket, or a done todo. A ticket answered in Slack does not count.
const cleared = (i: Item) => (i.source === "slack" ? i.status === "sent" || i.status === "dismissed" : i.status === "done");

export function clearedToday(items: readonly Item[], now: number): number {
	const midnight = new Date(now).setHours(0, 0, 0, 0);
	return items.filter((i) => cleared(i) && i.updatedAt >= midnight).length;
}

// What an empty 未対応 can honestly say. Only a list from a sync that worked has earned the 花丸.
export type InboxZero = "judging" | "unsynced" | "failing" | "clear";

export function inboxZero(status: Status | null, judging: number): InboxZero {
	if (judging > 0) return "judging";
	if (status && status.consecutiveFailures > 0) return "failing";
	return status?.lastSuccessAt ? "clear" : "unsynced";
}

export type SaveState = "dirty" | "saving" | "error";

// Text typed into a composer that the server does not hold yet. It lives here, not in the composer,
// so switching tickets or a poll never loses it.
export type Edit = { text: string; state: SaveState };

export type Inbox = {
	items: readonly Item[] | null; // null until the first load succeeds
	status: Status | null;
	// Requests take a number from one counter when issued. A list older than the last applied result is stale.
	seq: number;
	edits: ReadonlyMap<TicketId, Edit>;
};

export const EMPTY_INBOX: Inbox = { items: null, status: null, seq: 0, edits: new Map() };

export type InboxEvent =
	| { type: "loaded"; seq: number; items: Item[]; status: Status }
	// A write answered with its item, which may be new. seq is taken on arrival, so every list fetched before it is stale.
	| { type: "changed"; seq: number; item: Item }
	| { type: "removed"; seq: number; id: ItemId }
	| { type: "saved"; seq: number; ticket: Ticket; text: string }
	| { type: "edited"; id: TicketId; text: string }
	| { type: "saving"; id: TicketId; text: string }
	| { type: "save_failed"; id: TicketId };

export function reduce(s: Inbox, e: InboxEvent): Inbox {
	switch (e.type) {
		case "loaded":
			if (e.seq <= s.seq) return s;
			return { items: e.items, status: e.status, seq: e.seq, edits: liveEdits(s.edits, e.items) };
		case "changed":
			return patch(s, e.seq, e.item);
		case "removed":
			return { ...s, items: s.items && s.items.filter((i) => i.id !== e.id), seq: Math.max(s.seq, e.seq) };
		case "saved": {
			const next = patch(s, e.seq, slackItem(e.ticket));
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

export const shownDraft = (s: Inbox, t: Ticket) => s.edits.get(t.id)?.text ?? t.draft ?? "";

export const isBusy = (s: Inbox) =>
	s.items === null || s.status?.running === true || s.items.some((i) => i.status === "sending" || i.status === "drafting");

// What became of the sends the page was waiting on, for the toast and the screen reader.
export function sendResult(
	before: readonly Item[] | null,
	after: readonly Item[] | null,
): { ok: boolean; text: string } | null {
	if (!before || !after) return null;
	const waiting = new Set(before.filter((i) => i.status === "sending").map((i) => i.id));
	const settled = after.filter((i) => waiting.has(i.id));
	if (settled.some((i) => i.status === "open")) return { ok: false, text: "送信できませんでした" };
	if (settled.some((i) => i.status === "sent")) return { ok: true, text: "送信しました" };
	return null;
}

function patch(s: Inbox, seq: number, item: Item): Inbox {
	const known = s.items?.some((i) => i.id === item.id) ?? false;
	const items = s.items && (known ? s.items.map((i) => (i.id === item.id ? item : i)) : [...s.items, item]);
	return { ...s, items, seq: Math.max(s.seq, seq), edits: items ? liveEdits(s.edits, items) : s.edits };
}

// A finished or vanished ticket has nowhere to save its text to.
function liveEdits(edits: ReadonlyMap<TicketId, Edit>, items: readonly Item[]): ReadonlyMap<TicketId, Edit> {
	const dead = [...edits.keys()].filter((id) => {
		const i = items.find((x) => x.id === id);
		return i?.source !== "slack" || !canSend(i.status);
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
