import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { MAX_TEXT_LENGTH, canApply } from "../../server/domain/ticket.ts";
import { tsToMs, type TicketId } from "../../server/domain/types.ts";
import { api, errorText, isConflict, type SnoozePreset, type Status, type Ticket } from "./api.ts";
import {
	EMPTY_INBOX,
	TABS,
	canSend,
	countsFor,
	groupsFor,
	isBusy,
	isTrigger,
	reduce,
	resolveSelection,
	sendResult,
	shownDraft,
	tabOf,
	triggerText,
	type Edit,
	type Group,
	type Inbox,
	type InboxEvent,
	type SaveState,
	type Selection,
	type Tab,
} from "./inbox.ts";
import { slackText } from "./slackText.ts";
import { clock, elapsed, overdue } from "./time.ts";

type Action =
	| { type: "send"; text: string }
	| { type: "snooze"; preset: SnoozePreset }
	| { type: "dismiss" }
	| { type: "reopen" };

function request(id: TicketId, a: Action) {
	switch (a.type) {
		case "send":
			return api.send(id, a.text);
		case "snooze":
			return api.snooze(id, a.preset);
		case "dismiss":
			return api.dismiss(id);
		case "reopen":
			return api.reopen(id);
	}
}

function doneMessage(t: Ticket, a: Action, now: number): string {
	switch (a.type) {
		case "send":
			return "送信を開始しました";
		case "snooze":
			return t.snoozeUntil === null ? "スヌーズしました" : `スヌーズしました。${clock(t.snoozeUntil, now)}に戻ります`;
		case "dismiss":
			return t.kind === "action" ? "完了にしました" : "対応不要にしました";
		case "reopen":
			return "未対応に戻しました";
	}
}

const SAVE_LABEL: Record<SaveState, string> = {
	dirty: "編集中",
	saving: "保存中…",
	error: "保存できませんでした。接続が戻ったら保存します",
};

const STEP: Record<string, number> = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 };

const SAVE_DELAY_MS = 800;

const placeName = (t: Ticket) =>
	t.channelKind === "channel" ? `#${t.channelName}` : t.channelKind === "dm" ? "DM" : `グループDM（${t.channelName}）`;

function doneLabel(t: Ticket): string {
	if (t.status === "dismissed") return t.kind === "action" ? "完了にした" : "対応不要にした";
	return t.status === "sent" ? "送信済み" : "Slackで返信済み";
}

function syncFailure(status: Status | null): string | null {
	if (!status || status.consecutiveFailures === 0) return null;
	const what =
		status.consecutiveFailures === 1 ? "直近の同期に失敗しました" : `同期に${status.consecutiveFailures}回続けて失敗しています`;
	return `${what}。エラー: ${status.lastRun?.error ?? "不明"}`;
}

function useNow(ms: number) {
	const [now, setNow] = useState(Date.now());
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), ms);
		return () => clearInterval(id);
	}, [ms]);
	return now;
}

type Poller = { now: () => void; stop: () => void };

// Runs fn, then again delay() after each run ends, so two requests never overlap. now() runs it at once,
// or right after the run in flight, whose answer may predate whatever asked for a fresh one.
function poll(fn: () => Promise<void>, delay: () => number): Poller {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running = false;
	let again = false;
	let stopped = false;
	const tick = () => {
		clearTimeout(timer);
		if (running) {
			again = true;
			return;
		}
		running = true;
		void fn().finally(() => {
			running = false;
			if (stopped) return;
			if (again) {
				again = false;
				tick();
			} else {
				timer = setTimeout(tick, delay());
			}
		});
	};
	tick();
	return {
		now: tick,
		stop: () => {
			stopped = true;
			clearTimeout(timer);
		},
	};
}

