import { describe, expect, it } from "vitest";
import { afterCheck, afterPost, nextStatus, replyTarget, sameText, snoozeUntil, transition, type TicketEvent } from "./ticket.ts";
import { TICKET_STATUSES, parseChannelId, parseSlackTs, parseUserId, type TicketStatus } from "./types.ts";

const ts = parseSlackTs;

const EVENTS: Record<string, TicketEvent> = {
	"drafted(reply)": { type: "drafted", kind: "reply", summary: "s", draft: "d" },
	"drafted(action)": { type: "drafted", kind: "action", summary: "s", draft: "d" },
	"drafted(none)": { type: "drafted", kind: "none", summary: "s", draft: "" },
	replied_in_slack: { type: "replied_in_slack" },
	snooze: { type: "snooze", until: 1 },
	snooze_expired: { type: "snooze_expired" },
	dismiss: { type: "dismiss" },
	reopen: { type: "reopen" },
	send_started: { type: "send_started", text: "t" },
	send_succeeded: { type: "send_succeeded", sentTs: ts("1.000001"), sentText: "t", mismatch: false },
	send_failed: { type: "send_failed", error: "e" },
};

// docs/design.md transition table, written out independently of the implementation.
const SPEC: Array<[TicketStatus[], string, TicketStatus]> = [
	[["drafting"], "drafted(reply)", "open"],
	[["drafting"], "drafted(action)", "open"],
	[["drafting"], "drafted(none)", "not_needed"],
	[["drafting", "open", "snoozed", "not_needed"], "replied_in_slack", "auto_done"],
	[["open"], "snooze", "snoozed"],
	[["snoozed"], "snooze_expired", "open"],
	[["open", "snoozed", "not_needed"], "dismiss", "dismissed"],
	[["not_needed", "snoozed", "dismissed"], "reopen", "open"],
	[["open", "snoozed"], "send_started", "sending"],
	[["sending"], "send_succeeded", "sent"],
	[["sending"], "send_failed", "open"],
];

function expected(from: TicketStatus, eventName: string): TicketStatus | null {
	const row = SPEC.find(([froms, e]) => e === eventName && froms.includes(from));
	return row ? row[2] : null;
}

describe("ticket transitions", () => {
	for (const from of TICKET_STATUSES) {
		for (const [name, event] of Object.entries(EVENTS)) {
			const want = expected(from, name);
			it(`${from} --${name}--> ${want ?? "rejected"}`, () => {
				expect(nextStatus(from, event)).toBe(want);
			});
		}
	}

	it("finished tickets accept no event, except reopening a dismissed one", () => {
		for (const from of ["sent", "dismissed", "auto_done"] as const) {
			for (const event of Object.values(EVENTS)) {
				const undo = from === "dismissed" && event.type === "reopen";
				expect(transition(from, event) === null).toBe(!undo);
			}
		}
	});

	it("snooze_until is set only while snoozed", () => {
		expect(transition("open", { type: "snooze", until: 123 })).toMatchObject({ status: "snoozed", snoozeUntil: 123 });
		expect(transition("snoozed", { type: "snooze_expired" })).toMatchObject({ status: "open", snoozeUntil: null });
		expect(transition("snoozed", EVENTS.send_started!)).toMatchObject({ status: "sending", snoozeUntil: null });
		expect(transition("snoozed", EVENTS.reopen!)).toMatchObject({ status: "open", snoozeUntil: null });
	});

	it("send_started pins the text to send, send_failed records the error", () => {
		expect(transition("open", { type: "send_started", text: "了解です" })).toMatchObject({ draft: "了解です" });
		expect(transition("sending", { type: "send_failed", error: "boom" })).toMatchObject({ status: "open", lastError: "boom" });
	});
});

describe("replyTarget", () => {
	const channelId = parseChannelId("C1");
	it("answers a top-level channel message in its own thread", () => {
		expect(replyTarget({ channelId, channelKind: "channel", threadTs: null, triggerTs: ts("10.0") })).toEqual({
			channelId,
			threadTs: "10.0",
		});
	});
	it("answers a DM inline and a threaded message in its thread", () => {
		expect(replyTarget({ channelId, channelKind: "dm", threadTs: null, triggerTs: ts("10.0") }).threadTs).toBeNull();
		expect(replyTarget({ channelId, channelKind: "dm", threadTs: ts("5.0"), triggerTs: ts("10.0") }).threadTs).toBe("5.0");
	});
});

describe("snoozeUntil", () => {
	const now = new Date(2026, 11, 18, 22, 30).getTime();
	it("3h adds three hours", () => {
		expect(snoozeUntil("3h", now) - now).toBe(3 * 60 * 60 * 1000);
	});
	it("tomorrow_morning is 9:00 local on the next day", () => {
		expect(new Date(snoozeUntil("tomorrow_morning", now))).toEqual(new Date(2026, 11, 19, 9, 0));
	});
});

describe("afterCheck", () => {
	const me = parseUserId("UME");
	const other = parseUserId("UALICE");
	const trigger = ts("10.0");
	const check = (...myMessages: { ts: string; userId?: typeof me; text: string }[]) => ({
		ok: true as const,
		myMessages: myMessages.map((m) => ({ ts: ts(m.ts), userId: m.userId ?? me, text: m.text })),
	});

	it("finds my earlier post of the same text after the trigger, ignoring whitespace", () => {
		expect(afterCheck(check({ ts: "11.0", text: "了解です。\n明日" }), me, trigger, "了解です。 明日")).toEqual({
			type: "send_succeeded",
			sentTs: "11.0",
			sentText: "了解です。\n明日",
			mismatch: false,
		});
	});
	it("posts when the only match is before the trigger, by someone else, or different text", () => {
		const step = afterCheck(
			check({ ts: "9.0", text: "了解です" }, { ts: "11.0", userId: other, text: "了解です" }, { ts: "12.0", text: "別件です" }),
			me,
			trigger,
			"了解です",
		);
		expect(step).toEqual({ type: "post" });
	});
	it("fails, and does not post, when the check run failed", () => {
		expect(afterCheck({ ok: false, error: "x" }, me, trigger, "t")).toMatchObject({ type: "send_failed" });
	});
});

describe("afterPost", () => {
	const target = { channelId: parseChannelId("C1"), threadTs: ts("10.0"), text: "了解です" };
	const posted = { ok: true as const, channelId: target.channelId, threadTs: ts("10.000000"), ts: ts("11.0"), postedText: "了解です" };

	it("is a clean send when channel, thread and text match", () => {
		expect(afterPost(posted, target)).toMatchObject({ type: "send_succeeded", sentTs: "11.0", mismatch: false });
	});
	it("flags a mismatch for another channel, another thread, or other text", () => {
		expect(afterPost({ ...posted, channelId: parseChannelId("C2") }, target)).toMatchObject({ mismatch: true });
		expect(afterPost({ ...posted, threadTs: null }, target)).toMatchObject({ mismatch: true });
		expect(afterPost({ ...posted, postedText: "別の文面" }, target)).toMatchObject({ mismatch: true });
	});
	it("ignores whitespace and width differences", () => {
		expect(sameText("了解です。\n明日 送ります", " 了解です。 明日　送ります ")).toBe(true);
	});
	it("maps a failed run to send_failed", () => {
		expect(afterPost({ ok: false, error: "x" }, target)).toEqual({ type: "send_failed", error: "x" });
	});
});
