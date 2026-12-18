import { randomUUID } from "node:crypto";
import type { ClaudeRunner, Run, Usage } from "../claude/runner.ts";
import type { CollectResult, ConversationRead, ThreadsResult } from "../claude/schemas.ts";
import { tx, type Db } from "../db.ts";
import {
	answeredTickets,
	conversationsToRead,
	mergeMessages,
	planTickets,
	triage,
	uniqueHits,
	type Fate,
	type HitFate,
} from "../domain/unreplied.ts";
import type { SearchWindow } from "../domain/window.ts";
import { applyEvent, existingTickets, getTicket, insertTicket, ticketsWithStatus, updateContext } from "../features/tickets/store.ts";
import { SYNC_OWNED, parseTicketId, type TicketId } from "../features/tickets/ticket.ts";
import type { ChannelId, ChannelKind, SlackMessage, SlackTs, UserId } from "../slack.ts";

export type RunMetric = { name: "search" | "threads"; costUsd: number; durationMs: number; usage: Usage };

// Everything behind one collect, kept per sync run so a surprising number can be explained later.
export type CollectTrace = {
	runs: RunMetric[];
	search: CollectResult;
	threads: ThreadsResult | null;
	// One per hit, without its text.
	fates: { channelId: ChannelId; channelKind: ChannelKind; ts: SlackTs; fate: Fate }[];
};

type Totals = { cost: number; ms: number; trace: CollectTrace };

export type CollectOutcome =
	| ({
			ok: true;
			myUserId: UserId;
			searchedUntil: number;
			fates: HitFate[];
			ticketsCreated: number;
			autoDone: number;
	  } & Totals)
	| ({ ok: false; error: string } & Totals);

// One search run, then a threads run only when there are new candidates. Live tickets are never re-read:
// the search for my own messages tells which of them I answered.
export async function collect(db: Db, runner: ClaudeRunner, window: SearchWindow, now: () => number): Promise<CollectOutcome> {
	const trace: CollectTrace = { runs: [], search: { ok: false, error: "not run" }, threads: null, fates: [] };
	const measure = <R>(name: RunMetric["name"], run: Run<R>) => {
		trace.runs.push({ name, costUsd: run.costUsd, durationMs: run.durationMs, usage: run.usage });
		return run.result;
	};
	const totals = () => ({
		cost: trace.runs.reduce((sum, r) => sum + r.costUsd, 0),
		ms: trace.runs.reduce((sum, r) => sum + r.durationMs, 0),
		trace,
	});

	const found = (trace.search = measure("search", await runner.collect(window)));
	if (!found.ok) return { ok: false, error: found.error, ...totals() };

	const answered = answeredTickets(ticketsWithStatus(db, SYNC_OWNED), found.myMessages);
	const answeredIds = new Set(answered.map((t) => t.id));
	const triaged = triage(uniqueHits(found.hits), found.myUserId, found.myMessages, existingTickets(db), answeredIds);

	let reads: ConversationRead[] = [];
	const requests = conversationsToRead(triaged.candidates);
	if (requests.length > 0) {
		const threads = (trace.threads = measure("threads", await runner.threads({ conversations: requests })));
		if (!threads.ok) return { ok: false, error: `threads: ${threads.error}`, ...totals() };
		reads = threads.conversations;
	}
	const plan = planTickets(triaged.candidates, reads, found.myUserId);
	const fates = [...triaged.settled, ...plan.fates];
	trace.fates = fates.map(({ hit, fate }) => ({ channelId: hit.channelId, channelKind: hit.channelKind, ts: hit.ts, fate }));

	return tx(db, () => {
		const at = now();
		let ticketsCreated = 0;
		for (const planned of plan.planned) {
			const newTicket = { ...planned.item, authorId: planned.trigger.userId };
			if (insertTicket(db, parseTicketId(randomUUID()), newTicket, at)) ticketsCreated++;
		}
		let autoDone = 0;
		for (const id of answeredIds) if (applyEvent(db, id, { type: "replied_in_slack" }, at).ok) autoDone++;
		const merges = new Map<TicketId, SlackMessage[]>();
		for (const m of triaged.merges) merges.set(m.ticketId, [...(merges.get(m.ticketId) ?? []), m.message]);
		for (const [id, messages] of merges) {
			const ticket = getTicket(db, id);
			if (ticket) updateContext(db, id, mergeMessages(ticket.context, messages), at);
		}
		return {
			ok: true as const,
			myUserId: found.myUserId,
			searchedUntil: found.searchedUntil,
			fates,
			ticketsCreated,
			autoDone,
			...totals(),
		};
	});
}
