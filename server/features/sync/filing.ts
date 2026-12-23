// From collected messages to tickets: settle what needs no reading, read the conversations of the rest, plan tickets.
import { randomUUID } from "node:crypto";
import type { ClaudeRunner, Run } from "../../claude/runner.ts";
import type { MyMessage, SearchHit, ThreadsResult } from "../../claude/schemas.ts";
import type { Db } from "../../db.ts";
import type { SlackMessage, UserId } from "../../slack.ts";
import { existingTickets, getTicket, insertTicket, takeOverIdleThread, updateContext } from "../tickets/store.ts";
import { parseTicketId, type TicketId } from "../tickets/ticket.ts";
import {
	conversationsToRead,
	mergeMessages,
	planTickets,
	triage,
	uniqueHits,
	type HitFate,
	type Merge,
	type PlannedTicket,
} from "./unreplied.ts";

type Collected = { hits: readonly SearchHit[]; me: UserId; mine: readonly MyMessage[]; answered: ReadonlySet<TicketId> };

// `threads` is null when nothing had to be read.
type Filing = { threads: Run<ThreadsResult> | null } & (
	| { ok: true; planned: PlannedTicket[]; merges: Merge[]; fates: HitFate[] }
	| { ok: false; error: string }
);

export async function planFiling(db: Db, runner: ClaudeRunner, { hits, me, mine, answered }: Collected): Promise<Filing> {
	const { settled, candidates, merges } = triage(uniqueHits(hits), me, mine, existingTickets(db), answered);
	const conversations = conversationsToRead(candidates);
	const threads = conversations.length > 0 ? await runner.threads({ conversations, newOnly: false }) : null;
	if (threads && !threads.result.ok) return { threads, ok: false, error: `threads: ${threads.result.error}` };
	const plan = planTickets(candidates, threads?.result.ok ? threads.result.conversations : [], me);
	return { threads, ok: true, planned: plan.planned, merges, fates: [...settled, ...plan.fates] };
}

// Returns how many tickets are new. Call inside a transaction.
export function createTickets(db: Db, planned: readonly PlannedTicket[], at: number): number {
	let created = 0;
	for (const { item, trigger } of planned) {
		const newTicket = { ...item, authorId: trigger.userId };
		if (takeOverIdleThread(db, newTicket, at)) continue;
		if (insertTicket(db, parseTicketId(randomUUID()), newTicket, at)) created++;
	}
	return created;
}

export function addToTickets(db: Db, merges: readonly Merge[], at: number): void {
	const byTicket = new Map<TicketId, SlackMessage[]>();
	for (const m of merges) byTicket.set(m.ticketId, [...(byTicket.get(m.ticketId) ?? []), m.message]);
	for (const [id, messages] of byTicket) {
		const ticket = getTicket(db, id);
		const context = ticket && mergeMessages(ticket.context, messages);
		if (context) updateContext(db, id, context, at);
	}
}
