import { randomUUID } from "node:crypto";
import type { ClaudeRunner, Run } from "../claude/runner.ts";
import { applyEvent, existingTickets, insertTicket, ticketsWithStatus, updateContext, type Db } from "../db.ts";
import { RECHECKABLE } from "../domain/ticket.ts";
import { parseTicketId, type CollectResult } from "../domain/types.ts";
import { decideRechecks, planNewTickets } from "../domain/unreplied.ts";
import type { SearchWindow } from "../domain/window.ts";

export function runCollect(db: Db, runner: ClaudeRunner, window: SearchWindow): Promise<Run<CollectResult>> {
	const rechecks = ticketsWithStatus(db, RECHECKABLE).map((t) => ({
		ticketId: t.id,
		channelId: t.channelId,
		channelKind: t.channelKind,
		threadTs: t.threadTs,
		triggerTs: t.triggerTs,
	}));
	return runner.collect({ afterSec: window.afterSec, beforeSec: window.beforeSec, rechecks });
}

export function applyCollect(
	db: Db,
	result: Extract<CollectResult, { ok: true }>,
	now: number,
): { ticketsCreated: number; autoDone: number } {
	let ticketsCreated = 0;
	for (const planned of planNewTickets(result.items, result.myUserId, existingTickets(db))) {
		if (insertTicket(db, parseTicketId(randomUUID()), planned, now)) ticketsCreated++;
	}
	const live = new Map(ticketsWithStatus(db, RECHECKABLE).map((t) => [t.id, t]));
	let autoDone = 0;
	for (const d of decideRechecks(result.rechecks, result.myUserId, live)) {
		updateContext(db, d.ticketId, d.context, now);
		if (d.replied && applyEvent(db, d.ticketId, { type: "replied_in_slack" }, now).ok) autoDone++;
	}
	return { ticketsCreated, autoDone };
}
