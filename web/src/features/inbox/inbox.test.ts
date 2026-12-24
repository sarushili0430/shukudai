import { describe, expect, it } from "vitest";
import { MAX_TEXT_LENGTH, TICKET_KINDS, TICKET_STATUSES, parseTicketId, type Ticket } from "../../../../server/features/tickets/ticket.ts";
import { TODO_STATUSES, parseRoutineId, parseTodoId, type Todo } from "../../../../server/features/todos/todo.ts";
import { parseChannelId, parseSlackTs, parseUserId } from "../../../../server/slack.ts";
import type { Status } from "../../api.ts";
import {
	EMPTY_INBOX,
	TABS,
	canAct,
	clearedToday,
	countsFor,
	foldThread,
	groupsFor,
	inboxZero,
	isJudging,
	isTrigger,
	nextWake,
	reduce,
	resolveSelection,
	sendResult,
	sendable,
	shownDraft,
	undoLabel,
	type Inbox,
	type InboxEvent,
	type Item,
	type ManualItem,
	type SlackItem,
	type Tab,
} from "./inbox.ts";

let n = 0;
function ticket(over: Partial<Ticket> = {}): SlackItem {
	n++;
	return {
		source: "slack",
		id: parseTicketId(`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`),
		channelId: parseChannelId("C1"),
		channelName: "general",
		channelKind: "channel",
		triggerTs: parseSlackTs(`${1000 + n}.000100`),
		threadTs: null,
		permalink: "https://example.slack.com/archives/C1/p1",
		authorId: parseUserId("U1"),
		authorName: "佐藤 健",
		receivedAt: n * 1000,
		context: [],
		kind: "reply",
		summary: "要約",
		draft: "承知しました",
		draftAuthor: "ai",
		research: null,
		status: "open",
		snoozeUntil: null,
		sentText: null,
		sentTs: null,
		sendMismatch: false,
		lastError: null,
		createdAt: 0,
		updatedAt: n,
		...over,
	};
}

function todo(over: Partial<Todo> = {}): ManualItem {
	n++;
	return {
		source: "manual",
		id: parseTodoId(`00000000-0000-4000-9000-${String(n).padStart(12, "0")}`),
		title: "請求書を送る",
		status: "open",
		snoozeUntil: null,
		routineId: null,
		createdAt: n * 1000,
		updatedAt: n,
		...over,
	};
}

const status: Status = {
	running: false,
	judgingSince: null,
	lastSuccessAt: null,
	lastRun: null,
	consecutiveFailures: 0,
	myUserId: null,
	mode: "fake",
	intervalMs: 600_000,
};

const rows = (tab: Tab, items: Item[]) => groupsFor(tab, items).flatMap((g) => g.items);
const run = (events: InboxEvent[], from: Inbox = EMPTY_INBOX) => events.reduce(reduce, from);
// The draft on screen for the first ticket in the inbox.
const shown = (s: Inbox) => shownDraft(s, s.items!.filter((i) => i.source === "slack")[0]!);

describe("todos that repeat, and deleting", () => {
	it("lists today's routine todos in their own group, before the others", () => {
		const routineId = parseRoutineId("00000000-0000-4000-a000-000000000001");
		const groups = groupsFor("todo", [todo(), todo({ routineId })]);
		expect(groups.map((g) => g.label)).toEqual(["毎日やること", "自分のToDo"]);
	});

	it("offers delete for a todo in any status, never for a ticket", () => {
		for (const status of TODO_STATUSES) expect(canAct(todo({ status }), "delete")).toBe(true);
		for (const status of TICKET_STATUSES) expect(canAct(ticket({ status }), "delete")).toBe(false);
	});

	it("drops a removed item, and a list fetched before it does not bring it back", () => {
		const [a, b] = [todo(), todo()];
		const s = run([
			{ type: "loaded", seq: 1, items: [a, b], status },
			{ type: "removed", seq: 3, id: a.id },
			{ type: "loaded", seq: 2, items: [a, b], status },
		]);
		expect(s.items).toEqual([b]);
	});
});

