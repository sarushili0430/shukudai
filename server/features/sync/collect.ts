import type { ClaudeRunner, Run, Usage } from "../../claude/runner.ts";
import type { ChannelsResult, CollectResult, ThreadsResult } from "../../claude/schemas.ts";
import { myUserId, tx, type Db } from "../../db.ts";
import type { ChannelId, ChannelKind, SlackTs, UserId } from "../../slack.ts";
import { applyEvent, existingTickets, ticketsWithStatus } from "../tickets/store.ts";
import { SYNC_OWNED } from "../tickets/ticket.ts";
import { addToTickets, createTickets, planFiling } from "./filing.ts";
import { answeredTickets, channelHits, followMerges, myMessagesIn, threadsToFollow, type Fate, type HitFate } from "./unreplied.ts";
import type { SearchWindow } from "./window.ts";

export type RunMetric = {
	name: "search" | "channels" | "follow" | "threads" | "catch_up" | "catch_up_threads";
	costUsd: number;
	durationMs: number;
	usage: Usage;
};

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
		runner.collect(window),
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
	if (channels.myUserId !== me) return { ok: false, error: `searched as ${me} and as ${channels.myUserId}`, ...totals() };
	const mine = [...found.myMessages, ...myMessagesIn(followed, me)];
	const { claimed } = existingTickets(db);
	const replies = answeredTickets(ticketsWithStatus(db, SYNC_OWNED), mine);
	const answered = new Set(replies.keys());
	const filing = await planFiling(db, runner, { hits: [...found.hits, ...channelHits(channels)], me, mine, answered });
	if (filing.threads) trace.threads = measure("threads", filing.threads);
	if (!filing.ok) return { ok: false, error: filing.error, ...totals() };
	const { fates } = filing;
	trace.fates = fates.map(({ hit, fate }) => ({ channelId: hit.channelId, channelKind: hit.channelKind, ts: hit.ts, fate }));

	return tx(db, () => {
		const at = now();
		const ticketsCreated = createTickets(db, filing.planned, at);
		let autoDone = 0;
		for (const [id, texts] of replies) if (applyEvent(db, id, { type: "replied_in_slack", texts }, at).ok) autoDone++;
		addToTickets(db, [...filing.merges, ...followMerges(followed, me, claimed, answered)], at);
		return { ok: true as const, myUserId: me, fates, ticketsCreated, autoDone, ...totals() };
	});
}
