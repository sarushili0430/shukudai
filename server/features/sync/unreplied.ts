import type { ChannelsResult, ConversationRead, ConversationRequest, MyMessage, SearchHit } from "../../claude/schemas.ts";
import {
	CHANNEL_KINDS,
	compareTs,
	parseSlackTs,
	type ChannelId,
	type ChannelKind,
	type SlackMessage,
	type SlackTs,
	type UserId,
} from "../../slack.ts";
import type { ExistingTickets } from "../tickets/store.ts";
import { conversationKey, replyTarget, targetKey, ticketKey, type Located, type Ticket, type TicketId } from "../tickets/ticket.ts";

// Where each collected message went. Every hit of a sync gets exactly one.
export const FATES = [
	"became_ticket",
	"merged_into_live_ticket",
	"already_ticket",
	"already_replied",
	"from_self",
	"from_bot",
	// Its conversation was read but did not contain it, so nothing could be planned.
	"context_missing",
] as const;
export type Fate = (typeof FATES)[number];
export type HitFate = { hit: SearchHit; fate: Fate };

type FateCounts = Record<Fate, number>;
// Where a sync's messages went, overall and per channel kind. Counts only, never text.
export type Breakdown = { total: number; byFate: FateCounts; byKind: Record<ChannelKind, FateCounts> };

const zeroCounts = () => Object.fromEntries(FATES.map((f) => [f, 0])) as FateCounts;

export function breakdown(fates: readonly HitFate[]): Breakdown {
	const byKind = Object.fromEntries(CHANNEL_KINDS.map((k) => [k, zeroCounts()])) as Breakdown["byKind"];
	const out: Breakdown = { total: fates.length, byFate: zeroCounts(), byKind };
	for (const { hit, fate } of fates) {
		out.byFate[fate]++;
		out.byKind[hit.channelKind][fate]++;
	}
	return out;
}

const located = (h: SearchHit): Located => ({
	channelId: h.channelId,
	channelKind: h.channelKind,
	threadTs: h.threadTs,
	triggerTs: h.ts,
});

// My message answers the one at `t` when it came later in t's reply conversation: the same thread, or for a
// DM or group DM without a thread, the conversation itself or a thread started on t.
export function answers(t: Located, mine: MyMessage): boolean {
	if (mine.channelId !== t.channelId || compareTs(mine.ts, t.triggerTs) <= 0) return false;
	const root = replyTarget(t).threadTs;
	if (root === null) return mine.threadTs === null || compareTs(mine.threadTs, t.triggerTs) === 0;
	return mine.threadTs !== null && compareTs(mine.threadTs, root) === 0;
}

// The live tickets I answered, each with what I wrote, oldest first. The search and a followed thread may both hold a message.
export function answeredTickets(tickets: readonly (Located & { id: TicketId })[], mine: readonly MyMessage[]): Map<TicketId, string[]> {
	const out = new Map<TicketId, string[]>();
	for (const t of tickets) {
		const byTs = new Map(mine.filter((m) => answers(t, m)).map((m) => [m.ts, m]));
		if (byTs.size > 0) out.set(t.id, [...byTs.values()].sort((a, b) => compareTs(a.ts, b.ts)).map((m) => m.text));
	}
	return out;
}

// Slack matches "<!channel>" as the word channel, which also finds links with channel= in them.
const BROADCAST = /<!(channel|here|everyone)(\|[^>]*)?>/;

export const onlyBroadcasts = (hits: readonly SearchHit[]): SearchHit[] => hits.filter((h) => BROADCAST.test(h.text));

export const channelHits = (r: Extract<ChannelsResult, { ok: true }>): SearchHit[] => [...onlyBroadcasts(r.broadcasts), ...r.threadMessages];

// The searches overlap, for one on a DM that mentions me.
export function uniqueHits(hits: readonly SearchHit[]): SearchHit[] {
	const byKey = new Map<string, SearchHit>();
	for (const h of hits) {
		const key = ticketKey({ channelId: h.channelId, triggerTs: h.ts });
		if (!byKey.has(key)) byKey.set(key, h);
	}
	return [...byKey.values()];
}

// A new message for the context of the live ticket that claims its conversation.
export type Merge = { ticketId: TicketId; message: SlackMessage };

type Triage = {
	settled: HitFate[];
	// Hits that need their conversation read before a ticket can be planned.
	candidates: SearchHit[];
	merges: Merge[];
};

const toMessage = (h: SearchHit): SlackMessage => ({
	ts: h.ts,
	userId: h.userId,
	userName: h.userName,
	text: h.text,
	isBot: h.isBot,
});

// Settles every hit that needs no reading. `answered` are live tickets this sync will close, so they no
// longer claim their conversation and a newer message there can open a ticket of its own.
export function triage(
	hits: readonly SearchHit[],
	me: UserId,
	mine: readonly MyMessage[],
	existing: ExistingTickets,
	answered: ReadonlySet<TicketId>,
): Triage {
	const out: Triage = { settled: [], candidates: [], merges: [] };
	const settle = (hit: SearchHit, fate: Fate) => out.settled.push({ hit, fate });
	for (const hit of hits) {
		if (hit.userId === me) settle(hit, "from_self");
		else if (hit.isBot) settle(hit, "from_bot");
		else if (existing.keys.has(ticketKey({ channelId: hit.channelId, triggerTs: hit.ts }))) settle(hit, "already_ticket");
		else if (mine.some((m) => answers(located(hit), m))) settle(hit, "already_replied");
		else {
			const owner = existing.claimed.get(conversationKey(located(hit)));
			if (owner === undefined || answered.has(owner)) out.candidates.push(hit);
			else {
				settle(hit, "merged_into_live_ticket");
				out.merges.push({ ticketId: owner, message: toMessage(hit) });
			}
		}
	}
	return out;
}

