import { describe, expect, it } from "vitest";
import { nextStatus, replyTarget, sameText, sendEvent, snoozeUntil, transition, type TicketEvent } from "./ticket.ts";
import { TICKET_STATUSES, parseChannelId, parseSlackTs, type TicketStatus } from "./types.ts";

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
	[["not_needed"], "reopen", "open"],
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

	it("terminal statuses accept no event", () => {
		for (const from of ["sent", "dismissed", "auto_done"] as const) {
			for (const event of Object.values(EVENTS)) expect(transition(from, event)).toBeNull();
		}
	});

	it("snooze_until is set only while snoozed", () => {
		expect(transition("open", { type: "snooze", until: 123 })).toMatchObject({ status: "snoozed", snoozeUntil: 123 });
		expect(transition("snoozed", { type: "snooze_expired" })).toMatchObject({ status: "open", snoozeUntil: null });
		expect(transition("snoozed", EVENTS.send_started!)).toMatchObject({ status: "sending", snoozeUntil: null });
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

describe("send outcome", () => {
	it("flags a mismatch when Slack holds different text", () => {
		const event = sendEvent({ ok: true, outcome: "sent", ts: ts("2.0"), postedText: "別の文面" }, "了解です");
		expect(event).toMatchObject({ type: "send_succeeded", mismatch: true });
	});
	it("ignores whitespace and width differences", () => {
		expect(sameText("了解です。\n明日 送ります", " 了解です。 明日　送ります ")).toBe(true);
	});
	it("maps a failed run to send_failed", () => {
		expect(sendEvent({ ok: false, error: "x" }, "t")).toEqual({ type: "send_failed", error: "x" });
	});
});
