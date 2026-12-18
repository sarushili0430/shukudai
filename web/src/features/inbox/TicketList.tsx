import type { RefObject } from "react";
import type { TicketId } from "../../../../server/features/tickets/ticket.ts";
import type { Ticket } from "../../api.ts";
import { IconClock } from "../../ui/icons.tsx";
import { slackText } from "../../ui/slackText.ts";
import { clock } from "../../ui/time.ts";
import { Age } from "./Age.tsx";
import { placeName, triggerText, type Group, type Tab } from "./inbox.ts";

function doneLabel(t: Ticket): string {
	if (t.status === "dismissed") return t.kind === "action" ? "完了にした" : "対応不要にした";
	return t.status === "sent" ? "送信済み" : "Slackで返信済み";
}

export function TicketList(props: {
	listRef: RefObject<HTMLElement | null>;
	groups: Group[];
	placeholder: string | null;
	failed: boolean;
	selectedId: TicketId | null;
	now: number;
	tab: Tab;
	me: string | null;
	onSelect: (t: Ticket) => void;
}) {
	return (
		<section className="list" aria-label="チケット一覧" ref={props.listRef} tabIndex={-1}>
			{props.placeholder !== null && <p className={props.failed ? "error" : "loading"}>{props.placeholder}</p>}
			{props.placeholder === null && props.groups.every((g) => g.tickets.length === 0) && (
				<p className="list-empty">{EMPTY_LIST[props.tab]}</p>
			)}
			{props.groups
				.filter((g) => g.tickets.length > 0)
				.map((g) => (
					<div key={g.label || "all"} className="group">
						{g.label && (
							<h2 className="group-label">
								{g.label}
								<span className="count">{g.tickets.length}</span>
							</h2>
						)}
						<ul>
							{g.tickets.map((t) => (
								<li key={t.id}>
									<button
										className="row"
										aria-current={props.selectedId === t.id ? "true" : undefined}
										onClick={() => props.onSelect(t)}
									>
										<span className="row-head">
											<span className="author">{t.authorName}</span>
											<span className="place">{placeName(t)}</span>
											{props.tab === "done" ? (
												<span className="done-label">{doneLabel(t)}</span>
											) : (
												<Age ticket={t} now={props.now} />
											)}
										</span>
										<span className="row-summary">{t.summary ?? slackText(triggerText(t), props.me)}</span>
										{t.status === "sending" && <span className="row-note">送信中…</span>}
										{t.status === "open" && t.lastError && <span className="row-note failed">送信できませんでした</span>}
										{t.status === "snoozed" && t.snoozeUntil && (
											<span className="row-note">
												<IconClock />
												{clock(t.snoozeUntil, props.now)}に戻ります
											</span>
										)}
									</button>
								</li>
							))}
						</ul>
					</div>
				))}
		</section>
	);
}

// The list says the tab is empty. The reading column says what the tab is for.
const EMPTY_LIST: Record<Tab, string> = {
	todo: "未対応の宿題はありません",
	snoozed: "スヌーズ中の宿題はありません",
	not_needed: "不要に分類された宿題はありません",
	done: "完了した宿題はまだありません",
};
