import { randomUUID } from "node:crypto";
import type { ClaudeRunner } from "../claude/runner.ts";
import { applyEvent, existingTickets, getTicket, insertTicket, ticketsWithStatus, tx, updateContext, type Db } from "../db.ts";
import { SYNC_OWNED } from "../domain/ticket.ts";
import { parseTicketId, type ConversationRead, type SlackMessage, type TicketId, type UserId } from "../domain/types.ts";
import {
	answeredTickets,
	conversationsToRead,
	mergeMessages,
	planTickets,
	triage,
	uniqueHits,
	type HitFate,
} from "../domain/unreplied.ts";
import type { SearchWindow } from "../domain/window.ts";

export type CollectOutcome =
	| {
			ok: true;
			myUserId: UserId;
			searchedUntil: number;
			fates: HitFate[];
			ticketsCreated: number;
			autoDone: number;
			cost: number;
			ms: number;
	  }
	| { ok: false; error: string; cost: number; ms: number };

// One search run, then a threads run only when there are new candidates. Live tickets are never re-read:
// the search for my own messages tells which of them I answered.
export async function collect(db: Db, runner: ClaudeRunner, window: SearchWindow, now: () => number): Promise<CollectOutcome> {
	const search = await runner.collect(window);
	let cost = search.costUsd;
	let ms = search.durationMs;
	const found = search.result;
	if (!found.ok) return { ok: false, error: found.error, cost, ms };

	const answered = answeredTickets(ticketsWithStatus(db, SYNC_OWNED), found.myMessages);
	const answeredIds = new Set(answered.map((t) => t.id));
	const triaged = triage(uniqueHits(found.hits), found.myUserId, found.myMessages, existingTickets(db), answeredIds);

	let reads: ConversationRead[] = [];
	const requests = conversationsToRead(triaged.candidates);
	if (requests.length > 0) {
		const threads = await runner.threads({ conversations: requests });
		cost += threads.costUsd;
		ms += threads.durationMs;
		if (!threads.result.ok) return { ok: false, error: `threads: ${threads.result.error}`, cost, ms };
		reads = threads.result.conversations;
	}
	const plan = planTickets(triaged.candidates, reads, found.myUserId);

	return tx(db, () => {
		const at = now();
		let ticketsCreated = 0;
		for (const planned of plan.planned) {
			if (insertTicket(db, parseTicketId(randomUUID()), planned, at)) ticketsCreated++;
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
			fates: [...triaged.settled, ...plan.fates],
			ticketsCreated,
			autoDone,
			cost,
			ms,
		};
	});
}
