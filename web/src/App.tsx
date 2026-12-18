import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { canApply, type TicketId } from "../../server/features/tickets/ticket.ts";
import { api, errorText, isConflict, type SnoozePreset, type Status, type Ticket } from "./api.ts";
import {
	EMPTY_INBOX,
	TABS,
	clearedToday,
	countsFor,
	groupsFor,
	inboxZero,
	isBusy,
	nextWake,
	reduce,
	resolveSelection,
	sendResult,
	sendable,
	shownDraft,
	tabOf,
	triggerText,
	undoLabel,
	type Group,
	type Inbox,
	type InboxEvent,
	type InboxZero,
	type Selection,
	type Tab,
} from "./inbox.ts";
import { capFor, commandFor, type Command } from "./keys.ts";
import { KeysDialog, SnoozeDialog } from "./overlays.tsx";
import { Age, Reader, placeName, type TicketCommand } from "./Reader.tsx";
import { Hanamaru, IconAlert, IconClock, IconSync } from "./ui/icons.tsx";
import { Kbd } from "./ui/Kbd.tsx";
import { slackText } from "./ui/slackText.ts";
import { clock, elapsed } from "./ui/time.ts";
import { Toast, type ToastState } from "./ui/Toast.tsx";

type Action =
	| { type: "send"; text: string }
	| { type: "snooze"; preset: SnoozePreset }
	| { type: "dismiss" }
	| { type: "reopen" };

// Whether the user pressed a key or clicked. A click gets told the key.
type Via = "key" | "pointer";

type Overlay = { type: "keys" } | { type: "snooze"; ticket: Ticket; via: Via } | null;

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

