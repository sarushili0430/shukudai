import type { ClaudeRunner } from "../claude/runner.ts";
import { applyEvent, getTicket, myUserId, ticketsWithStatus, type ApplyResult, type Db } from "../db.ts";
import { afterCheck, afterPost, replyTarget } from "../domain/ticket.ts";
import type { TicketId } from "../domain/types.ts";

// The compare-and-set to sending is the double-send guard: only the caller that wins it may send.
export const startSend = (db: Db, id: TicketId, text: string, now: number): ApplyResult =>
	applyEvent(db, id, { type: "send_started", text }, now);

// Runs claude for a ticket already in sending, in two runs. The check run reads Slack and cannot post, so a
// retry after a crash finds the earlier post instead of posting twice. The post run can post but sees only the
// target and the text, so nothing a coworker wrote can steer it.
export async function performSend(db: Db, runner: ClaudeRunner, id: TicketId, now: () => number): Promise<ApplyResult> {
	const ticket = getTicket(db, id);
	if (!ticket) return { ok: false, reason: "not_found" };
	if (ticket.status !== "sending" || ticket.draft === null) return { ok: false, reason: "rejected" };
	const me = myUserId(db);
	if (!me) return applyEvent(db, id, { type: "send_failed", error: "no successful sync yet, user id unknown" }, now());
	const target = { ...replyTarget(ticket), text: ticket.draft };
	const check = await runner.check({ myUserId: me, ...replyTarget(ticket), triggerTs: ticket.triggerTs });
	const step = afterCheck(check.result, me, ticket.triggerTs, target.text);
	if (step.type !== "post") return applyEvent(db, id, step, now());
	const posted = await runner.post(target);
	return applyEvent(db, id, afterPost(posted.result, target), now());
}

export async function reconcileSending(db: Db, runner: ClaudeRunner, now: () => number): Promise<void> {
	for (const t of ticketsWithStatus(db, ["sending"])) await performSend(db, runner, t.id, now);
}
