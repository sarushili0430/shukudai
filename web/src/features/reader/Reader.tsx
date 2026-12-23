import { useLayoutEffect, type ReactNode, type RefObject } from "react";
import { MAX_TEXT_LENGTH, canApply } from "../../../../server/features/tickets/ticket.ts";
import type { Ticket } from "../../api.ts";
import {
	IconArrow, IconBack, IconCheck, IconCheckbox, IconClock, IconDown, IconOut, IconPencil,
	IconReply, IconReturn, IconSend, IconSpark, IconTrash, IconUp,
} from "../../ui/icons.tsx";
import { Kbd } from "../../ui/Kbd.tsx";
import { clock } from "../../ui/time.ts";
import { Age } from "../inbox/Age.tsx";
import { isTrigger, kindLabel, placeName, sendable, tabOf, type Edit, type SaveState, type SlackItem } from "../inbox/inbox.ts";
import { SourceMark } from "../inbox/SourceMark.tsx";
import { capFor } from "../shortcuts/keys.ts";
import { Research } from "./Research.tsx";
import { Thread } from "./Thread.tsx";

export type ReaderCommand = "send" | "snooze" | "dismiss" | "reopen" | "delete";

const SAVE_LABEL: Record<SaveState, string> = {
	dirty: "編集中",
	saving: "保存中…",
	error: "保存できませんでした。接続が戻ったら保存します",
};

// Where a sent reply lands, in the words of the person sending it.
const replyPlace = (t: Ticket) =>
	t.channelKind === "channel"
		? `#${t.channelName} のスレッドへ`
		: t.channelKind === "dm"
			? `${t.channelName} さんとのDMへ`
			: `グループDM（${t.channelName}）へ`;

const dismissLabel = (t: Ticket) => (t.kind === "action" ? "完了にする" : "対応不要");

type Position = { index: number; total: number };

type Props = {
	ticket: SlackItem;
	text: string;
	edit: Edit | undefined;
	me: string | null;
	now: number;
	syncRunning: boolean;
	pending: string | null;
	error: string | null;
	position: Position;
	draftRef: RefObject<HTMLTextAreaElement | null>;
	onEdit: (text: string) => void;
	onSave: () => void;
	onMove: (step: 1 | -1) => void;
	onBack: () => void;
	onCommand: (type: ReaderCommand) => void;
};

export function Reader(props: Props) {
	const { ticket: t, now, position } = props;
	const finished = tabOf(t) === "done";
	const waitingForDraft = t.status === "drafting" && !props.syncRunning;
	return (
		<section className="reader" aria-label="チケットの詳細">
			<ReaderBar position={position} onMove={props.onMove} onBack={props.onBack}>
				<a className="ghost open-slack" href={t.permalink} target="_blank" rel="noreferrer">
					Slackで開く
					<IconOut />
					<Kbd cap={capFor("slack")} />
				</a>
			</ReaderBar>
			<div className="column">
				<header className="lede">
					<p className="where">
						{t.kind !== null && t.kind !== "none" && (
							<span className="kind">
								{t.kind === "reply" ? <IconReply /> : <IconCheckbox />}
								{kindLabel(t.kind)}
							</span>
						)}
						<SourceMark source={t.source} labelled />
						<span className="location">{placeName(t)}</span>
						{!finished && <Age item={t} now={now} suffix="経過" />}
					</p>
					<h2 className={t.summary === null ? "title waiting" : "title"}>
						{t.summary ?? (waitingForDraft ? "要約はまだありません" : "要約を作成しています…")}
					</h2>
					{!t.context.some((m) => isTrigger(t, m)) && (
						<p className="from">{t.authorName} さんから {clock(t.receivedAt, now)} に受信</p>
					)}
				</header>
				<Thread ticket={t} me={props.me} now={now} />
				<Research ticket={t} />
				{finished ? <Outcome {...props} /> : t.status === "not_needed" ? <Verdict {...props} /> : <Draft {...props} />}
			</div>
		</section>
	);
}

// Where the item sits in the list, and the way to its neighbours. children go at the far end.
export function ReaderBar(props: { position: Position; onMove: (step: 1 | -1) => void; onBack: () => void; children?: ReactNode }) {
	const { position } = props;
	return (
		<div className="reader-bar">
			<button className="ghost back" onClick={props.onBack}>
				<IconBack />一覧
			</button>
			<span className="position">
				{position.index + 1} / {position.total}
			</span>
			<button
				className="icon-button"
				aria-label="前の宿題"
				title="前の宿題（K）"
				disabled={position.index === 0}
				onClick={() => props.onMove(-1)}
			>
				<IconUp />
			</button>
			<button
				className="icon-button"
				aria-label="次の宿題"
				title="次の宿題（J）"
				disabled={position.index >= position.total - 1}
				onClick={() => props.onMove(1)}
			>
				<IconDown />
			</button>
			{props.children}
		</div>
	);
}

type ActionProps = {
	type: ReaderCommand;
	label: string;
	pending: string | null;
	onCommand: (type: ReaderCommand) => void;
	disabled?: boolean;
	className?: string;
};

const ACTION_ICONS = { send: IconSend, snooze: IconClock, dismiss: IconCheck, reopen: IconReturn, delete: IconTrash };

