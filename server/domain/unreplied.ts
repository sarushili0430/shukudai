import { conversationKey, ticketKey } from "./ticket.ts";
import { compareTs } from "./types.ts";
import type { CollectedItem, Recheck, SlackMessage, Ticket, TicketId, UserId } from "./types.ts";

const repliedAfter = (messages: readonly SlackMessage[], me: UserId, triggerTs: Ticket["triggerTs"]) =>
	messages.some((m) => m.userId === me && compareTs(m.ts, triggerTs) > 0);

export type PlannedTicket = { item: CollectedItem; trigger: SlackMessage };

// A ticket needs the trigger itself, written by a human other than me, with no later message from me.
export function unrepliedTrigger(item: CollectedItem, me: UserId): SlackMessage | null {
	// Numeric match: the model may write "1.5" where Slack wrote "1.500000".
	const trigger = item.context.find((m) => compareTs(m.ts, item.triggerTs) === 0);
	if (!trigger || trigger.userId === me || trigger.isBot) return null;
	return repliedAfter(item.context, me, item.triggerTs) ? null : trigger;
}

export type ExistingTickets = {
	// ticketKey of every ticket ever created, whatever its status.
	keys: ReadonlySet<string>;
	// conversationKey of tickets in CLAIMS_CONVERSATION.
	claimedConversations: ReadonlySet<string>;
};

// One new ticket per conversation, anchored at its oldest unreplied trigger.
export function planNewTickets(items: readonly CollectedItem[], me: UserId, existing: ExistingTickets): PlannedTicket[] {
	const byConversation = new Map<string, PlannedTicket>();
	for (const item of items) {
		const trigger = unrepliedTrigger(item, me);
		if (!trigger || existing.keys.has(ticketKey(item))) continue;
		const conversation = conversationKey(item);
		if (existing.claimedConversations.has(conversation)) continue;
		const prev = byConversation.get(conversation);
		if (!prev || compareTs(item.triggerTs, prev.item.triggerTs) < 0) byConversation.set(conversation, { item, trigger });
	}
	return [...byConversation.values()];
}

export function mergeMessages(base: readonly SlackMessage[], extra: readonly SlackMessage[]): SlackMessage[] {
	const byTs = new Map(base.map((m) => [m.ts, m] as const));
	for (const m of extra) if (!byTs.has(m.ts)) byTs.set(m.ts, m);
	return [...byTs.values()].sort((a, b) => compareTs(a.ts, b.ts));
}

export type RecheckDecision = { ticketId: TicketId; replied: boolean; context: SlackMessage[] };

export function decideRechecks(
	rechecks: readonly Recheck[],
	me: UserId,
	tickets: ReadonlyMap<TicketId, Pick<Ticket, "triggerTs" | "context">>,
): RecheckDecision[] {
	return rechecks.flatMap((r) => {
		const t = tickets.get(r.ticketId);
		if (!t) return [];
		return [
			{
				ticketId: r.ticketId,
				replied: repliedAfter(r.messagesAfterTrigger, me, t.triggerTs),
				context: mergeMessages(t.context, r.messagesAfterTrigger),
			},
		];
	});
}
