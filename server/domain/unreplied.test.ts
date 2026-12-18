import { describe, expect, it } from "vitest";
import { conversationKey, ticketKey } from "./ticket.ts";
import { parseChannelId, parseSlackTs, parseTicketId, parseUserId, type CollectedItem, type SlackMessage } from "./types.ts";
import { decideRechecks, planNewTickets, unrepliedTrigger } from "./unreplied.ts";

const me = parseUserId("UME");
const alice = parseUserId("UALICE");

const msg = (ts: string, userId = alice, extra: Partial<SlackMessage> = {}): SlackMessage => ({
	ts: parseSlackTs(ts),
	userId,
	userName: userId === me ? "me" : "alice",
	text: `message ${ts}`,
	isBot: false,
	...extra,
});

const item = (triggerTs: string, context: SlackMessage[], over: Partial<CollectedItem> = {}): CollectedItem => ({
	channelId: parseChannelId("C1"),
	channelName: "general",
	channelKind: "channel",
	triggerTs: parseSlackTs(triggerTs),
	threadTs: parseSlackTs("100.0"),
	permalink: "https://example.slack.com/archives/C1/p1",
	authorName: "alice",
	context,
	...over,
});

const none = { keys: new Set<string>(), claimedConversations: new Set<string>() };

describe("unrepliedTrigger", () => {
	it("is the trigger when nobody but others spoke after it", () => {
		expect(unrepliedTrigger(item("101.0", [msg("100.0", me), msg("101.0"), msg("102.0")]), me)?.ts).toBe("101.0");
	});
	it("is null once I posted after the trigger", () => {
		expect(unrepliedTrigger(item("101.0", [msg("101.0"), msg("103.0", me)]), me)).toBeNull();
	});
	it("ignores my messages before the trigger", () => {
		expect(unrepliedTrigger(item("101.0", [msg("99.0", me), msg("101.0")]), me)).not.toBeNull();
	});
	it("finds the trigger even when its ts is written with fewer digits", () => {
		expect(unrepliedTrigger(item("101.5", [msg("101.500000")]), me)).not.toBeNull();
	});
	it("compares ts numerically, not as strings", () => {
		// "99.0" sorts after "101.0" as a string but is earlier in time.
		expect(unrepliedTrigger(item("100.5", [msg("100.5"), msg("99.0", me)]), me)).not.toBeNull();
	});
	it("skips triggers I wrote, bot triggers, and items whose trigger is missing", () => {
		expect(unrepliedTrigger(item("101.0", [msg("101.0", me)]), me)).toBeNull();
		expect(unrepliedTrigger(item("101.0", [msg("101.0", alice, { isBot: true })]), me)).toBeNull();
		expect(unrepliedTrigger(item("101.0", [msg("102.0")]), me)).toBeNull();
	});
});

describe("planNewTickets", () => {
	it("keeps one ticket per conversation, at the oldest unreplied trigger", () => {
		const context = [msg("101.0"), msg("102.0")];
		const planned = planNewTickets([item("102.0", context), item("101.0", context)], me, none);
		expect(planned.map((p) => p.item.triggerTs)).toEqual(["101.0"]);
	});
	it("skips a trigger that already has a ticket in any status", () => {
		const i = item("101.0", [msg("101.0")]);
		expect(planNewTickets([i], me, { ...none, keys: new Set([ticketKey(i)]) })).toEqual([]);
	});
	it("anchors on a later trigger when the earliest already has a ticket", () => {
		const context = [msg("101.0"), msg("102.0")];
		const old = item("101.0", context);
		const planned = planNewTickets([old, item("102.0", context)], me, { ...none, keys: new Set([ticketKey(old)]) });
		expect(planned.map((p) => p.item.triggerTs)).toEqual(["102.0"]);
	});
	it("does not open a second ticket in a conversation that already has a live one", () => {
		const i = item("105.0", [msg("105.0")]);
		expect(planNewTickets([i], me, { ...none, claimedConversations: new Set([conversationKey(i)]) })).toEqual([]);
	});
	it("treats separate top-level channel messages as separate conversations", () => {
		const a = item("201.0", [msg("201.0")], { threadTs: null });
		const b = item("202.0", [msg("202.0")], { threadTs: null });
		expect(planNewTickets([a, b], me, none)).toHaveLength(2);
	});
});

describe("decideRechecks", () => {
	const id = parseTicketId("00000000-0000-4000-8000-000000000001");
	const tickets = new Map([[id, { triggerTs: parseSlackTs("101.0"), context: [msg("101.0")] }]]);

	it("marks replied when I posted after the trigger and merges new messages", () => {
		const [d] = decideRechecks([{ ticketId: id, messagesAfterTrigger: [msg("102.0"), msg("103.0", me)] }], me, tickets);
		expect(d).toMatchObject({ replied: true });
		expect(d?.context.map((m) => m.ts)).toEqual(["101.0", "102.0", "103.0"]);
	});
	it("does not count my messages from before the trigger", () => {
		const [d] = decideRechecks([{ ticketId: id, messagesAfterTrigger: [msg("100.0", me)] }], me, tickets);
		expect(d?.replied).toBe(false);
	});
	it("ignores rechecks for unknown tickets", () => {
		const other = parseTicketId("00000000-0000-4000-8000-000000000002");
		expect(decideRechecks([{ ticketId: other, messagesAfterTrigger: [msg("103.0", me)] }], me, tickets)).toEqual([]);
	});
});
