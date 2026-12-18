import { describe, expect, it } from "vitest";
import { MAX_TEXT_LENGTH, TICKET_KINDS, TICKET_STATUSES, parseTicketId, type Ticket } from "../../../../server/features/tickets/ticket.ts";
import { parseChannelId, parseSlackTs, parseUserId } from "../../../../server/slack.ts";
import type { Status } from "../../api.ts";
import {
	EMPTY_INBOX,
	TABS,
	clearedToday,
	countsFor,
	foldThread,
	groupsFor,
	inboxZero,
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
	type Tab,
} from "./inbox.ts";

let n = 0;
function ticket(over: Partial<Ticket> = {}): Ticket {
	n++;
	return {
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

const status: Status = {
	running: false,
	lastSuccessAt: null,
	lastRun: null,
	consecutiveFailures: 0,
	myUserId: null,
	mode: "fake",
	intervalMs: 600_000,
};

const rows = (tab: Tab, tickets: Ticket[]) => groupsFor(tab, tickets).flatMap((g) => g.tickets);
const run = (events: InboxEvent[], from: Inbox = EMPTY_INBOX) => events.reduce(reduce, from);

describe("tabs", () => {
	it("lists a reopened ticket that the draft step classed as needing nothing", () => {
		const reopened = ticket({ status: "open", kind: "none" });
		expect(rows("todo", [ticket(), reopened])).toContain(reopened);
	});

	it("counts exactly the rows each tab lists, and lists every ticket in one tab", () => {
		const all = TICKET_STATUSES.flatMap((s) => [...TICKET_KINDS, null].map((kind) => ticket({ status: s, kind })));
		const counts = countsFor(all);
		const listed = TABS.flatMap((tab) => {
			const inTab = rows(tab.id, all);
			expect(counts[tab.id], tab.label).toBe(inTab.length);
			return inTab;
		});
		expect(listed.map((t) => t.id).sort()).toEqual(all.map((t) => t.id).sort());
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
			{ type: "loaded", seq: 1, tickets: [t], status },
			{ type: "changed", seq: 3, ticket: { ...t, status: "dismissed" } },
			{ type: "loaded", seq: 2, tickets: [t], status },
		]);
		expect(s.tickets?.map((x) => x.status)).toEqual(["dismissed"]);
	});

	it("applies a list fetched after the action", () => {
		const t = ticket();
		const s = run([
			{ type: "loaded", seq: 1, tickets: [t], status },
			{ type: "changed", seq: 2, ticket: { ...t, status: "sending" } },
			{ type: "loaded", seq: 3, tickets: [{ ...t, status: "sent" }], status },
		]);
		expect(s.tickets?.map((x) => x.status)).toEqual(["sent"]);
	});

	it("shows the server draft as soon as it arrives", () => {
		const t = ticket({ status: "drafting", kind: null, draft: null });
		const s = run([
			{ type: "loaded", seq: 1, tickets: [t], status },
			{ type: "loaded", seq: 2, tickets: [{ ...t, status: "open", kind: "reply", draft: "了解です" }], status },
		]);
		expect(shownDraft(s, s.tickets![0]!)).toBe("了解です");
	});

	it("shows typed text over polls until the save of that exact text lands", () => {
		const t = ticket({ draft: "元の案" });
		let s = run([
			{ type: "loaded", seq: 1, tickets: [t], status },
			{ type: "edited", id: t.id, text: "直した" },
			{ type: "saving", id: t.id, text: "直した" },
			{ type: "edited", id: t.id, text: "直した案" },
			{ type: "loaded", seq: 2, tickets: [t], status },
		]);
		expect(shownDraft(s, s.tickets![0]!)).toBe("直した案");

		s = run([{ type: "saved", seq: 3, ticket: { ...t, draft: "直した" }, text: "直した" }], s);
		expect(shownDraft(s, s.tickets![0]!)).toBe("直した案");
		expect(s.edits.get(t.id)?.state).toBe("dirty");

		s = run([{ type: "saved", seq: 4, ticket: { ...t, draft: "直した案" }, text: "直した案" }], s);
		expect(s.edits.size).toBe(0);
		expect(shownDraft(s, s.tickets![0]!)).toBe("直した案");
	});

	it("keeps text whose save failed as unsaved", () => {
		const t = ticket();
		const s = run([
			{ type: "loaded", seq: 1, tickets: [t], status },
			{ type: "edited", id: t.id, text: "下書き" },
			{ type: "saving", id: t.id, text: "下書き" },
			{ type: "save_failed", id: t.id },
			{ type: "loaded", seq: 2, tickets: [t], status },
		]);
		expect(s.edits.get(t.id)).toEqual({ text: "下書き", state: "error" });
		expect(shownDraft(s, s.tickets![0]!)).toBe("下書き");
	});

	it("drops typed text once its ticket can no longer be sent", () => {
		const t = ticket();
		const s = run([
			{ type: "loaded", seq: 1, tickets: [t], status },
			{ type: "edited", id: t.id, text: "下書き" },
			{ type: "loaded", seq: 2, tickets: [{ ...t, status: "auto_done" }], status },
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
		expect(texts(thread.earlier)).toEqual(["1.0", "2.0"]);
		expect(texts(thread.recent)).toEqual(["3.0", "4.0"]);
		expect(texts(thread.open)).toEqual(["5.0", "6.0"]);
	});

	it("hides nothing when the trigger starts the conversation", () => {
		const t = ticket({ triggerTs: parseSlackTs("5.0"), context: ["5.0", "6.0"].map(msg) });
		expect(foldThread(t)).toEqual({ earlier: [], recent: [], open: t.context });
	});

	it("keeps every message readable when the trigger is not in the context", () => {
		const t = ticket({ triggerTs: parseSlackTs("9.0"), context: ["1.0", "2.0"].map(msg) });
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
	it("calls a reopen an undo only when the ticket came from 未対応", () => {
		expect(undoLabel("open", "snoozed")).toBe("元に戻す");
		expect(undoLabel("open", "dismissed")).toBe("元に戻す");
		expect(undoLabel("snoozed", "dismissed")).toBe("未対応に戻す");
		expect(undoLabel("not_needed", "dismissed")).toBe("未対応に戻す");
	});

	it("offers nothing after a send or a reopen", () => {
		expect(undoLabel("open", "sending")).toBeNull();
		expect(undoLabel("snoozed", "open")).toBeNull();
	});
});

describe("nextWake", () => {
	it("finds the first snoozed ticket to come back", () => {
		const tickets = [
			ticket({ status: "snoozed", snoozeUntil: 9000 }),
			ticket({ status: "snoozed", snoozeUntil: 5000 }),
			ticket({ status: "open" }),
		];
		expect(nextWake(tickets)).toEqual({ count: 2, at: 5000 });
		expect(nextWake([ticket()])).toBeNull();
	});
});

describe("clearedToday", () => {
	// Local wall-clock times, so the expectations hold in any TZ.
	const at = (d: number, h: number, mi = 0) => new Date(2026, 11, d, h, mi).getTime();
	const now = at(18, 15);

	it("counts what was sent or dismissed since local midnight", () => {
		const tickets = [
			ticket({ status: "sent", updatedAt: at(18, 0) }),
			ticket({ status: "dismissed", updatedAt: at(18, 9, 30) }),
			ticket({ status: "sent", updatedAt: at(17, 23, 59) }),
		];
		expect(clearedToday(tickets, now)).toBe(2);
	});

	it("leaves out what is still waiting, on its way, or was answered in Slack", () => {
		const tickets = (["open", "drafting", "sending", "snoozed", "not_needed", "auto_done"] as const).map((status) =>
			ticket({ status, updatedAt: at(18, 10) }),
		);
		expect(clearedToday(tickets, now)).toBe(0);
	});
});

describe("inboxZero", () => {
	it("celebrates only after a sync that worked", () => {
		expect(inboxZero({ ...status, lastSuccessAt: 5000 })).toBe("clear");
	});

	it("does not celebrate before the first sync", () => {
		expect(inboxZero(null)).toBe("unsynced");
		expect(inboxZero(status)).toBe("unsynced");
	});

	it("does not celebrate while syncs fail, whether or not one ever worked", () => {
		expect(inboxZero({ ...status, lastSuccessAt: 5000, consecutiveFailures: 2 })).toBe("failing");
		expect(inboxZero({ ...status, consecutiveFailures: 1 })).toBe("failing");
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
