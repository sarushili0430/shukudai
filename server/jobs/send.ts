import type { ClaudeRunner } from "../claude/runner.ts";
import { applyEvent, getTicket, myUserId, ticketsWithStatus, type ApplyResult, type Db } from "../db.ts";
import { replyTarget, sendEvent } from "../domain/ticket.ts";
import type { TicketId } from "../domain/types.ts";

// The compare-and-set to sending is the double-send guard: only the caller that wins it may send.
export const startSend = (db: Db, id: TicketId, text: string, now: number): ApplyResult =>
	applyEvent(db, id, { type: "send_started", text }, now);

// Runs claude for a ticket already in sending. The send prompt checks Slack first, so a retry
// after a crash finds the earlier post instead of posting twice.
export async function performSend(db: Db, runner: ClaudeRunner, id: TicketId, now: () => number): Promise<ApplyResult> {
	const ticket = getTicket(db, id);
	if (!ticket) return { ok: false, reason: "not_found" };
	if (ticket.status !== "sending" || ticket.draft === null) return { ok: false, reason: "rejected" };
	const me = myUserId(db);
	if (!me) return applyEvent(db, id, { type: "send_failed", error: "no successful sync yet, user id unknown" }, now());
	const run = await runner.send({ myUserId: me, ...replyTarget(ticket), triggerTs: ticket.triggerTs, text: ticket.draft });
	return applyEvent(db, id, sendEvent(run.result, ticket.draft), now());
}

export async function reconcileSending(db: Db, runner: ClaudeRunner, now: () => number): Promise<void> {
	for (const t of ticketsWithStatus(db, ["sending"])) await performSend(db, runner, t.id, now);
}
