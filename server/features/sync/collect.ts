import { randomUUID } from "node:crypto";
import type { ClaudeRunner, Run, Usage } from "../../claude/runner.ts";
import type { ChannelsResult, CollectResult, ConversationRead, ThreadsResult } from "../../claude/schemas.ts";
import { myUserId, tx, type Db } from "../../db.ts";
import type { ChannelId, ChannelKind, SlackMessage, SlackTs, UserId } from "../../slack.ts";
import {
	applyEvent,
	existingTickets,
	getTicket,
	insertTicket,
	takeOverIdleThread,
	ticketsWithStatus,
	updateContext,
} from "../tickets/store.ts";
import { SYNC_OWNED, parseTicketId, type TicketId } from "../tickets/ticket.ts";
import {
	answeredTickets,
	channelHits,
	conversationsToRead,
	followMerges,
	mergeMessages,
	myMessagesIn,
	planTickets,
	threadsToFollow,
	triage,
	uniqueHits,
	type Fate,
	type HitFate,
} from "./unreplied.ts";
import type { SearchWindow } from "./window.ts";

type RunMetric = { name: "search" | "channels" | "follow" | "threads"; costUsd: number; durationMs: number; usage: Usage };

// Everything behind one collect, kept per sync run so a surprising number can be explained later.
export type CollectTrace = {
	runs: RunMetric[];
	search: CollectResult;
	channels: ChannelsResult;
	// What is new in the threads of live tickets. A failure here does not fail the sync: the next one reads from the same place.
	follow: ThreadsResult | null;
	threads: ThreadsResult | null;
	// One per hit, without its text.
	fates: { channelId: ChannelId; channelKind: ChannelKind; ts: SlackTs; fate: Fate }[];
};

type Totals = { cost: number; ms: number; trace: CollectTrace };

type CollectOutcome =
	| ({
			ok: true;
			myUserId: UserId;
			searchedUntil: number;
			fates: HitFate[];
			ticketsCreated: number;
			autoDone: number;
	  } & Totals)
	| ({ ok: false; error: string } & Totals);

// Two search runs and a read of the live tickets' threads side by side, then a threads run only when there are
// new candidates. The search for my own messages tells which live tickets I answered.
export async function collect(db: Db, runner: ClaudeRunner, window: SearchWindow, now: () => number): Promise<CollectOutcome> {
	const notRun = { ok: false, error: "not run" } as const;
	const trace: CollectTrace = { runs: [], search: notRun, channels: notRun, follow: null, threads: null, fates: [] };
	const measure = <R>(name: RunMetric["name"], run: Run<R>) => {
		trace.runs.push({ name, costUsd: run.costUsd, durationMs: run.durationMs, usage: run.usage });
		return run.result;
	};
	const totals = () => ({
		cost: trace.runs.reduce((sum, r) => sum + r.costUsd, 0),
		ms: trace.runs.reduce((sum, r) => sum + r.durationMs, 0),
		trace,
	});

	// Known from an earlier sync. Before the first one there is no ticket to follow either.
	const knownMe = myUserId(db);
	const following = knownMe ? threadsToFollow(ticketsWithStatus(db, ["drafting", "open", "snoozed"]), knownMe) : [];
	const [searchRun, channelsRun, followRun] = await Promise.all([
		runner.collect({ afterSec: window.afterSec, beforeSec: window.beforeSec }),
		runner.collectChannels(window),
		following.length > 0 ? runner.threads({ conversations: following, newOnly: true }) : null,
	]);
	const found = (trace.search = measure("search", searchRun));
	const channels = (trace.channels = measure("channels", channelsRun));
	if (followRun) trace.follow = measure("follow", followRun);
	if (!found.ok) return { ok: false, error: found.error, ...totals() };
	if (!channels.ok) return { ok: false, error: `channels: ${channels.error}`, ...totals() };
	const followed = trace.follow?.ok ? trace.follow.conversations : [];

	const me = found.myUserId;
	const mine = [...found.myMessages, ...myMessagesIn(followed, me)];
	const existing = existingTickets(db);
	const answeredIds = new Set(answeredTickets(ticketsWithStatus(db, SYNC_OWNED), mine).map((t) => t.id));
	const triaged = triage(uniqueHits([...found.hits, ...channelHits(channels)]), me, mine, existing, answeredIds);
	const newMessages = [...triaged.merges, ...followMerges(followed, me, existing.claimed, answeredIds)];

	let reads: ConversationRead[] = [];
	const requests = conversationsToRead(triaged.candidates);
	if (requests.length > 0) {
		const threads = (trace.threads = measure("threads", await runner.threads({ conversations: requests, newOnly: false })));
		if (!threads.ok) return { ok: false, error: `threads: ${threads.error}`, ...totals() };
		reads = threads.conversations;
	}
	const plan = planTickets(triaged.candidates, reads, me);
	const fates = [...triaged.settled, ...plan.fates];
	trace.fates = fates.map(({ hit, fate }) => ({ channelId: hit.channelId, channelKind: hit.channelKind, ts: hit.ts, fate }));

	return tx(db, () => {
		const at = now();
		let ticketsCreated = 0;
		for (const planned of plan.planned) {
			const newTicket = { ...planned.item, authorId: planned.trigger.userId };
			if (takeOverIdleThread(db, newTicket, at)) continue;
			if (insertTicket(db, parseTicketId(randomUUID()), newTicket, at)) ticketsCreated++;
		}
		let autoDone = 0;
		for (const id of answeredIds) if (applyEvent(db, id, { type: "replied_in_slack" }, at).ok) autoDone++;
		const merges = new Map<TicketId, SlackMessage[]>();
		for (const m of newMessages) merges.set(m.ticketId, [...(merges.get(m.ticketId) ?? []), m.message]);
		for (const [id, messages] of merges) {
			const ticket = getTicket(db, id);
			const context = ticket && mergeMessages(ticket.context, messages);
			if (context) updateContext(db, id, context, at);
		}
		return {
			ok: true as const,
			myUserId: me,
			searchedUntil: found.searchedUntil,
			fates,
			ticketsCreated,
			autoDone,
			...totals(),
		};
	});
}