// One request at a time. Buttons stay enabled (aria-disabled) so the focus never falls off a clicked one.
export function ActionButton(props: ActionProps) {
	const Icon = ACTION_ICONS[props.type];
	return (
		<button
			className={props.className ?? "ghost"}
			disabled={props.disabled}
			aria-busy={props.pending === props.type || undefined}
			aria-disabled={props.pending !== null || undefined}
			onClick={() => props.pending === null && props.onCommand(props.type)}
		>
			<Icon />
			{props.label}
			<Kbd cap={capFor(props.type)} />
		</button>
	);
}

function Draft(props: Props) {
	const { ticket: t, text, edit, draftRef } = props;
	const drafting = t.status === "drafting";
	const sending = t.status === "sending";
	const waitingForDraft = drafting && !props.syncRunning;
	const tooLong = text.length > MAX_TEXT_LENGTH;
	const byAI = !edit && !sending && t.draftAuthor === "ai" && Boolean(t.draft);

	// The field is as tall as its text, so the whole reply reads without a scrollbar inside the card.
	useLayoutEffect(() => {
		const el = draftRef.current;
		if (!el) return;
		const resize = () => {
			el.style.height = "auto";
			el.style.height = `${el.scrollHeight}px`;
		};
		resize();
		// Reflow when the single-pane reader appears or changes width. Write the new height
		// outside the observer callback so it cannot trigger a second resize in the same frame.
		let width = el.clientWidth;
		let frame = 0;
		const observer = new ResizeObserver(() => {
			if (width === el.clientWidth) return;
			width = el.clientWidth;
			cancelAnimationFrame(frame);
			if (width > 0) frame = requestAnimationFrame(resize);
		});
		observer.observe(el);
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
		};
	}, [draftRef, text, drafting]);

	return (
		<div className="draft">
			<div className="draft-head">
				<label htmlFor="draft">
					{byAI ? <IconSpark /> : <IconPencil />}
					{byAI ? "AIの返信案" : "返信案"}
				</label>
				<span className="draft-to"><IconArrow />{replyPlace(t)}</span>
				{edit && <span className={`save-state ${edit.state}`}>{SAVE_LABEL[edit.state]}</span>}
				{!edit && !sending && !drafting && (
					<span className="draft-tip"><Kbd cap={capFor("edit")} />で編集</span>
				)}
			</div>
			{t.status === "snoozed" && t.snoozeUntil !== null && (
				<p className="draft-note">
					<IconClock />
					{clock(t.snoozeUntil, props.now)}に戻ります
				</p>
			)}
			{drafting ? (
				<p className={waitingForDraft ? "draft-wait" : "draft-wait working"}>
					{waitingForDraft ? "返信案を作成できませんでした。次の同期で再試行します。" : "返信案を作成しています…"}
				</p>
			) : (
				<textarea
					id="draft"
					ref={draftRef}
					value={text}
					onChange={(e) => props.onEdit(e.target.value)}
					onBlur={() => edit && props.onSave()}
					disabled={sending}
					readOnly={props.pending !== null}
					rows={2}
					placeholder="返信を書く"
				/>
			)}
			{tooLong && (
				<p className="error">
					返信案が長すぎます（{text.length.toLocaleString()} / {MAX_TEXT_LENGTH.toLocaleString()}字）。
				</p>
			)}
			{t.lastError && <p className="error">送信できませんでした: {t.lastError}</p>}
			{props.error && <p className="error">{props.error}</p>}
			{!drafting && (
				<div className="draft-actions">
					{sending ? (
						<button className="primary" disabled aria-busy="true">
							送信中…
						</button>
					) : (
						<ActionButton
							{...props}
							type="send"
							label="送信"
							className="primary"
							disabled={!sendable(t, props.text)}
						/>
					)}
					{canApply(t.status, "snooze") && <ActionButton {...props} type="snooze" label="スヌーズ" />}
					{canApply(t.status, "reopen") && <ActionButton {...props} type="reopen" label="スヌーズを解除" />}
					{canApply(t.status, "dismiss") && <ActionButton {...props} type="dismiss" label={dismissLabel(t)} />}
				</div>
			)}
		</div>
	);
}

// A ticket the draft step classed as needing no reply. It has no draft until it is reopened.
function Verdict(props: Props) {
	return (
		<div className="verdict">
			<p>
				<strong>不要に分類しました。</strong>
				AIが返信は要らないと判断しました。返信するときは未対応に戻すと、ここで書けます。
			</p>
			{props.error && <p className="error">{props.error}</p>}
			<div className="draft-actions">
				<ActionButton {...props} type="reopen" label="未対応に戻す" />
				<ActionButton {...props} type="dismiss" label={dismissLabel(props.ticket)} />
			</div>
		</div>
	);
}

function Outcome(props: Props) {
	const { ticket: t } = props;
	if (t.status === "sent") {
		return (
			<div className="sent">
				<p className="sent-head">
					<IconCheck />
					送信しました
				</p>
				<p className="sent-text">{t.sentText}</p>
				{t.sendMismatch && (
					<p className="error">Slackに残った投稿の文面か投稿先が、送信した返信案と違います。Slackで確認してください。</p>
				)}
			</div>
		);
	}
	return (
		<div className="verdict">
			<p>
				<IconCheck />
				{t.status === "auto_done"
					? "Slackで返信済みのため完了にしました。"
					: t.kind === "action"
						? "完了にしました。"
						: "対応不要にしました。"}
			</p>
			{props.error && <p className="error">{props.error}</p>}
			{canApply(t.status, "reopen") && (
				<div className="draft-actions">
					<ActionButton {...props} type="reopen" label="未対応に戻す" />
				</div>
			)}
		</div>
	);
}
