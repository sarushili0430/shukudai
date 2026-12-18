import { useLayoutEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import { MAX_TEXT_LENGTH, canApply } from "../../server/features/tickets/ticket.ts";
import { tsToMs, type SlackMessage } from "../../server/slack.ts";
import type { Ticket } from "./api.ts";
import { foldThread, isTrigger, kindLabel, sendable, tabOf, type Edit, type SaveState } from "./inbox.ts";
import { capFor } from "./keys.ts";
import { IconCheck, IconClock, IconDown, IconFold, IconOut, IconPencil, IconUp } from "./ui/icons.tsx";
import { Kbd } from "./ui/Kbd.tsx";
import { slackText } from "./ui/slackText.ts";
import { ageTone, clock, elapsed } from "./ui/time.ts";

export type TicketCommand = "send" | "snooze" | "dismiss" | "reopen";

const SAVE_LABEL: Record<SaveState, string> = {
	dirty: "編集中",
	saving: "保存中…",
	error: "保存できませんでした。接続が戻ったら保存します",
};

export const placeName = (t: Ticket) =>
	t.channelKind === "channel" ? `#${t.channelName}` : t.channelKind === "dm" ? "DM" : `グループDM（${t.channelName}）`;

// Where a sent reply lands, in the words of the person sending it.
const replyPlace = (t: Ticket) =>
	t.channelKind === "channel"
		? `#${t.channelName} のスレッドへ`
		: t.channelKind === "dm"
			? `${t.channelName} さんとのDMへ`
			: "グループDMへ";

export const dismissLabel = (t: Ticket) => (t.kind === "action" ? "完了にする" : "対応不要");

// How long the ticket has waited. The pill warms while a reply is owed, so one classed as needing none stays grey.
export function Age({ ticket: t, now, suffix = "" }: { ticket: Ticket; now: number; suffix?: string }) {
	const tone = t.status === "not_needed" ? "fresh" : ageTone(t.receivedAt, now);
	return (
		<span className={`age ${tone}`} title={`${clock(t.receivedAt, now)}に受信`}>
			{elapsed(t.receivedAt, now)}
			{suffix}
		</span>
	);
}

type Props = {
	ticket: Ticket;
	text: string;
	edit: Edit | undefined;
	me: string | null;
	now: number;
	syncRunning: boolean;
	pending: string | null;
	error: string | null;
	position: { index: number; total: number };
	draftRef: RefObject<HTMLTextAreaElement | null>;
	onEdit: (text: string) => void;
	onSave: () => void;
	onMove: (step: 1 | -1) => void;
	onCommand: (type: TicketCommand) => void;
};

export function Reader(props: Props) {
	const { ticket: t, now, position } = props;
	const finished = tabOf(t.status) === "done";
	const waitingForDraft = t.status === "drafting" && !props.syncRunning;
	return (
		<section className="reader" aria-label="チケットの詳細">
			<div className="reader-bar">
				<span className="position">
					{position.index + 1} / {position.total}
				</span>
				<button
					className="icon-button"
					aria-label="前の宿題"
					title="前の宿題（K）"
					aria-disabled={position.index === 0 || undefined}
					onClick={() => props.onMove(-1)}
				>
					<IconUp />
				</button>
				<button
					className="icon-button"
					aria-label="次の宿題"
					title="次の宿題（J）"
					aria-disabled={position.index >= position.total - 1 || undefined}
					onClick={() => props.onMove(1)}
				>
					<IconDown />
				</button>
				<a className="ghost open-slack" href={t.permalink} target="_blank" rel="noreferrer">
					Slackで開く
					<IconOut />
					<Kbd cap={capFor("slack")} />
				</a>
			</div>
			<div className="column">
				<header className="lede">
					<p className="where">
						<span>{placeName(t)}</span>
						{t.kind !== null && t.kind !== "none" && <span className="kind">{kindLabel(t.kind)}</span>}
					</p>
					<h2 className={t.summary === null ? "title waiting" : "title"}>
						{t.summary ?? (waitingForDraft ? "要約はまだありません" : "要約を作成しています…")}
					</h2>
					<p className="from">
						<span>
							{t.authorName} さんから {clock(t.receivedAt, now)} に受信
						</span>
						{!finished && <Age ticket={t} now={now} suffix="経過" />}
					</p>
				</header>
				<Thread ticket={t} me={props.me} now={now} />
				{finished ? <Outcome {...props} /> : t.status === "not_needed" ? <Verdict {...props} /> : <Draft {...props} />}
			</div>
		</section>
	);
}

function Thread({ ticket: t, me, now }: { ticket: Ticket; me: string | null; now: number }) {
	const thread = useMemo(() => foldThread(t), [t]);
	const [showEarlier, setShowEarlier] = useState(false);
	const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
	const toggle = (ts: string) =>
		setUnfolded((old) => {
			const next = new Set(old);
			if (!next.delete(ts)) next.add(ts);
			return next;
		});
	const before = showEarlier ? [...thread.earlier, ...thread.recent] : thread.recent;
	const name = (m: SlackMessage) => (m.userId === me ? "自分" : m.userName || m.userId);
	const message = (m: SlackMessage, foldable: boolean) => {
		const trigger = isTrigger(t, m);
		const head = (
			<>
				<span className="msg-author">{name(m)}</span>
				<time>{clock(tsToMs(m.ts), now)}</time>
				{trigger && t.kind !== "none" && <span className="msg-tag">{t.kind === "action" ? "依頼" : "返信先"}</span>}
			</>
		);
		return (
			<li key={m.ts} className={`msg${trigger ? " trigger" : ""}${m.userId === me ? " mine" : ""}`}>
				<span className="avatar" aria-hidden="true">
					{[...name(m)][0]}
				</span>
				{foldable ? (
					<button className="msg-head" aria-expanded="true" onClick={() => toggle(m.ts)}>
						{head}
					</button>
				) : (
					<p className="msg-head">{head}</p>
				)}
				<p className="msg-text">{withMentions(slackText(m.text, me))}</p>
			</li>
		);
	};
	return (
		<ol className="thread" aria-label="スレッド">
			{!showEarlier && thread.earlier.length > 0 && (
				<li>
					<button className="earlier" onClick={() => setShowEarlier(true)}>
						<IconFold />
						以前のメッセージ {thread.earlier.length}件
					</button>
				</li>
			)}
			{before.map((m) =>
				unfolded.has(m.ts) ? (
					message(m, true)
				) : (
					<li key={m.ts}>
						<button className="fold" aria-expanded="false" onClick={() => toggle(m.ts)}>
							<span className="msg-author">{name(m)}</span>
							<span className="fold-text">{slackText(m.text, me)}</span>
							<time>{clock(tsToMs(m.ts), now)}</time>
						</button>
					</li>
				),
			)}
			{thread.open.map((m) => message(m, false))}
		</ol>
	);
}

const MENTION = "@自分";

function withMentions(text: string): ReactNode {
	const parts = text.split(MENTION);
	return parts.flatMap((part, i) =>
		i === 0
			? [part]
			: [
					<span key={i} className="mention">
						{MENTION}
					</span>,
					part,
				],
	);
}

// One request at a time. Buttons stay enabled (aria-disabled) so the focus never falls off a clicked one.
function ActionButton(props: Props & { type: TicketCommand; label: string; className?: string }) {
	const { ticket: t, type } = props;
	const usable = type !== "send" || sendable(t, props.text);
	return (
		<button
			className={props.className ?? "ghost"}
			disabled={!usable}
			aria-busy={props.pending === type || undefined}
			aria-disabled={props.pending !== null || undefined}
			onClick={() => props.onCommand(type)}
		>
			{props.label}
			<Kbd cap={capFor(type)} />
		</button>
	);
}

// The reply as it will be sent. It sits right under the message it answers and holds the next step.
function Draft(props: Props) {
	const { ticket: t, text, edit, draftRef } = props;
	const drafting = t.status === "drafting";
	const sending = t.status === "sending";
	const waitingForDraft = drafting && !props.syncRunning;
	const tooLong = text.length > MAX_TEXT_LENGTH;
	// Until the user types, the reply on screen is the one the AI wrote.
	const byAI = !edit && !sending && (t.kind === "reply" || t.kind === "action") && Boolean(t.draft);

	// The field is as tall as its text, so the whole reply reads without a scrollbar inside the card.
	useLayoutEffect(() => {
		const el = draftRef.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${el.scrollHeight}px`;
	}, [draftRef, text, drafting]);

	return (
		<div className="draft">
			<div className="draft-head">
				<label htmlFor="draft">
					<IconPencil />
					返信案
				</label>
				<span className="draft-to">{replyPlace(t)}</span>
				{edit && <span className={`save-state ${edit.state}`}>{SAVE_LABEL[edit.state]}</span>}
				{byAI && <span className="draft-by">AIの下書きです。送る前に直せます</span>}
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
						<ActionButton {...props} type="send" label="送信" className="primary" />
					)}
					{canApply(t.status, "snooze") && <ActionButton {...props} type="snooze" label="スヌーズ" />}
					{canApply(t.status, "reopen") && <ActionButton {...props} type="reopen" label="スヌーズを解除" />}
					{canApply(t.status, "dismiss") && <ActionButton {...props} type="dismiss" label={dismissLabel(t)} />}
					{!sending && (
						<span className="draft-tip">
							<Kbd cap={capFor("edit")} />
							で編集
						</span>
					)}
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
