import type { RefObject } from "react";
import { IconClock } from "../../ui/icons.tsx";
import { ServiceMark } from "../../ui/ServiceMark.tsx";
import { linkedServices, todoService } from "../../ui/services.ts";
import { slackText } from "../../ui/slackText.ts";
import { clock } from "../../ui/time.ts";
import { Age } from "./Age.tsx";
import { placeName, triggerText, type Group, type Item, type ItemId, type Tab } from "./inbox.ts";
import { SourceMark } from "./SourceMark.tsx";

function doneLabel(i: Item): string {
	if (i.source === "manual") return "完了にした";
	if (i.status === "dismissed") return i.kind === "action" ? "完了にした" : "対応不要にした";
	return i.status === "sent" ? "送信済み" : "Slackで返信済み";
}

function RelatedServices({ item }: { item: Item }) {
	if (item.source === "manual") {
		const service = todoService(item.title);
		return service && <ServiceMark service={service} />;
	}
	return linkedServices(triggerText(item)).filter((s) => s !== "slack").slice(0, 2).map((s) => <ServiceMark key={s} service={s} />);
}

export function ItemList(props: {
	listRef: RefObject<HTMLElement | null>;
	groups: Group[];
	placeholder: string | null;
	failed: boolean;
	selectedId: ItemId | null;
	now: number;
	tab: Tab;
	me: string | null;
	onSelect: (i: Item) => void;
}) {
	return (
		<section className="list" aria-label="宿題の一覧" ref={props.listRef} tabIndex={-1}>
			{props.placeholder !== null && <p className={props.failed ? "error" : "loading"}>{props.placeholder}</p>}
			{props.placeholder === null && props.groups.every((g) => g.items.length === 0) && (
				<p className="list-empty">{EMPTY_LIST[props.tab]}</p>
			)}
			{props.groups
				.filter((g) => g.items.length > 0)
				.map((g) => (
					<div key={g.label || "all"} className="group">
						{g.label && (
							<h2 className="group-label">
								{g.label}
								<span className="count">{g.items.length}</span>
							</h2>
						)}
						<ul>
							{g.items.map((i) => (
								<li key={i.id}>
									<button
										className="row"
										aria-current={props.selectedId === i.id ? "true" : undefined}
										onClick={() => props.onSelect(i)}
									>
										<span className="row-head">
											<SourceMark source={i.source} />
											<RelatedServices item={i} />
											{i.source === "slack" ? (
												<>
													<span className="author">{i.authorName}</span>
													<span className="place">{placeName(i)}</span>
												</>
											) : (
												<span className="author">自分のToDo</span>
											)}
											{props.tab === "done" ? (
												<span className="done-label">{doneLabel(i)}</span>
											) : (
												<Age item={i} now={props.now} />
											)}
										</span>
										<span className="row-summary">
											{i.source === "slack" ? (i.summary ?? slackText(triggerText(i), props.me)) : i.title}
										</span>
										{i.status === "sending" && <span className="row-note">送信中…</span>}
										{i.source === "slack" && i.status === "open" && i.lastError && (
											<span className="row-note failed">送信できませんでした</span>
										)}
										{i.status === "snoozed" && i.snoozeUntil && (
											<span className="row-note">
												<IconClock />
												{clock(i.snoozeUntil, props.now)}に戻ります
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
