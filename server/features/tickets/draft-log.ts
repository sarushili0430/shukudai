// What the draft step wrote and what I made of it: the ai_drafts table. A ticket's own draft is overwritten by an edit,
// a redraft and a send, and the ticket is deleted with age. These rows keep the AI's side as it was, next to mine.
import { numOrNull, str, strOrNull, type Db } from "../../db.ts";
import { parseTicketId, type Ticket, type TicketEvent, type TicketId, type TicketKind } from "./ticket.ts";

type KindOverride = "dismiss" | "reopen";

type AiDraft = {
	ticketId: TicketId;
	kind: TicketKind;
	// null when it was overwritten before this table existed.
	draft: string | null;
	// False when my edited text was kept, so I never saw this one.
	shown: boolean;
	createdAt: number;
	// The text I pressed send on, and the text Slack then held. On the draft that was showing when I sent.
	submittedText: string | null;
	sentText: string | null;
	sentAt: number | null;
	kindOverride: KindOverride | null;
	overriddenAt: number | null;
};

// A dismissed action is finished work (完了にする), so only a dismissed reply (対応不要) contradicts the AI.
function overrideOf(kind: TicketKind | null, event: KindOverride): KindOverride | null {
	if (event === "dismiss") return kind === "reply" ? "dismiss" : null;
	return kind === "none" ? "reopen" : null;
}

const latest = (where = "") => `(SELECT max(id) FROM ai_drafts WHERE ticket_id = ? ${where})`;

// Call in the transaction that applies the event. `before` is the ticket as it was until then.
export function logDraftEvent(db: Db, before: Ticket, event: TicketEvent, now: number): void {
	switch (event.type) {
		case "drafted":
		case "redrafted": {
			const shown = event.type === "drafted" || !event.keepDraft;
			db.prepare("INSERT INTO ai_drafts (ticket_id, kind, draft, shown, created_at) VALUES (?, ?, ?, ?, ?)").run(
				before.id,
				event.kind,
				event.draft,
				Number(shown),
				now,
			);
			return;
		}
		case "send_succeeded":
			db.prepare(`UPDATE ai_drafts SET submitted_text = ?, sent_text = ?, sent_at = ? WHERE id = ${latest("AND shown = 1")}`).run(
				before.draft,
				event.sentText,
				now,
				before.id,
			);
			return;
		case "dismiss":
		case "reopen": {
			// Reopening a snoozed ticket only ends its snooze.
			if (before.status === "snoozed" && event.type === "reopen") return;
			// Undoing an override clears it.
			const override = overrideOf(before.kind, event.type);
			db.prepare(`UPDATE ai_drafts SET kind_override = ?, overridden_at = ? WHERE id = ${latest()}`).run(
				override,
				override && now,
				before.id,
			);
			return;
		}
	}
}

// Oldest first. Outlives the tickets.
export function listAiDrafts(db: Db): AiDraft[] {
	return db
		.prepare("SELECT * FROM ai_drafts ORDER BY id")
		.all()
		.map((r) => ({
			ticketId: parseTicketId(str(r.ticket_id!)),
			kind: str(r.kind!) as TicketKind,
			draft: strOrNull(r.draft!),
			shown: Number(r.shown) === 1,
			createdAt: Number(r.created_at),
			submittedText: strOrNull(r.submitted_text!),
			sentText: strOrNull(r.sent_text!),
			sentAt: numOrNull(r.sent_at!),
			kindOverride: strOrNull(r.kind_override!) as KindOverride | null,
			overriddenAt: numOrNull(r.overridden_at!),
		}));
}