const SAVE_DELAY_MS = 800;
const TOAST_MS = 7000;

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
	const [overlay, setOverlay] = useState<Overlay>(null);
	const [toast, setToast] = useState<ToastState<{ ticket: Ticket; label: string }> | null>(null);
	const listRef = useRef<HTMLElement>(null);
	const draftRef = useRef<HTMLTextAreaElement>(null);
	const focusRow = useRef(false);
	const now = useNow(30_000);

	const toastKey = useRef(0);
	const showToast = useCallback((t: Omit<ToastState<{ ticket: Ticket; label: string }>, "key">) => setToast({ ...t, key: ++toastKey.current }), []);
	useEffect(() => {
		if (!toast) return;
		const id = setTimeout(() => setToast((t) => (t?.key === toast.key ? null : t)), TOAST_MS);
		return () => clearTimeout(id);
	}, [toast]);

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
			if (result) {
				setAnnouncement(result.text);
				showToast({ text: result.text, tone: result.ok ? "done" : "error", undo: null, hint: null });
			}
			for (const [id, e] of store.current.edits) if (e.state === "error") void save(id);
		} catch (err) {
			setLoadError(errorText(err));
		}
	}, [dispatch, save, showToast]);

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
	// What is on screen, for callbacks that answer after the render that started them.
	const shown = useRef({ rows, sel });
	shown.current = { rows, sel };

	// Keep the cursor where it resolved. If the selected row vanished and took the focus with it, the row
	// that took its place gets the focus.
	useEffect(() => {
		if (sel.id === selection.id && sel.index === selection.index) return;
		if (selection.id !== null && sel.id !== selection.id && document.activeElement === document.body) {
			focusRow.current = true;
		}
		setSelection(sel);
	});

	const focusCurrentRow = () => {
		const list = listRef.current;
		(list?.querySelector<HTMLElement>('.row[aria-current="true"]') ?? list)?.focus();
	};

	useEffect(() => {
		if (!focusRow.current) return;
		focusRow.current = false;
		focusCurrentRow();
	});

	const move = (step: 1 | -1) => {
		if (rows.length === 0) return;
		const index = Math.max(0, Math.min(sel.index + (sel.id === null ? 0 : step), rows.length - 1));
		focusRow.current = true;
		setSelection({ id: rows[index]!.id, index });
	};

	const openTab = (next: Tab) => {
		setTab(next);
		setSelection({ id: null, index: 0 });
	};

	// ---- actions

	// The action in flight per ticket. The ref answers a second key press before the state has rendered.
	const acting = useRef(new Map<TicketId, Action["type"]>());
	const [pending, setPending] = useState<ReadonlyMap<TicketId, Action["type"]>>(acting.current);
	const [failure, setFailure] = useState<{ id: TicketId; message: string } | null>(null);

	// Resolves to the ticket as the server now holds it, or to the error to show. The draft is saved
	// first, so no action outruns typed text.
	const act = useCallback(
		async (t: Ticket, a: Action): Promise<Ticket | string> => {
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
				// A send keeps its row until Slack answers. The reader moves on to the next one at once.
				if (a.type === "send" && shown.current.sel.id === t.id) {
					const next = shown.current.rows[shown.current.sel.index + 1];
					if (next) setSelection({ id: next.id, index: shown.current.sel.index + 1 });
				}
				setAnnouncement(doneMessage(ticket, a, Date.now()));
				poller.current?.now();
				return ticket;
			} catch (err) {
				const message = errorText(err);
				setAnnouncement(message);
				if (isConflict(err)) poller.current?.now();
				return message;
			}
		},
		[dispatch, save],
	);

	// act, one action per ticket at a time. Answers null when the ticket already has one in flight.
	const actOnce = async (t: Ticket, a: Action): Promise<Ticket | string | null> => {
		if (acting.current.has(t.id)) return null;
		const flight = (type: Action["type"] | null) => {
			const next = new Map(acting.current);
			if (type) next.set(t.id, type);
			else next.delete(t.id);
			acting.current = next;
			setPending(next);
		};
		flight(a.type);
		setFailure(null);
		const result = await act(t, a);
		flight(null);
		return result;
	};

	const run = async (t: Ticket, a: Action, via: Via) => {
		const result = await actOnce(t, a);
		if (result === null) return;
		if (typeof result === "string") {
			setFailure({ id: t.id, message: result });
			return;
		}
		// A send reports back once Slack has answered.
		if (a.type === "send") return;
		const label = undoLabel(t.status, result.status);
		showToast({
			text: doneMessage(result, a, Date.now()),
			tone: "done",
			undo: label ? { ticket: result, label } : null,
			hint: via === "pointer" ? capFor(a.type) : null,
		});
	};

	const undo = async () => {
		const target = toast?.undo?.ticket;
		if (!target) return;
		setToast(null);
		const result = await actOnce(target, { type: "reopen" });
		if (result === null) return;
		if (typeof result === "string") {
			showToast({ text: result, tone: "error", undo: null, hint: null });
			return;
		}
		focusRow.current = true;
		setTab(tabOf(result.status));
		setSelection({ id: result.id, index: 0 });
	};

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

	// Keys and buttons run the same commands.
	const perform = (cmd: Command, via: Via) => {
		const t = selected;
		switch (cmd.type) {
			case "move":
				return move(cmd.step);
			case "tab":
				focusRow.current = true;
				return openTab(cmd.tab);
			case "edit": {
				const el = draftRef.current;
				if (!el || el.disabled) return;
				el.focus();
				el.setSelectionRange(el.value.length, el.value.length);
				return;
			}
			case "leave":
				return focusCurrentRow();
			case "send": {
				const text = t ? shownDraft(store.current, t) : "";
				if (t && sendable(t, text)) void run(t, { type: "send", text }, via);
				return;
			}
			case "snooze":
				if (t && canApply(t.status, "snooze")) setOverlay({ type: "snooze", ticket: t, via });
				return;
			case "dismiss":
			case "reopen":
				if (t && canApply(t.status, cmd.type)) void run(t, { type: cmd.type }, via);
				return;
			case "undo":
				return void undo();
			case "slack":
				if (t) window.open(t.permalink, "_blank", "noopener,noreferrer");
				return;
			case "help":
				return setOverlay({ type: "keys" });
		}
	};

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			// An open dialog owns the keyboard.
			if (overlay !== null) return;
			const at = e.target instanceof Element ? e.target : null;
			const cmd = commandFor({
				key: e.key,
				mod: e.metaKey || e.ctrlKey,
				alt: e.altKey,
				shift: e.shiftKey,
				composing: e.isComposing,
				focus: at?.closest("textarea, input, select, [contenteditable]")
					? "field"
					: at?.closest("button:not(.row), a[href]")
						? "control"
						: "none",
			});
			if (!cmd) return;
			e.preventDefault();
			perform(cmd, "key");
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	const placeholder = inbox.tickets === null ? (loadError ?? "読み込み中…") : null;
	const me = inbox.status?.myUserId ?? null;
	const alert = loadError ?? syncFailure(inbox.status) ?? syncError;
	const draftError = inbox.status?.lastRun?.status === "ok" ? inbox.status.lastRun.error : null;

	return (
		<div className="app">
			<p className="sr-only" role="status" aria-live="polite">
				{announcement}
			</p>
			<div className="banners">
				{alert && (
					<p className="banner failing" role="alert">
						<IconAlert />
						<span>{alert}</span>
						{/* A page that cannot reach the server retries by itself. A failed sync waits for the next interval. */}
						{loadError === null && (
							<button
								className="banner-action"
								onClick={() => void sync()}
								aria-busy={inbox.status?.running === true || undefined}
							>
								もう一度同期
							</button>
						)}
					</p>
				)}
				{draftError && (
					<p className="banner">
						<IconAlert />
						<span>返信案の作成に失敗したチケットがあります。次の同期で再試行します。エラー: {draftError}</span>
					</p>
				)}
			</div>
			<div className="side">
				<header className="side-head">
					<h1 className="logo">宿題</h1>
					{inbox.status?.mode === "fake" && <span className="fake">テスト用データ</span>}
					<button
						className="icon-button"
						aria-label="キーボードショートカット"
						title="キーボードショートカット（?）"
						onClick={() => setOverlay({ type: "keys" })}
					>
						<Kbd cap="?" />
					</button>
				</header>
				<nav className="tabs" aria-label="チケットの状態">
					{TABS.map((t, i) => (
						<button
							key={t.id}
							className="tab"
							title={`${t.label}（${i + 1}）`}
							aria-current={tab === t.id ? "page" : undefined}
							onClick={() => openTab(t.id)}
						>
							{t.label}
							{counts && t.id !== "done" && counts[t.id] > 0 && <span className="count">{counts[t.id]}</span>}
						</button>
					))}
				</nav>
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
				<SyncFoot
					status={inbox.status}
					now={now}
					cleared={inbox.tickets ? clearedToday(inbox.tickets, now) : 0}
					failing={alert !== null}
					onSync={() => void sync()}
				/>
			</div>
			<main className="main">
				{selected ? (
					<Reader
						key={selected.id}
						ticket={selected}
						text={shownDraft(inbox, selected)}
						edit={inbox.edits.get(selected.id)}
						me={me}
						now={now}
						syncRunning={inbox.status?.running === true}
						pending={pending.get(selected.id) ?? null}
						error={failure?.id === selected.id ? failure.message : null}
						position={{ index: sel.index, total: rows.length }}
						draftRef={draftRef}
						onEdit={(text) => editDraft(selected.id, text)}
						onSave={() => void save(selected.id)}
						onMove={move}
						onCommand={(type: TicketCommand) => perform({ type }, "pointer")}
					/>
				) : placeholder !== null ? (
					<section className="reader empty">
						<p className={loadError ? "error" : "loading"}>{placeholder}</p>
					</section>
				) : (
					<Empty tab={tab} inbox={inbox} now={now} onSync={() => void sync()} />
				)}
				{toast && <Toast toast={toast} onUndo={() => void undo()} onClose={() => setToast(null)} />}
			</main>
			{overlay?.type === "keys" && <KeysDialog onClose={() => setOverlay(null)} />}
			{overlay?.type === "snooze" && (
				<SnoozeDialog
					ticket={overlay.ticket}
					onClose={() => setOverlay(null)}
					onPick={(preset) => {
						setOverlay(null);
						void run(overlay.ticket, { type: "snooze", preset }, overlay.via);
					}}
				/>
			)}
		</div>
	);
}

