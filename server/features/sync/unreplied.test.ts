import { describe, expect, it } from "vitest";
import type { ConversationRead, MyMessage, SearchHit } from "../../claude/schemas.ts";
import { parseChannelId, parseSlackTs, parseUserId, type ChannelKind, type SlackMessage } from "../../slack.ts";
import type { ExistingTickets } from "../tickets/store.ts";
import { conversationKey, parseTicketId, ticketKey } from "../tickets/ticket.ts";
import {
	answeredTickets,
	answers,
	breakdown,
	conversationsToRead,
	planTickets,
	triage,
	uniqueHits,
} from "./unreplied.ts";

const me = parseUserId("UME");
const alice = parseUserId("UALICE");
const C1 = parseChannelId("C1");
const D1 = parseChannelId("D1");
const ts = parseSlackTs;

const hit = (at: string, over: Partial<SearchHit> = {}): SearchHit => ({
	channelId: C1,
	channelName: "general",
	channelKind: "channel",
	ts: ts(at),
	threadTs: ts("100.0"),
	permalink: "https://example.slack.com/archives/C1/p1",
	userId: alice,
	userName: "alice",
	text: `message ${at}`,
	isBot: false,
	...over,
});

const msg = (at: string, userId = alice): SlackMessage => ({
	ts: ts(at),
	userId,
	userName: userId === me ? "me" : "alice",
	text: `message ${at}`,
	isBot: false,
});

const mine = (at: string, over: Partial<MyMessage> = {}): MyMessage => ({
	channelId: C1,
	ts: ts(at),
	threadTs: ts("100.0"),
	text: `reply ${at}`,
	...over,
});

const read = (channelId: typeof C1, threadTs: string | null, messages: SlackMessage[]): ConversationRead => ({
	channelId,
	threadTs: threadTs === null ? null : ts(threadTs),
	messages,
});

const none: ExistingTickets = { keys: new Set(), claimed: new Map() };
const T1 = parseTicketId("00000000-0000-4000-8000-000000000001");
const at = (h: SearchHit) => ({ channelId: h.channelId, channelKind: h.channelKind, threadTs: h.threadTs, triggerTs: h.ts });

describe("answers", () => {
	const threaded = at(hit("101.0"));
	it("counts my later message in the same thread", () => {
		expect(answers(threaded, mine("102.0"))).toBe(true);
	});
	it("ignores my message before the trigger, in another thread, or in another channel", () => {
		expect(answers(threaded, mine("100.5"))).toBe(false);
		expect(answers(threaded, mine("102.0", { threadTs: ts("90.0") }))).toBe(false);
		expect(answers(threaded, mine("102.0", { threadTs: null }))).toBe(false);
		expect(answers(threaded, mine("102.0", { channelId: parseChannelId("C2") }))).toBe(false);
	});
	it("answers a top-level channel message only in its own thread", () => {
		const top = at(hit("200.0", { threadTs: null }));
		expect(answers(top, mine("201.0", { threadTs: ts("200.0") }))).toBe(true);
		expect(answers(top, mine("201.0", { threadTs: null }))).toBe(false);
	});
	it("answers a DM without a thread in the conversation, or in a thread on the trigger", () => {
		const dm = at(hit("300.0", { channelId: D1, channelKind: "dm", threadTs: null }));
		expect(answers(dm, mine("301.0", { channelId: D1, threadTs: null }))).toBe(true);
		expect(answers(dm, mine("301.0", { channelId: D1, threadTs: ts("300.0") }))).toBe(true);
		expect(answers(dm, mine("301.0", { channelId: D1, threadTs: ts("250.0") }))).toBe(false);
	});
	it("compares ts numerically, not as strings", () => {
		// "99.0" sorts after "101.0" as a string but is earlier in time.
		expect(answers(at(hit("100.5")), mine("99.0"))).toBe(false);
		expect(answers(at(hit("100.5")), mine("100.500001"))).toBe(true);
	});
});

describe("answeredTickets", () => {
	it("returns the live tickets one of my messages answers", () => {
		const t = { id: T1, ...at(hit("101.0")) };
		expect([...answeredTickets([t], [mine("102.0")]).keys()]).toEqual([T1]);
		expect([...answeredTickets([t], [mine("100.9")])]).toEqual([]);
	});

	it("gives what I wrote once each, oldest first, when the search and a followed thread overlap", () => {
		const t = { id: T1, ...at(hit("101.0")) };
		const found = answeredTickets([t], [mine("103.0"), mine("100.9"), mine("102.0"), mine("103.0")]);
		expect(found.get(T1)).toEqual(["reply 102.0", "reply 103.0"]);
	});
});

describe("uniqueHits", () => {
	it("keeps one hit for a DM found by both the mention and the DM search", () => {
		const h = hit("101.0", { channelId: D1, channelKind: "dm", threadTs: null });
		expect(uniqueHits([h, { ...h }])).toHaveLength(1);
	});
});