describe("tabs", () => {
	it("lists a reopened ticket that the draft step classed as needing nothing", () => {
		const reopened = ticket({ status: "open", kind: "none" });
		expect(rows("todo", [ticket(), reopened])).toContain(reopened);
	});

	it("counts exactly the rows each tab lists, and lists every ticket and todo in one tab", () => {
		const all: Item[] = [
			...TICKET_STATUSES.flatMap((s) => [...TICKET_KINDS, null].map((kind) => ticket({ status: s, kind }))),
			...TODO_STATUSES.map((status) => todo({ status })),
		];
		const counts = countsFor(all);
		const listed = TABS.flatMap((tab) => {
			const inTab = rows(tab.id, all);
			expect(counts[tab.id], tab.label).toBe(inTab.length);
			return inTab;
		});
		expect(listed.map((t) => t.id).sort()).toEqual(all.map((t) => t.id).sort());
	});

	it("keeps personal todos after Slack requests, oldest first within each group", () => {
		const reply = ticket({ kind: "reply", receivedAt: 1000 });
		const later = todo({ createdAt: 4000 });
		const action = ticket({ kind: "action", receivedAt: 3000 });
		const earlier = todo({ createdAt: 2000 });
		const groups = groupsFor("todo", [later, action, reply, earlier]);
		expect(groups.map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
			["返信", [reply.id]],
			["確認・作業", [action.id]],
			["自分のToDo", [earlier.id, later.id]],
		]);
	});

	it("files snoozed and done todos under スヌーズ中 and 完了 with the tickets", () => {
		const snoozed = todo({ status: "snoozed", snoozeUntil: 9000 });
		const done = todo({ status: "done", updatedAt: 50 });
		const sent = ticket({ status: "sent", updatedAt: 40 });
		const all = [snoozed, done, sent, ticket({ status: "snoozed", kind: "action", snoozeUntil: 9000 })];
		expect(groupsFor("snoozed", all).map((g) => g.label)).toEqual(["確認・作業", "自分のToDo"]);
		expect(rows("snoozed", all)).toContain(snoozed);
		expect(rows("done", all)).toEqual([done, sent]);
		expect(countsFor(all)).toEqual({ todo: 0, snoozed: 2, not_needed: 0, done: 2 });
	});
});

describe("isJudging", () => {
	const judging: Status = { ...status, running: true, judgingSince: 5000 };
	const drafting = (createdAt: number) => ticket({ status: "drafting", kind: null, createdAt });

	it("holds back a ticket the sync in progress just made, until it is judged", () => {
		expect(isJudging(drafting(5000), judging)).toBe(true);
		expect(isJudging(ticket({ status: "open", createdAt: 6000 }), judging)).toBe(false);
		expect(isJudging(todo({ createdAt: 6000 }), judging)).toBe(false);
	});

	it("lists a ticket that failed to draft, also while the next sync tries again", () => {
		expect(isJudging(drafting(6000), { ...status, running: true })).toBe(false);
		expect(isJudging(drafting(6000), status)).toBe(false);
		expect(isJudging(drafting(4000), judging)).toBe(false);
	});
});

describe("canAct", () => {
	it("finishes a todo where a ticket is dismissed, and reopens it from snoozed or done", () => {
		const commands = ["snooze", "dismiss", "reopen"] as const;
		const allowed = (i: Item) => commands.filter((c) => canAct(i, c));
		expect(allowed(todo({ status: "open" }))).toEqual(["snooze", "dismiss"]);
		expect(allowed(todo({ status: "snoozed", snoozeUntil: 1 }))).toEqual(["dismiss", "reopen"]);
		expect(allowed(todo({ status: "done" }))).toEqual(["reopen"]);
		expect(allowed(ticket({ status: "not_needed" }))).toEqual(["dismiss", "reopen"]);
	});
});

describe("selection", () => {
	const [a, b, c, d] = [ticket(), ticket(), ticket(), ticket()];

	it("follows the selected ticket when rows above it change", () => {
		expect(resolveSelection([d, a, b, c], { id: b.id, index: 1 })).toEqual({ id: b.id, index: 2 });
	});

	it("selects the row that took the place of a ticket that left", () => {
		expect(resolveSelection([a, c], { id: b.id, index: 1 })).toEqual({ id: c.id, index: 1 });
	});

	it("falls back to the last row, then to nothing", () => {
		expect(resolveSelection([a], { id: c.id, index: 2 })).toEqual({ id: a.id, index: 0 });
		expect(resolveSelection([], { id: a.id, index: 0 }).id).toBeNull();
	});
});

