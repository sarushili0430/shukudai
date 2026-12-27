import { describe, expect, it } from "vitest";
import { parseChannelId, parseSlackTs } from "../../slack.ts";
import { TICKET_STATUSES, nextStatus, replyTarget, transition, type TicketEvent, type TicketStatus } from "./ticket.ts";

const ts = parseSlackTs;

const EVENTS: Record<string, TicketEvent> = {
	"drafted(reply)": { type: "drafted", kind: "reply", summary: "s", draft: "d", research: null },
	"drafted(action)": { type: "drafted", kind: "action", summary: "s", draft: "d", research: null },
	"drafted(none)": { type: "drafted", kind: "none", summary: "s", draft: "", research: null },
	"redrafted(reply)": { type: "redrafted", kind: "reply", summary: "s", draft: "d", research: null, keepDraft: false, keepOpen: false, keepResearch: false },
	"redrafted(none)": { type: "redrafted", kind: "none", summary: "s", draft: "", research: null, keepDraft: false, keepOpen: false, keepResearch: false },
	"redrafted(none, keepOpen)": { type: "redrafted", kind: "none", summary: "s", draft: "", research: null, keepDraft: true, keepOpen: true, keepResearch: false },
	replied_in_slack: { type: "replied_in_slack", texts: ["返信しました"] },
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
	[["open", "not_needed"], "redrafted(reply)", "open"],
	[["snoozed"], "redrafted(reply)", "snoozed"],
	[["open", "snoozed", "not_needed"], "redrafted(none)", "not_needed"],
	[["open"], "redrafted(none, keepOpen)", "open"],
	[["snoozed"], "redrafted(none, keepOpen)", "snoozed"],
	[["not_needed"], "redrafted(none, keepOpen)", "not_needed"],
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

describe("drafted research", () => {
	const drafted = (kind: "reply" | "action" | "none", research: string | null) =>
		transition("drafting", { type: "drafted", kind, summary: "s", draft: "d", research });

	it("queues research for a reply or an action ticket the draft step marked", () => {
		const pending = { status: "pending", question: "前回の結論", attempts: 0, lastError: null };
		expect(drafted("action", " 前回の結論 ")?.research).toEqual(pending);
		expect(drafted("reply", "前回の結論")?.research).toEqual(pending);
	});

	it("queues nothing for a none or a blank question", () => {
		expect(drafted("none", "調べる")?.research).toBeNull();
		expect(drafted("action", "  ")?.research).toBeNull();
		expect(drafted("action", null)?.research).toBeNull();
	});
});
