// What the draft step wrote and what I made of it: the ai_drafts table. A ticket's own draft is overwritten by an edit,
// a redraft and a send, and the ticket is deleted with age. These rows keep the AI's side as it was, next to mine.
import { numOrNull, str, strOrNull, type Db } from "../../db.ts";
import type { ChannelKind, SlackMessage, SlackTs, UserId } from "../../slack.ts";
import { parseTicketId, type Ticket, type TicketEvent, type TicketId, type TicketKind } from "./ticket.ts";

// Everything the draft step was given for one ticket, so that the same question can be put to another prompt.
type DraftStepInput = {
	myUserId: UserId;
	today: string;
	ticket: {
		ticketId: TicketId;
		channelName: string;
		channelKind: ChannelKind;
		authorName: string;
		triggerTs: SlackTs;
		context: SlackMessage[];
	};
};
export type DraftSource = { input: DraftStepInput; model: string; promptHash: string };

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
	// null for a draft from before this was kept.
	source: DraftSource | null;
	// What I wrote straight in Slack instead, oldest first. On the draft that was showing. In a DM some of it may be about
	// something else.
	replyTexts: string[] | null;
	repliedAt: number | null;
};

// A dismissed action is finished work (完了にする), so only a dismissed reply (対応不要) contradicts the AI.
function overrideOf(kind: TicketKind | null, event: KindOverride): KindOverride | null {
	if (event === "dismiss") return kind === "reply" ? "dismiss" : null;
	return kind === "none" ? "reopen" : null;
}

const latest = (where = "") => `(SELECT max(id) FROM ai_drafts WHERE ticket_id = ? ${where})`;

// Call in the transaction that applies the event. `before` is the ticket as it was until then.
export function logDraftEvent(db: Db, before: Ticket, event: TicketEvent, now: number, source: DraftSource | null): void {
	switch (event.type) {
		case "drafted":
		case "redrafted": {
			const shown = event.type === "drafted" || !event.keepDraft;
			db.prepare(
				`INSERT INTO ai_drafts (ticket_id, kind, draft, shown, created_at, input_json, model, prompt_hash)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				before.id,
				event.kind,
				event.draft,
				Number(shown),
				now,
				source && JSON.stringify(source.input),
				source && source.model,
				source && source.promptHash,
			);
			return;
		}
		case "replied_in_slack":
			db.prepare(`UPDATE ai_drafts SET reply_texts_json = ?, replied_at = ? WHERE id = ${latest("AND shown = 1")}`).run(
				JSON.stringify(event.texts),
				now,
				before.id,
			);
			return;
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
			source:
				r.input_json === null
					? null
					: { input: JSON.parse(str(r.input_json!)) as DraftStepInput, model: str(r.model!), promptHash: str(r.prompt_hash!) },
			replyTexts: r.reply_texts_json === null ? null : (JSON.parse(str(r.reply_texts_json!)) as string[]),
			repliedAt: numOrNull(r.replied_at!),
		}));
}

// How the draft step did, judged by what I did with its answers. Counts only, never message text.
export function draftReport(db: Db): string {
	const drafts = listAiDrafts(db);
	const count = (is: (d: AiDraft) => boolean) => drafts.filter(is).length;
	const sent = drafts.filter((d) => d.submittedText !== null);
	const fromDraft = sent.filter((d) => d.draft);
	const untouched = fromDraft.filter((d) => d.draft!.trim() === d.submittedText!.trim()).length;
	const rate = fromDraft.length === 0 ? "-" : `${Math.round((untouched / fromDraft.length) * 100)}% (${untouched}/${fromDraft.length})`;
	const prompts = new Set(drafts.flatMap((d) => d.source?.promptHash ?? [])).size;
	const rows: [string, number][] = [
		["返信案のまま送信", untouched],
		["返信案を直して送信", fromDraft.length - untouched],
		["返信案なしで書いて送信", sent.filter((d) => d.draft === "").length],
		["送信したが、元の返信案が残っていない", sent.filter((d) => d.draft === null).length],
		["返信案を使わず、Slackで直接返信", count((d) => d.replyTexts !== null && d.kind !== "none")],
		["不要に分類したが、Slackで返信", count((d) => d.replyTexts !== null && d.kind === "none")],
		["不要に分類したが、未対応に戻した", count((d) => d.kindOverride === "reopen")],
		["返信に分類したが、対応不要にした", count((d) => d.kindOverride === "dismiss")],
	];
	return [
		`チケット ${new Set(drafts.map((d) => d.ticketId)).size} 件、AIの判断 ${drafts.length} 回、プロンプト ${prompts} 種類`,
		`返信案を直さずに送れた割合: ${rate}`,
		"",
		...rows.map(([label, n]) => `${String(n).padStart(5)}  ${label}`),
	].join("\n");
}