describe("inbox state", () => {
	it("ignores a list fetched before an action that already landed", () => {
		const t = ticket();
		const s = run([
			{ type: "loaded", seq: 1, items: [t], status },
			{ type: "changed", seq: 3, item: { ...t, status: "dismissed" } },
			{ type: "loaded", seq: 2, items: [t], status },
		]);
		expect(s.items?.map((x) => x.status)).toEqual(["dismissed"]);
	});

	it("adds a todo the server just created, and keeps it through a list fetched before it", () => {
		const t = ticket();
		const added = todo();
		const s = run([
			{ type: "loaded", seq: 1, items: [t], status },
			{ type: "changed", seq: 3, item: added },
			{ type: "loaded", seq: 2, items: [t], status },
		]);
		expect(s.items).toEqual([t, added]);
	});

	it("applies a list fetched after the action", () => {
		const t = ticket();
		const s = run([
			{ type: "loaded", seq: 1, items: [t], status },
			{ type: "changed", seq: 2, item: { ...t, status: "sending" } },
			{ type: "loaded", seq: 3, items: [{ ...t, status: "sent" }], status },
		]);
		expect(s.items?.map((x) => x.status)).toEqual(["sent"]);
	});

	it("shows the server draft as soon as it arrives", () => {
		const t = ticket({ status: "drafting", kind: null, draft: null });
		const s = run([
			{ type: "loaded", seq: 1, items: [t], status },
			{ type: "loaded", seq: 2, items: [{ ...t, status: "open", kind: "reply", draft: "了解です" }], status },
		]);
		expect(shown(s)).toBe("了解です");
	});

	it("shows typed text over polls until the save of that exact text lands", () => {
		const t = ticket({ draft: "元の案" });
		let s = run([
			{ type: "loaded", seq: 1, items: [t], status },
			{ type: "edited", id: t.id, text: "直した" },
			{ type: "saving", id: t.id, text: "直した" },
			{ type: "edited", id: t.id, text: "直した案" },
			{ type: "loaded", seq: 2, items: [t], status },
		]);
		expect(shown(s)).toBe("直した案");

		s = run([{ type: "saved", seq: 3, ticket: { ...t, draft: "直した" }, text: "直した" }], s);
		expect(shown(s)).toBe("直した案");
		expect(s.edits.get(t.id)?.state).toBe("dirty");

		s = run([{ type: "saved", seq: 4, ticket: { ...t, draft: "直した案" }, text: "直した案" }], s);
		expect(s.edits.size).toBe(0);
		expect(shown(s)).toBe("直した案");
	});

	it("keeps text whose save failed as unsaved", () => {
		const t = ticket();
		const s = run([
			{ type: "loaded", seq: 1, items: [t], status },
			{ type: "edited", id: t.id, text: "下書き" },
			{ type: "saving", id: t.id, text: "下書き" },
			{ type: "save_failed", id: t.id },
			{ type: "loaded", seq: 2, items: [t], status },
		]);
		expect(s.edits.get(t.id)).toEqual({ text: "下書き", state: "error" });
		expect(shown(s)).toBe("下書き");
	});

	it("drops typed text once its ticket can no longer be sent", () => {
		const t = ticket();
		const s = run([
			{ type: "loaded", seq: 1, items: [t], status },
			{ type: "edited", id: t.id, text: "下書き" },
			{ type: "loaded", seq: 2, items: [{ ...t, status: "auto_done" }], status },
		]);
		expect(s.edits.size).toBe(0);
	});
});

describe("isTrigger", () => {
	it("matches a ts written with fewer digits", () => {
		const t = ticket({ triggerTs: parseSlackTs("1797529305.5") });
		const m = { ts: parseSlackTs("1797529305.500000"), userId: parseUserId("U1"), userName: "", text: "", isBot: false };
		expect(isTrigger(t, m)).toBe(true);
	});
});

describe("foldThread", () => {
	const msg = (ts: string) => ({ ts: parseSlackTs(ts), userId: parseUserId("U1"), userName: "", text: ts, isBot: false });
	const texts = (ms: { text: string }[]) => ms.map((m) => m.text);

	it("reads the trigger and what follows in full, and folds what came before", () => {
		const t = ticket({ triggerTs: parseSlackTs("5.0"), context: ["1.0", "2.0", "3.0", "4.0", "5.0", "6.0"].map(msg) });
		const thread = foldThread(t);
		expect(texts(thread.earlier)).toEqual(["1.0", "2.0", "3.0", "4.0"]);
		expect(texts(thread.open)).toEqual(["5.0", "6.0"]);
	});

	it("hides nothing when the trigger starts the conversation", () => {
		const t = ticket({ triggerTs: parseSlackTs("5.0"), context: ["5.0", "6.0"].map(msg) });
		expect(foldThread(t)).toEqual({ earlier: [], open: t.context });
	});

	it("keeps every message readable when the trigger is not in the context", () => {
		const t = ticket({ triggerTs: parseSlackTs("2.0"), context: ["1.0", "3.0"].map(msg) });
		expect(foldThread(t).open).toEqual(t.context);
	});
});