export function App() {
	const [inbox, setInbox] = useState<Inbox>(EMPTY_INBOX);
	// The same state, readable from async callbacks without waiting for a render.
	const store = useRef(inbox);
	const dispatch = useCallback((e: InboxEvent) => {
		store.current = reduce(store.current, e);
		setInbox(store.current);
	}, []);
	const seq = useRef(0);
	const poller = useRef<Poller | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [syncError, setSyncError] = useState<string | null>(null);
	const [announcement, setAnnouncement] = useState("");
	const [tab, setTab] = useState<Tab>("todo");
	const [selection, setSelection] = useState<Selection>({ id: null, index: 0 });
	const listRef = useRef<HTMLElement>(null);
	const focusRow = useRef(false);
	const now = useNow(30_000);

	// ---- drafts: debounced per ticket, one save in flight per ticket, retried after the next good refresh

	const timers = useRef(new Map<TicketId, ReturnType<typeof setTimeout>>());
	const saving = useRef(new Map<TicketId, Promise<void>>());

	// Resolves once the server holds the ticket's latest text, or a save of it failed.
	const save = useCallback(
		(id: TicketId): Promise<void> => {
			clearTimeout(timers.current.get(id));
			timers.current.delete(id);
			const running = saving.current.get(id);
			if (running) return running;
			const loop = (async () => {
				for (let edit = store.current.edits.get(id); edit; edit = store.current.edits.get(id)) {
					const text = edit.text;
					dispatch({ type: "saving", id, text });
					try {
						const { ticket } = await api.saveDraft(id, text);
						dispatch({ type: "saved", seq: ++seq.current, ticket, text });
					} catch (err) {
						dispatch({ type: "save_failed", id });
						setAnnouncement(`返信案を保存できませんでした。${errorText(err)}`);
						if (isConflict(err)) poller.current?.now();
						return;
					}
				}
			})().finally(() => saving.current.delete(id));
			saving.current.set(id, loop);
			return loop;
		},
		[dispatch],
	);

	const editDraft = useCallback(
		(id: TicketId, text: string) => {
			dispatch({ type: "edited", id, text });
			clearTimeout(timers.current.get(id));
			timers.current.set(
				id,
				setTimeout(() => void save(id), SAVE_DELAY_MS),
			);
		},
		[dispatch, save],
	);

	const unsaved = inbox.edits.size > 0;
	useEffect(() => {
		if (!unsaved) return;
		const warn = (e: BeforeUnloadEvent) => e.preventDefault();
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [unsaved]);

	// ---- the ticket list

	const refresh = useCallback(async () => {
		const issued = ++seq.current;
		try {
			const [tickets, status] = await Promise.all([api.tickets(), api.status()]);
			const before = store.current.tickets;
			dispatch({ type: "loaded", seq: issued, tickets, status });
			setLoadError(null);
			setSyncError(null);
			const result = sendResult(before, store.current.tickets);
			if (result) setAnnouncement(result);
			for (const [id, e] of store.current.edits) if (e.state === "error") void save(id);
		} catch (err) {
			setLoadError(errorText(err));
		}
	}, [dispatch, save]);

	useEffect(() => {
		const p = poll(refresh, () => (isBusy(store.current) ? 2000 : 15_000));
		poller.current = p;
		return p.stop;
	}, [refresh]);

	const groups = useMemo(() => (inbox.tickets ? groupsFor(tab, inbox.tickets) : []), [tab, inbox.tickets]);
	const rows = useMemo(() => groups.flatMap((g) => g.tickets), [groups]);
	const counts = useMemo(() => (inbox.tickets ? countsFor(inbox.tickets) : null), [inbox.tickets]);
	const sel = resolveSelection(rows, selection);
	const selected = rows.find((t) => t.id === sel.id) ?? null;

	// Keep the cursor where it resolved. If the selected row vanished and took the focus with it, the row
	// that took its place gets the focus.
	useEffect(() => {
		if (sel.id === selection.id && sel.index === selection.index) return;
		if (selection.id !== null && sel.id !== selection.id && document.activeElement === document.body) {
			focusRow.current = true;
		}
		setSelection(sel);
	});

	useEffect(() => {
		if (!focusRow.current) return;
		focusRow.current = false;
		const list = listRef.current;
		(list?.querySelector<HTMLElement>('.row[aria-current="true"]') ?? list)?.focus();
	});

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const step = STEP[e.key];
			if (step === undefined || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
			if (e.target instanceof Element && e.target.closest("textarea, input, select, [contenteditable]")) return;
			if (rows.length === 0) return;
			e.preventDefault();
			const index = Math.max(0, Math.min(sel.index + (sel.id === null ? 0 : step), rows.length - 1));
			focusRow.current = true;
			setSelection({ id: rows[index]!.id, index });
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [rows, sel.id, sel.index]);

	// ---- actions

	const acting = useRef(new Set<TicketId>());

	// Resolves to the error to show, or null. The draft is saved first, so no action outruns typed text.
	const act = useCallback(
		async (t: Ticket, a: Action): Promise<string | null> => {
			if (acting.current.has(t.id)) return null;
			acting.current.add(t.id);
			// Where the focus was when the action started. A late answer must not pull it from wherever the user went.
			const owner = document.activeElement;
			try {
				await save(t.id);
				if (store.current.edits.get(t.id)?.state === "error") {
					const message = "返信案を保存できなかったので、操作を取りやめました。";
					setAnnouncement(message);
					return message;
				}
				const { ticket } = await request(t.id, a);
				focusRow.current = document.activeElement === owner || document.activeElement === document.body;
				dispatch({ type: "changed", seq: ++seq.current, ticket });
				setAnnouncement(doneMessage(ticket, a, Date.now()));
				poller.current?.now();
				return null;
			} catch (err) {
				const message = errorText(err);
				setAnnouncement(message);
				if (isConflict(err)) poller.current?.now();
				return message;
			} finally {
				acting.current.delete(t.id);
			}
		},
		[dispatch, save],
	);

	const sync = async () => {
		setSyncError(null);
		try {
			const { started } = await api.sync();
			setAnnouncement(started ? "同期を開始しました" : "すでに同期中です");
			poller.current?.now();
		} catch (err) {
			setSyncError(`同期を開始できませんでした。${errorText(err)}`);
		}
	};

	const placeholder = inbox.tickets === null ? (loadError ?? "読み込み中…") : null;
	const me = inbox.status?.myUserId ?? null;

	return (
		<div className="app">
			<Header
				status={inbox.status}
				now={now}
				alert={loadError ?? syncFailure(inbox.status) ?? syncError}
				onSync={() => void sync()}
			/>
			<p className="sr-only" role="status" aria-live="polite">
				{announcement}
			</p>
			<nav className="tabs" aria-label="チケットの状態">
				{TABS.map((t) => (
					<button
						key={t.id}
						className="tab"
						aria-current={tab === t.id ? "page" : undefined}
						onClick={() => {
							setTab(t.id);
							setSelection({ id: null, index: 0 });
						}}
					>
						{t.label}
						{counts && <span className="count">{counts[t.id]}</span>}
					</button>
				))}
			</nav>
			<main className="panes">
				<TicketList
					listRef={listRef}
					groups={groups}
					placeholder={placeholder}
					failed={loadError !== null}
					selectedId={selected?.id ?? null}
					now={now}
					tab={tab}
					me={me}
					onSelect={(t) => setSelection({ id: t.id, index: rows.indexOf(t) })}
				/>
				{selected ? (
					<Detail
						key={selected.id}
						ticket={selected}
						text={shownDraft(inbox, selected)}
						edit={inbox.edits.get(selected.id)}
						me={me}
						now={now}
						syncRunning={inbox.status?.running === true}
						onEdit={(text) => editDraft(selected.id, text)}
						onSave={() => void save(selected.id)}
						act={(a) => act(selected, a)}
					/>
				) : (
					<section className="detail empty">
						{placeholder !== null ? (
							<p className={loadError ? "error" : "loading"}>{placeholder}</p>
						) : (
							<p>{tab === "todo" ? "未対応の宿題はありません。" : "ここに表示するチケットはありません。"}</p>
						)}
					</section>
				)}
			</main>
		</div>
	);
}

function Header(props: { status: Status | null; now: number; alert: string | null; onSync: () => void }) {
	const { status, now, alert } = props;
	const running = status?.running === true;
	const draftError = status?.lastRun?.status === "ok" ? status.lastRun.error : null;
	return (
		<header className={alert ? "header failing" : "header"}>
			<h1 className="logo">宿題</h1>
			<div className="sync">
				{status?.mode === "fake" && <span className="fake">テスト用データ</span>}
				<span className="last-sync">
					{status?.lastSuccessAt
						? `最終同期 ${clock(status.lastSuccessAt, now)}（${elapsed(status.lastSuccessAt, now)}前）`
						: "まだ同期していません"}
				</span>
				<button className="secondary" onClick={props.onSync} aria-busy={running || undefined}>
					{running ? "同期中…" : "今すぐ同期"}
				</button>
			</div>
			{alert && (
				<p className="sync-error" role="alert">
					{alert}
				</p>
			)}
			{draftError && (
				<p className="notice">
					返信案の作成に失敗したチケットがあります。次の同期で再試行します。エラー: {draftError}
				</p>
			)}
		</header>
	);
}

function TicketList(props: {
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
			{props.groups.map((g) => (
				<div key={g.label || "all"} className="group">
					{g.label && (
						<h2 className="group-label">
							{g.label}
							<span className="count">{g.tickets.length}</span>
						</h2>
					)}
					{g.tickets.length === 0 && <p className="group-empty">なし</p>}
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
											<Mark from={t.receivedAt} now={props.now} />
										)}
									</span>
									<span className="row-summary">{t.summary ?? slackText(triggerText(t), props.me)}</span>
									{t.status === "sending" && <span className="row-note">送信中…</span>}
									{t.status === "snoozed" && t.snoozeUntil && (
										<span className="row-note">{clock(t.snoozeUntil, props.now)}に戻ります</span>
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

function Mark({ from, now }: { from: number; now: number }) {
	return (
		<span className={overdue(from, now) ? "mark overdue" : "mark"} title={`${clock(from, now)}に受信`}>
			{elapsed(from, now)}
		</span>
	);
}

function Detail(props: {
	ticket: Ticket;
	text: string;
	edit: Edit | undefined;
	me: string | null;
	now: number;
	syncRunning: boolean;
	onEdit: (text: string) => void;
	onSave: () => void;
	act: (a: Action) => Promise<string | null>;
}) {
	const { ticket: t, text, edit, me, now } = props;
	const [pending, setPending] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const finished = tabOf(t.status) === "done";
	const editable = canSend(t.status);
	const waitingForDraft = t.status === "drafting" && !props.syncRunning;

	// One request at a time. Buttons stay enabled (aria-disabled) so the focus never falls off a clicked one.
	const run = async (key: string, a: Action) => {
		if (pending) return;
		setPending(key);
		setError(null);
		const err = await props.act(a);
		setPending(null);
		setError(err);
	};

	const button = (key: string, label: string, className: string, a: Action) => (
		<button
			className={className}
			aria-busy={pending === key || undefined}
			aria-disabled={pending !== null || undefined}
			onClick={() => void run(key, a)}
		>
			{label}
		</button>
	);

	const tooLong = text.length > MAX_TEXT_LENGTH;
	const canSubmit = editable && text.trim() !== "" && !tooLong;
	const actions = (
		<div className="actions">
			{editable && (
				<button
					className="primary"
					disabled={!canSubmit}
					aria-busy={pending === "send" || undefined}
					aria-disabled={pending !== null || undefined}
					onClick={() => void run("send", { type: "send", text })}
				>
					送信
				</button>
			)}
			{t.status === "sending" && (
				<button className="primary" disabled aria-busy="true">
					送信中…
				</button>
			)}
			{canApply(t.status, "reopen") &&
				button("reopen", t.status === "snoozed" ? "スヌーズを解除" : "未対応に戻す", "secondary", { type: "reopen" })}
			{canApply(t.status, "snooze") && (
				<>
					{button("snooze-3h", "スヌーズ 3時間", "secondary", { type: "snooze", preset: "3h" })}
					{button("snooze-morning", "スヌーズ 明日朝", "secondary", { type: "snooze", preset: "tomorrow_morning" })}
				</>
			)}
			{canApply(t.status, "dismiss") &&
				button("dismiss", t.kind === "action" ? "完了にする" : "対応不要", "quiet", { type: "dismiss" })}
		</div>
	);

	return (
		<section className="detail" aria-label="チケットの詳細">
			<div className="detail-head">
				<p className="meta">
					<span>{placeName(t)}</span>
					<span>{t.authorName}</span>
					<span>{clock(t.receivedAt, now)}に受信</span>
					{t.status === "snoozed" && t.snoozeUntil !== null && <span>{clock(t.snoozeUntil, now)}に戻ります</span>}
					{!finished && <Mark from={t.receivedAt} now={now} />}
				</p>
				<a className="open-slack" href={t.permalink} target="_blank" rel="noreferrer">
					Slackで開く
				</a>
			</div>
			<h2 className="summary">
				{t.summary ?? (waitingForDraft ? "返信案を作成できませんでした。次の同期で再試行します。" : "返信案を作成しています…")}
			</h2>

			<ol className="thread" aria-label="スレッド">
				{t.context.map((m) => (
					<li key={m.ts} className={isTrigger(t, m) ? "msg trigger" : m.userId === me ? "msg mine" : "msg"}>
						<span className="msg-head">
							<span className="msg-author">{m.userId === me ? "自分" : m.userName || m.userId}</span>
							<time>{clock(tsToMs(m.ts), now)}</time>
						</span>
						<span className="msg-text">
							{isTrigger(t, m) ? <mark>{slackText(m.text, me)}</mark> : slackText(m.text, me)}
						</span>
					</li>
				))}
			</ol>

			{finished ? (
				<>
					<DoneNote ticket={t} />
					{error && <p className="error">{error}</p>}
					{canApply(t.status, "reopen") && actions}
				</>
			) : (
				<div className="compose">
					<label htmlFor="draft" className="compose-label">
						返信案
						<span className="save-state">
							{edit ? SAVE_LABEL[edit.state] : t.status === "not_needed" ? "未対応に戻すと送信できます" : ""}
						</span>
					</label>
					<textarea
						id="draft"
						value={text}
						onChange={(e) => props.onEdit(e.target.value)}
						onBlur={() => edit && props.onSave()}
						onKeyDown={(e) => {
							if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return;
							e.preventDefault();
							if (canSubmit) void run("send", { type: "send", text });
						}}
						disabled={!editable}
						readOnly={pending !== null}
						rows={Math.min(12, Math.max(4, text.split("\n").length + 1))}
						placeholder={
							t.status === "drafting"
								? waitingForDraft
									? "返信案はまだありません"
									: "返信案を作成しています…"
								: t.status === "not_needed"
									? "返信案はありません"
									: "返信を書く"
						}
					/>
					{tooLong && (
						<p className="error">
							返信案が長すぎます（{text.length.toLocaleString()} / {MAX_TEXT_LENGTH.toLocaleString()}字）。
						</p>
					)}
					{t.lastError && <p className="error">送信できませんでした: {t.lastError}</p>}
					{error && <p className="error">{error}</p>}
					{actions}
				</div>
			)}
		</section>
	);
}

function DoneNote({ ticket: t }: { ticket: Ticket }) {
	if (t.status === "auto_done") return <p className="done-note">Slackで返信済みのため完了にしました。</p>;
	if (t.status === "dismissed") {
		return <p className="done-note">{t.kind === "action" ? "完了にしました。" : "対応不要にしました。"}</p>;
	}
	return (
		<div className="done-note">
			<p>送信しました。</p>
			<blockquote>{t.sentText}</blockquote>
			{t.sendMismatch && (
				<p className="error">Slackに残った投稿の文面か投稿先が、送信した返信案と違います。Slackで確認してください。</p>
			)}
		</div>
	);
}
