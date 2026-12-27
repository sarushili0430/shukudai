import type { ClaudeRunner } from "../../claude/runner.ts";
import { dayOf } from "../../day.ts";
import type { Db } from "../../db.ts";
import type { UserId } from "../../slack.ts";
import { applyEvent, getTicket, ticketsAwaitingDraft } from "../tickets/store.ts";
import { draftEvent } from "../tickets/ticket.ts";

// Keeps one claude -p prompt to a size the model handles well.
const CHUNK = 10;

type DraftSummary = { drafted: number; cost: number; ms: number; error: string | null };

// New tickets, and older ones whose conversation moved on. The ones that fail to draft are retried by the next sync.
export async function draftPending(db: Db, runner: ClaudeRunner, me: UserId, now: () => number): Promise<DraftSummary> {
	const pending = ticketsAwaitingDraft(db);
	const out: DraftSummary = { drafted: 0, cost: 0, ms: 0, error: null };
	for (let i = 0; i < pending.length; i += CHUNK) {
		const chunk = pending.slice(i, i + CHUNK);
		const asked = { myUserId: me, today: dayOf(now()) };
		const inputs = new Map(
			chunk.map(({ id, channelName, channelKind, authorName, triggerTs, context }) => [
				id,
				{ ticketId: id, channelName, channelKind, authorName, triggerTs, context },
			]),
		);
		const run = await runner.draft({ ...asked, tickets: [...inputs.values()] });
		out.cost += run.costUsd;
		out.ms += run.durationMs;
		if (!run.result.ok) {
			out.error = run.result.error;
			continue;
		}
		for (const d of run.result.drafts) {
			const input = inputs.get(d.ticketId);
			if (!input) continue;
			// Read again: the user may have edited, reopened or closed it during the run.
			const ticket = getTicket(db, d.ticketId);
			if (!ticket) continue;
			const { kind, summary, draft, research } = d;
			const source = { input: { ...asked, ticket: input }, ...run.by };
			if (applyEvent(db, ticket.id, draftEvent(ticket, { kind, summary, draft, research }), now(), source).ok) out.drafted++;
		}
	}
	return out;
}