describe("triage", () => {
	it("settles hits from me, from bots, already ticketed, and already answered without reading", () => {
		const ticketed = hit("103.0");
		const out = triage(
			[hit("101.0", { userId: me }), hit("102.0", { isBot: true }), ticketed, hit("104.0")],
			me,
			[mine("105.0")],
			{ ...none, keys: new Set([ticketKey({ channelId: C1, triggerTs: ticketed.ts })]) },
			new Set(),
		);
		expect(out.settled.map((f) => f.fate)).toEqual(["from_self", "from_bot", "already_ticket", "already_replied"]);
		expect(out.candidates).toEqual([]);
	});
	it("merges a new message into the live ticket that claims its conversation", () => {
		const h = hit("105.0");
		const out = triage([h], me, [], { ...none, claimed: new Map([[conversationKey(at(h)), T1]]) }, new Set());
		expect(out.settled).toEqual([{ hit: h, fate: "merged_into_live_ticket" }]);
		expect(out.merges).toEqual([{ ticketId: T1, message: msg("105.0") }]);
	});
	it("lets a newer message open its own ticket once I answered the live one", () => {
		const h = hit("105.0");
		const out = triage([h], me, [], { ...none, claimed: new Map([[conversationKey(at(h)), T1]]) }, new Set([T1]));
		expect(out.candidates).toEqual([h]);
	});
	it("leaves everything else as a candidate", () => {
		expect(triage([hit("101.0")], me, [], none, new Set()).candidates).toHaveLength(1);
	});
});

describe("conversationsToRead", () => {
	it("reads each conversation once, a channel thread by its root and a DM from just before its oldest candidate", () => {
		const dm = (t: string) => hit(t, { channelId: D1, channelKind: "dm" as ChannelKind, threadTs: null });
		expect(conversationsToRead([hit("101.0"), hit("102.0"), dm("302.5"), dm("301.5"), hit("400.0", { threadTs: null })])).toEqual([
			{ channelId: C1, threadTs: ts("100.0"), oldest: ts("100.000000") },
			{ channelId: D1, threadTs: null, oldest: ts("300.000000") },
			{ channelId: C1, threadTs: ts("400.0"), oldest: ts("399.000000") },
		]);
	});
});

describe("planTickets", () => {
	it("makes a ticket when only others spoke after the trigger", () => {
		const { planned, fates } = planTickets([hit("101.0")], [read(C1, "100.0", [msg("100.0", me), msg("101.0"), msg("102.0")])], me);
		expect(planned.map((p) => p.trigger.ts)).toEqual(["101.0"]);
		expect(fates.map((f) => f.fate)).toEqual(["became_ticket"]);
	});
	it("marks already_replied when the read shows my later message, and not for my earlier one", () => {
		const replied = planTickets([hit("101.0")], [read(C1, "100.0", [msg("101.0"), msg("103.0", me)])], me);
		expect(replied.fates.map((f) => f.fate)).toEqual(["already_replied"]);
		const earlier = planTickets([hit("101.0")], [read(C1, "100.0", [msg("99.0", me), msg("101.0")])], me);
		expect(earlier.fates.map((f) => f.fate)).toEqual(["became_ticket"]);
	});
	it("finds the trigger when its ts is written with fewer digits", () => {
		const { fates } = planTickets([hit("101.5")], [read(C1, "100.0", [msg("101.500000")])], me);
		expect(fates.map((f) => f.fate)).toEqual(["became_ticket"]);
	});
	it("reports context_missing when the read lacks the trigger", () => {
		const { planned, fates } = planTickets([hit("101.0")], [read(C1, "100.0", [msg("102.0")])], me);
		expect(planned).toEqual([]);
		expect(fates.map((f) => f.fate)).toEqual(["context_missing"]);
	});
	it("keeps one ticket per conversation, at the oldest unreplied trigger", () => {
		const context = [msg("101.0"), msg("102.0")];
		const { planned, fates } = planTickets([hit("102.0"), hit("101.0")], [read(C1, "100.0", context)], me);
		expect(planned.map((p) => p.item.triggerTs)).toEqual(["101.0"]);
		expect(fates.map((f) => [f.hit.ts, f.fate])).toEqual([
			["102.0", "merged_into_live_ticket"],
			["101.0", "became_ticket"],
		]);
	});
	it("treats separate top-level channel messages as separate conversations", () => {
		const a = hit("201.0", { threadTs: null });
		const b = hit("202.0", { threadTs: null });
		const { planned } = planTickets([a, b], [read(C1, "201.0", [msg("201.0")]), read(C1, "202.0", [msg("202.0")])], me);
		expect(planned).toHaveLength(2);
	});
});

describe("breakdown", () => {
	it("counts every fate overall and per channel kind", () => {
		const dm = hit("301.0", { channelId: D1, channelKind: "dm", threadTs: null });
		const b = breakdown([
			{ hit: hit("101.0"), fate: "became_ticket" },
			{ hit: dm, fate: "already_replied" },
			{ hit: dm, fate: "from_self" },
		]);
		expect(b.total).toBe(3);
		expect(b.byFate).toMatchObject({ became_ticket: 1, already_replied: 1, from_self: 1, from_bot: 0 });
		expect(b.byKind.dm).toMatchObject({ already_replied: 1, from_self: 1, became_ticket: 0 });
		expect(b.byKind.group_dm.became_ticket).toBe(0);
	});
});