function SyncFoot(props: { status: Status | null; now: number; cleared: number; failing: boolean; onSync: () => void }) {
	const { status, now } = props;
	const running = status?.running === true;
	return (
		<footer className={props.failing ? "side-foot failing" : "side-foot"}>
			<p className="foot-lines">
				{props.cleared > 0 && (
					<span className="cleared">
						今日 <strong>{props.cleared}</strong>件 片付けました
					</span>
				)}
				<span className="last-sync">
					{running
						? "同期中…"
						: status?.lastSuccessAt
							? `最終同期 ${clock(status.lastSuccessAt, now)}（${elapsed(status.lastSuccessAt, now)}前）`
							: "まだ同期していません"}
				</span>
			</p>
			<button
				className="icon-button sync"
				aria-label="今すぐ同期"
				title="今すぐ同期"
				onClick={props.onSync}
				aria-busy={running || undefined}
			>
				<IconSync />
			</button>
		</footer>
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

const EMPTY_TAB: Record<Exclude<Tab, "todo">, string> = {
	snoozed: "スヌーズした宿題は、戻る時間までここで待ちます。",
	not_needed: "AIが返信は要らないと判断したメッセージは、ここに分けて置きます。",
	done: "送信した返信と、対応不要・完了にした宿題がここに並びます。",
};

// An empty 未対応 that cannot be trusted yet, and what to say about it instead of the 花丸.
const UNSURE: Record<Exclude<InboxZero, "clear">, { title: string; body: string }> = {
	unsynced: { title: "まだ同期していません", body: "Slackで返信を待っているメンションとDMを集めて、ここに並べます。" },
	failing: { title: "同期できていません", body: "未対応は0件ですが、新しいメンションやDMを取り込めていないかもしれません。" },
};

function Empty(props: { tab: Tab; inbox: Inbox; now: number; onSync: () => void }) {
	const { tab, inbox, now } = props;
	if (tab !== "todo") {
		return (
			<section className="reader empty">
				<p>{EMPTY_TAB[tab]}</p>
			</section>
		);
	}
	const zero = inboxZero(inbox.status);
	if (zero !== "clear") {
		const running = inbox.status?.running === true;
		return (
			<section className="reader empty">
				<p className="empty-title">{UNSURE[zero].title}</p>
				<p>{UNSURE[zero].body}</p>
				<button className="primary" onClick={props.onSync} aria-busy={running || undefined}>
					{running ? "同期中…" : "今すぐ同期"}
				</button>
			</section>
		);
	}
	const wake = nextWake(inbox.tickets ?? []);
	return (
		<section className="reader empty zero">
			<Hanamaru />
			<p className="empty-title">宿題、ぜんぶ終わり。</p>
			<p>
				{wake
					? `スヌーズ中の${wake.count}件は、${clock(wake.at, now)}から戻ってきます。`
					: "返信を待っているメンションとDMはありません。"}
			</p>
		</section>
	);
}