describe("sendable", () => {
	it("needs a ticket that can be sent and a reply the server accepts", () => {
		expect(sendable(ticket(), "了解です")).toBe(true);
		expect(sendable(ticket({ status: "snoozed" }), "了解です")).toBe(true);
		expect(sendable(ticket({ status: "not_needed" }), "了解です")).toBe(false);
		expect(sendable(ticket(), " \n")).toBe(false);
		expect(sendable(ticket(), "あ".repeat(MAX_TEXT_LENGTH))).toBe(true);
		expect(sendable(ticket(), "あ".repeat(MAX_TEXT_LENGTH + 1))).toBe(false);
	});
});

describe("undoLabel", () => {
	const t = (status: Ticket["status"]) => ticket({ status });
	const d = (status: Todo["status"]) => todo({ status });

	it("calls a reopen an undo only when the item came from 未対応", () => {
		expect(undoLabel(t("open"), t("snoozed"))).toBe("元に戻す");
		expect(undoLabel(t("open"), t("dismissed"))).toBe("元に戻す");
		expect(undoLabel(t("snoozed"), t("dismissed"))).toBe("未対応に戻す");
		expect(undoLabel(t("not_needed"), t("dismissed"))).toBe("未対応に戻す");
		expect(undoLabel(d("open"), d("done"))).toBe("元に戻す");
		expect(undoLabel(d("snoozed"), d("done"))).toBe("未対応に戻す");
	});

	it("offers nothing after a send or a reopen", () => {
		expect(undoLabel(t("open"), t("sending"))).toBeNull();
		expect(undoLabel(t("snoozed"), t("open"))).toBeNull();
		expect(undoLabel(d("done"), d("open"))).toBeNull();
	});
});

describe("nextWake", () => {
	it("finds the first snoozed ticket or todo to come back", () => {
		const items = [
			ticket({ status: "snoozed", snoozeUntil: 9000 }),
			todo({ status: "snoozed", snoozeUntil: 5000 }),
			ticket({ status: "open" }),
			todo({ status: "open" }),
		];
		expect(nextWake(items)).toEqual({ count: 2, at: 5000 });
		expect(nextWake([ticket()])).toBeNull();
	});
});

describe("clearedToday", () => {
	// Local wall-clock times, so the expectations hold in any TZ.
	const at = (d: number, h: number, mi = 0) => new Date(2026, 11, d, h, mi).getTime();
	const now = at(18, 15);

	it("counts what was sent, dismissed or done since local midnight", () => {
		const items = [
			ticket({ status: "sent", updatedAt: at(18, 0) }),
			ticket({ status: "dismissed", updatedAt: at(18, 9, 30) }),
			ticket({ status: "sent", updatedAt: at(17, 23, 59) }),
			todo({ status: "done", updatedAt: at(18, 11) }),
			todo({ status: "done", updatedAt: at(17, 22) }),
		];
		expect(clearedToday(items, now)).toBe(3);
	});

	it("leaves out what is still waiting, on its way, or was answered in Slack", () => {
		const items = [
			...(["open", "drafting", "sending", "snoozed", "not_needed", "auto_done"] as const).map((status) =>
				ticket({ status, updatedAt: at(18, 10) }),
			),
			...(["open", "snoozed"] as const).map((status) => todo({ status, updatedAt: at(18, 10) })),
		];
		expect(clearedToday(items, now)).toBe(0);
	});
});

describe("inboxZero", () => {
	it("celebrates only after a sync that worked", () => {
		expect(inboxZero({ ...status, lastSuccessAt: 5000 }, 0)).toBe("clear");
	});

	it("does not celebrate before the first sync", () => {
		expect(inboxZero(null, 0)).toBe("unsynced");
		expect(inboxZero(status, 0)).toBe("unsynced");
	});

	it("does not celebrate while syncs fail, whether or not one ever worked", () => {
		expect(inboxZero({ ...status, lastSuccessAt: 5000, consecutiveFailures: 2 }, 0)).toBe("failing");
		expect(inboxZero({ ...status, consecutiveFailures: 1 }, 0)).toBe("failing");
	});

	it("does not celebrate while new messages are being judged", () => {
		expect(inboxZero({ ...status, lastSuccessAt: 5000 }, 2)).toBe("judging");
	});
});

describe("sendResult", () => {
	it("reports a send that landed, and one that came back unsent", () => {
		const t = ticket({ status: "sending" });
		expect(sendResult([t], [{ ...t, status: "sent" }])).toEqual({ ok: true, text: "送信しました" });
		expect(sendResult([t], [{ ...t, status: "open" }])).toEqual({ ok: false, text: "送信できませんでした" });
	});

	it("says nothing while the send is still running or nothing was being sent", () => {
		const t = ticket({ status: "sending" });
		expect(sendResult([t], [t])).toBeNull();
		expect(sendResult([ticket()], [ticket({ status: "sent" })])).toBeNull();
	});
});
