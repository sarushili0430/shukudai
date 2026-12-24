import type { RefObject } from "react";
import { LISTED_DAYS } from "../../../../server/retention.ts";
import { IconCheck, IconClock } from "../../ui/icons.tsx";
import { ServiceMark } from "../../ui/ServiceMark.tsx";
import { linkedServices, todoService } from "../../ui/services.ts";
import { plainText } from "../../ui/richText.ts";
import { clock } from "../../ui/time.ts";
import { Age } from "./Age.tsx";
import { canAct, placeName, tabOf, triggerText, type Group, type Item, type ItemId, type ManualItem, type Tab } from "./inbox.ts";
import { SourceMark } from "./SourceMark.tsx";
import type { Point } from "./TodoMenu.tsx";

function doneLabel(i: Item): string {
	if (i.source === "manual") return "完了にした";
	if (i.status === "dismissed") return i.kind === "action" ? "完了にした" : "対応不要にした";
	return i.status === "sent" ? "送信済み" : "Slackで返信済み";
}

export type RowActions = {
	pending: ReadonlyMap<ItemId, string>;
	onSelect: (i: Item) => void;
	onSnooze: (i: Item) => void;
	onComplete: (i: ManualItem) => void;
	onMenu: (i: ManualItem, at: Point) => void;
};

// Only move focus if it is still on the disappearing control. The selection in the reader is independent.
export function nextRowControl(id: ItemId): HTMLElement | "selection" | undefined {
	const control = document.activeElement;
	const row = control?.closest<HTMLElement>(".item-row");
	if (!control || row?.dataset.id !== id || !control.matches(".tick, .row-clock")) return;
	const adjacent = row.nextElementSibling ?? row.previousElementSibling;
	const selector = control.matches(".tick") ? ".tick" : ".row-clock";
	return adjacent?.querySelector<HTMLElement>(selector) ?? adjacent?.querySelector<HTMLElement>(".row") ?? "selection";
}

// Completion and snooze are separate controls so they never navigate to the row.
function ItemRow(props: { item: Item; current: boolean; now: number; me: string | null; actions: RowActions }) {
	const { item: i, current, now, me, actions } = props;
	const done = tabOf(i) === "done";
	const quick = i.source === "manual" && i.status === "open";
	const snooze = canAct(i, "snooze");
	const pending = actions.pending.get(i.id);
	const text = i.source === "slack" ? triggerText(i) : "";
	const title = i.source === "slack" ? (i.summary ?? plainText(text, me)) : i.title;
	const service = i.source === "manual" ? todoService(i.title) : undefined;
	const linked = linkedServices(text).filter((s) => s !== "slack");
	return (
		<li
			data-id={i.id}
			className={`item-row${quick ? " quick" : ""}${current ? " selected" : ""}`}
			onContextMenu={(e) => {
				if (i.source !== "manual") return;
				e.preventDefault();
				actions.onMenu(i, { x: e.clientX, y: e.clientY });
			}}
		>
			{quick && (
				<button
					className="tick"
					aria-label={`「${title}」を完了にする`}
					title="完了にする"
					aria-busy={pending === "dismiss" || undefined}
					aria-disabled={!!pending || undefined}
					onClick={() => !pending && actions.onComplete(i)}
				>
					<IconCheck />
				</button>
			)}
			<button className="row" aria-current={current || undefined} onClick={() => actions.onSelect(i)}>
				{!quick && <SourceMark source={i.source} />}
				{service && <ServiceMark service={service} />}
				<span className="row-body">
					<span className="row-summary" title={title}>{title}</span>
					{i.source === "slack" && (
						<span className="row-meta">
							<span className="author">{i.authorName}</span>
							<span className="place" title={placeName(i)}>
								{i.channelKind === "group_dm" ? "グループDM" : placeName(i)}
							</span>
							{linked.slice(0, 2).map((s) => <ServiceMark key={s} service={s} />)}
						</span>
					)}
					{done && <span className="row-note">{doneLabel(i)}</span>}
					{i.status === "sending" && <span className="row-note">送信中…</span>}
					{i.source === "slack" && i.status === "open" && i.lastError && (
						<span className="row-note failed">送信できませんでした</span>
					)}
					{i.status === "snoozed" && i.snoozeUntil && (
						<span className="row-note"><IconClock />{clock(i.snoozeUntil, now)}に戻ります</span>
					)}
				</span>
				{!done && !snooze && <Age item={i} now={now} />}
			</button>
			{snooze && (
				<button
					className="row-clock"
					aria-label={`「${title}」をスヌーズ`}
					title="スヌーズ"
					aria-busy={pending === "snooze" || undefined}
					aria-disabled={!!pending || undefined}
					onClick={() => !pending && actions.onSnooze(i)}
				>
					<Age item={i} now={now} />
					<IconClock />
				</button>
			)}
		</li>
	);
}

function ItemGroup(props: {
	group: Group;
	selectedId: ItemId | null;
	now: number;
	me: string | null;
	actions: RowActions;
}) {
	const { group, selectedId, now, me, actions } = props;
	return (
		<div className="group">
			{group.label && (
				<h2 className="group-label">
					{group.label}
					<span className="count">{group.items.length}</span>
				</h2>
			)}
			<ul>
				{group.items.map((item) => (
					<ItemRow key={item.id} item={item} current={selectedId === item.id} now={now} me={me} actions={actions} />
				))}
			</ul>
		</div>
	);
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
	actions: RowActions;
}) {
	return (
		<section className="list" aria-label="宿題の一覧" ref={props.listRef} tabIndex={-1}>
			{props.placeholder !== null && <p className={props.failed ? "error" : "loading"}>{props.placeholder}</p>}
			{props.placeholder === null && props.groups.length === 0 && (
				<p className="list-empty">{EMPTY_LIST[props.tab]}</p>
			)}
			{props.groups.map((group) => <ItemGroup key={group.label} group={group} {...props} />)}
			{(props.tab === "not_needed" || props.tab === "done") && props.groups.length > 0 && (
				<p className="list-empty">{LISTED_DAYS}日たつと一覧から消えます</p>
			)}
		</section>
	);
}

const EMPTY_LIST: Record<Tab, string> = {
	todo: "未対応の宿題はありません",
	snoozed: "スヌーズ中の宿題はありません",
	not_needed: `この${LISTED_DAYS}日間に不要に分類された宿題はありません`,
	done: `この${LISTED_DAYS}日間に完了した宿題はありません`,
};
