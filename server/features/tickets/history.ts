// What the draft step said and what I did with it, kept apart from the ticket for evaluating the draft step later.
// Rows are only ever added. Whether a judgement was right is worked out from them here, never stored.
import { str, strOrNull, type Db } from "../../db.ts";
import type { ChannelKind, SlackMessage, SlackTs, UserId } from "../../slack.ts";
import type { TicketEvent, TicketId, TicketKind, TicketStatus } from "./ticket.ts";

// Everything the draft step was given for one ticket, so that the same question can be asked again with another prompt.
export type JudgementSource = {
	input: {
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
	model: string;
	promptHash: string;
};

type NewEvent = {
	ticketId: TicketId;
	event: TicketEvent;
	from: TicketStatus;
	to: TicketStatus;
	at: number;
	source: JudgementSource | null;
};

function recordJudgement(db: Db, { ticketId, event, at, source }: NewEvent): number | null {
	if (source === null || (event.type !== "drafted" && event.type !== "redrafted")) return null;
	const used = event.type === "drafted" || !event.keepDraft;
	const res = db
		.prepare(
			`INSERT INTO judgements (ticket_id, at, input_json, kind, summary, draft, research, draft_used, model, prompt_hash)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			ticketId,
			at,
			JSON.stringify(source.input),
			event.kind,
			event.summary,
			event.draft,
			event.research,
			Number(used),
			source.model,
			source.promptHash,
		);
	return Number(res.lastInsertRowid);
}

function textsOf(event: TicketEvent): string[] | null {
	if (event.type === "send_started") return [event.text];
	return event.type === "replied_in_slack" ? event.texts : null;
}

// Call inside the transaction that changes the ticket.
export function recordEvent(db: Db, e: NewEvent): void {
	const texts = textsOf(e.event);
	db.prepare(
		`INSERT INTO ticket_events (ticket_id, at, type, from_status, to_status, judgement_id, texts_json) VALUES (?, ?, ?, ?, ?, ?, ?)`,
	).run(e.ticketId, e.at, e.event.type, e.from, e.to, recordJudgement(db, e), texts && JSON.stringify(texts));
}

type Judgement = { kind: TicketKind; draft: string; draftUsed: boolean };
export type HistoryEvent = {
	type: TicketEvent["type"];
	from: TicketStatus;
	to: TicketStatus;
	judgement: Judgement | null;
	texts: string[] | null;
};

// Where a ticket ended up, as evidence about the draft step.
const OUTCOMES = [
	"sent_as_drafted",
	"sent_edited",
	// There was no draft to start from.
	"sent_own_text",
	"replied_in_slack",
	// Classed as needing nothing, yet I replied. In a DM that may have been about something else.
	"replied_though_none",
	// Asked for a reply, and I said none was needed. It may also have been settled some other way.
	"reply_dismissed",
	"action_finished",
	// Classed as needing nothing, and nothing happened. I may never have looked, so it proves nothing.
	"left_as_none",
	"none_dismissed",
	"unfinished",
] as const;
type Outcome = (typeof OUTCOMES)[number];

// What one ticket's events say, oldest first. reopenedNone: I took it back out of the ones classed as needing nothing.
// null for a ticket the draft step never judged, such as one from before this was recorded.
export function readHistory(events: readonly HistoryEvent[]): { outcome: Outcome; reopenedNone: boolean } | null {
	let judged: Judgement | null = null;
	let draft = "";
	let sending = "";
	let reopenedNone = false;
	let status: TicketStatus = "drafting";
	let repliedFrom: TicketStatus | null = null;
	for (const e of events) {
		status = e.to;
		if (e.judgement) {
			judged = e.judgement;
			if (e.judgement.draftUsed) draft = e.judgement.draft;
		}
		if (e.type === "reopen" && e.from === "not_needed") reopenedNone = true;
		if (e.type === "send_started") sending = e.texts?.[0] ?? "";
		if (e.type === "replied_in_slack") repliedFrom = e.from;
	}
	if (!judged) return null;
	return { outcome: outcomeOf(judged.kind, status, draft.trim(), sending.trim(), repliedFrom), reopenedNone };
}

function outcomeOf(kind: TicketKind, status: TicketStatus, draft: string, sent: string, repliedFrom: TicketStatus | null): Outcome {
	switch (status) {
		case "sent":
			if (draft === "") return "sent_own_text";
			return draft === sent ? "sent_as_drafted" : "sent_edited";
		case "auto_done":
			return repliedFrom === "not_needed" ? "replied_though_none" : "replied_in_slack";
		case "dismissed":
			return kind === "none" ? "none_dismissed" : kind === "action" ? "action_finished" : "reply_dismissed";
		case "not_needed":
			return "left_as_none";
		default:
			return "unfinished";
	}
}

function ticketHistories(db: Db): Map<string, HistoryEvent[]> {
	const rows = db
		.prepare(
			`SELECT e.ticket_id, e.type, e.from_status, e.to_status, e.texts_json, j.kind, j.draft, j.draft_used
			FROM ticket_events e LEFT JOIN judgements j ON j.id = e.judgement_id ORDER BY e.id`,
		)
		.all();
	const out = new Map<string, HistoryEvent[]>();
	for (const r of rows) {
		const id = str(r.ticket_id!);
		const texts = strOrNull(r.texts_json!);
		const event: HistoryEvent = {
			type: str(r.type!) as HistoryEvent["type"],
			from: str(r.from_status!) as TicketStatus,
			to: str(r.to_status!) as TicketStatus,
			judgement:
				r.kind === null ? null : { kind: str(r.kind!) as TicketKind, draft: str(r.draft!), draftUsed: Number(r.draft_used) === 1 },
			texts: texts === null ? null : (JSON.parse(texts) as string[]),
		};
		out.set(id, [...(out.get(id) ?? []), event]);
	}
	return out;
}

const OUTCOME_LABEL: Record<Outcome, string> = {
	sent_as_drafted: "返信案のまま送信",
	sent_edited: "返信案を直して送信",
	sent_own_text: "返信案なしで書いて送信",
	replied_in_slack: "Slackで直接返信",
	replied_though_none: "不要に分類したが、Slackで返信",
	reply_dismissed: "返信に分類したが、対応不要にした",
	action_finished: "確認・作業を完了",
	left_as_none: "不要に分類のまま（正しかったかは不明）",
	none_dismissed: "不要に分類したものを、戻してから片付けた",
	unfinished: "まだ終わっていない",
};

// Counts only, never message text.
export function historyReport(db: Db): string {
	const read = [...ticketHistories(db).values()].map(readHistory).filter((h) => h !== null);
	const count = (outcome: Outcome) => read.filter((h) => h.outcome === outcome).length;
	const asDrafted = count("sent_as_drafted");
	const withDraft = asDrafted + count("sent_edited");
	const rate = withDraft === 0 ? "-" : `${Math.round((asDrafted / withDraft) * 100)}% (${asDrafted}/${withDraft})`;
	const { n: judgements, prompts } = db.prepare("SELECT count(*) AS n, count(DISTINCT prompt_hash) AS prompts FROM judgements").get()!;
	return [
		`チケット ${read.length} 件、AIの判断 ${judgements} 回、プロンプト ${prompts} 種類`,
		`返信案を直さずに送れた割合: ${rate}`,
		`不要に分類されたものを未対応に戻した: ${read.filter((h) => h.reopenedNone).length} 件`,
		"",
		...OUTCOMES.map((o) => `${String(count(o)).padStart(5)}  ${OUTCOME_LABEL[o]}`),
	].join("\n");
}