// Slack's `oldest` is exclusive, so start one second early to include the trigger itself.
const justBefore = (ts: SlackTs) => parseSlackTs(`${Number(ts.split(".")[0]) - 1}.000000`);

// One read per conversation, starting at its oldest candidate.
export function conversationsToRead(candidates: readonly SearchHit[]): ConversationRequest[] {
	const byKey = new Map<string, ConversationRequest>();
	for (const hit of candidates) {
		const key = conversationKey(located(hit));
		const oldest = justBefore(hit.ts);
		const prev = byKey.get(key);
		if (!prev) byKey.set(key, { ...replyTarget(located(hit)), oldest });
		else if (compareTs(oldest, prev.oldest) < 0) prev.oldest = oldest;
	}
	return [...byKey.values()];
}

// The searches find no message that neither names me nor sits in a thread I posted in. So a live ticket in a
// channel thread where I have said nothing is read again, from the last message it holds.
export function threadsToFollow(live: readonly Ticket[], me: UserId): ConversationRequest[] {
	return live
		.filter((t) => t.channelKind === "channel" && !t.context.some((m) => m.userId === me))
		.map((t) => ({ ...replyTarget(t), oldest: t.context.at(-1)?.ts ?? t.triggerTs }));
}

// A followed thread may show my reply before the search has indexed it.
export const myMessagesIn = (reads: readonly ConversationRead[], me: UserId): MyMessage[] =>
	reads.flatMap((r) =>
		r.messages.filter((m) => m.userId === me).map((m) => ({ channelId: r.channelId, ts: m.ts, threadTs: r.threadTs, text: m.text })),
	);

export function followMerges(
	reads: readonly ConversationRead[],
	me: UserId,
	claimed: ExistingTickets["claimed"],
	answered: ReadonlySet<TicketId>,
): Merge[] {
	return reads.flatMap((r) => {
		const ticketId = claimed.get(targetKey(r));
		if (ticketId === undefined || answered.has(ticketId)) return [];
		return r.messages.filter((m) => m.userId !== me && !m.isBot).map((message) => ({ ticketId, message }));
	});
}

type CollectedItem = {
	channelId: ChannelId;
	channelName: string;
	channelKind: ChannelKind;
	triggerTs: SlackTs;
	threadTs: SlackTs | null;
	permalink: string;
	authorName: string;
	// Always contains the trigger and every message after it.
	context: SlackMessage[];
};

export type PlannedTicket = { item: CollectedItem; trigger: SlackMessage };

const byTs = (messages: readonly SlackMessage[]) => [...messages].sort((a, b) => compareTs(a.ts, b.ts));

// Decides the candidates once their conversations are read: one ticket per conversation, anchored at its
// oldest unreplied message. Later unreplied messages there are part of that ticket's context.
export function planTickets(
	candidates: readonly SearchHit[],
	reads: readonly ConversationRead[],
	me: UserId,
): { planned: PlannedTicket[]; fates: HitFate[] } {
	const contexts = new Map(reads.map((r) => [targetKey(r), byTs(r.messages)]));
	const fates: HitFate[] = [];
	const anchors = new Map<string, PlannedTicket>();
	const unreplied: { hit: SearchHit; key: string }[] = [];
	for (const hit of candidates) {
		const key = conversationKey(located(hit));
		const context = contexts.get(key) ?? [];
		const trigger = context.find((m) => compareTs(m.ts, hit.ts) === 0);
		if (!trigger) fates.push({ hit, fate: "context_missing" });
		else if (context.some((m) => m.userId === me && compareTs(m.ts, hit.ts) > 0)) fates.push({ hit, fate: "already_replied" });
		else {
			unreplied.push({ hit, key });
			const prev = anchors.get(key);
			if (!prev || compareTs(hit.ts, prev.item.triggerTs) < 0) anchors.set(key, { item: toItem(hit, context), trigger });
		}
	}
	for (const { hit, key } of unreplied) {
		const anchored = compareTs(anchors.get(key)!.item.triggerTs, hit.ts) === 0;
		fates.push({ hit, fate: anchored ? "became_ticket" : "merged_into_live_ticket" });
	}
	return { planned: [...anchors.values()], fates };
}

const toItem = (hit: SearchHit, context: SlackMessage[]): CollectedItem => ({
	channelId: hit.channelId,
	channelName: hit.channelName,
	channelKind: hit.channelKind,
	triggerTs: hit.ts,
	threadTs: hit.threadTs,
	permalink: hit.permalink,
	authorName: hit.userName,
	context,
});

// null when the ticket already holds every one of them.
export function mergeMessages(base: readonly SlackMessage[], extra: readonly SlackMessage[]): SlackMessage[] | null {
	const merged = [...base];
	for (const m of extra) if (!merged.some((x) => compareTs(x.ts, m.ts) === 0)) merged.push(m);
	return merged.length === base.length ? null : byTs(merged);
}
