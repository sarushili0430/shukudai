import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TicketId } from "../../server/features/tickets/ticket.ts";
import type { TodoId } from "../../server/features/todos/todo.ts";
import { api, errorText, isConflict, type SnoozePreset, type Status } from "./api.ts";
import { AddTodo } from "./features/inbox/AddTodo.tsx";
import { Empty } from "./features/inbox/Empty.tsx";
import {
	EMPTY_INBOX,
	TABS,
	canAct,
	clearedToday,
	countsFor,
	groupsFor,
	isBusy,
	isJudging,
	manualItem,
	reduce,
	resolveSelection,
	sendResult,
	sendable,
	shownDraft,
	slackItem,
	tabOf,
	undoLabel,
	type Inbox,
	type InboxEvent,
	type Item,
	type ItemId,
	type ManualItem,
	type Selection,
	type Tab,
} from "./features/inbox/inbox.ts";
import { ItemList, nextRowControl, type RowActions } from "./features/inbox/ItemList.tsx";
import { TodoMenu, type Point, type TodoMenuAction } from "./features/inbox/TodoMenu.tsx";
import { SyncFoot } from "./features/inbox/SyncFoot.tsx";
import { Reader, type ReaderCommand } from "./features/reader/Reader.tsx";
import { SnoozeDialog } from "./features/reader/SnoozeDialog.tsx";
import { TodoReader } from "./features/reader/TodoReader.tsx";
import { capFor, commandFor, type Command } from "./features/shortcuts/keys.ts";
import { KeysDialog } from "./features/shortcuts/KeysDialog.tsx";
import { poll, type Poller } from "./poll.ts";
import { Hanamaru, IconAlert, IconKeys } from "./ui/icons.tsx";
import { clock } from "./ui/time.ts";
import { Toast, useToast } from "./ui/Toast.tsx";
import { useNow } from "./ui/useNow.ts";

type Action =
	| { type: "send"; text: string }
	| { type: "snooze"; preset: SnoozePreset }
	| { type: "dismiss" }
	| { type: "reopen" }
	| { type: TodoMenuAction }
	| { type: "restore" };

// Whether the user pressed a key or clicked. A click gets told the key.
type Via = "key" | "pointer";

type Overlay =
	| { type: "keys" }
	| { type: "snooze"; item: Item; via: Via }
	| { type: "menu"; item: ManualItem; at: Point }
	| null;

function ticketRequest(id: TicketId, a: Action) {
	switch (a.type) {
		case "send":
			return api.send(id, a.text);
		case "snooze":
			return api.snooze(id, a.preset);
		case "dismiss":
			return api.dismiss(id);
		case "reopen":
			return api.reopen(id);
		default:
			throw new Error(`a ticket has no ${a.type}`);
	}
}

// A todo is finished rather than dismissed, and has no composer to send from.
function todoRequest(id: TodoId, a: Action) {
	switch (a.type) {
		case "snooze":
			return api.snoozeTodo(id, a.preset);
		case "dismiss":
			return api.doneTodo(id);
		case "reopen":
			return api.reopenTodo(id);
		case "repeat":
			return api.repeatTodo(id);
		case "delete":
			return api.deleteTodo(id);
		case "delete_routine":
			return api.deleteRoutine(id);
		case "restore":
			return api.restoreTodo(id);
		case "send":
			throw new Error("a todo has nothing to send");
	}
}

// Resolves to the item as the server now holds it, or for a delete as it last was.
async function request(i: Item, a: Action): Promise<Item> {
	if (i.source === "manual") return manualItem((await todoRequest(i.id, a)).todo);
	return slackItem((await ticketRequest(i.id, a)).ticket);
}

const subject = (i: Item) => (i.source === "slack" ? (i.summary ?? i.authorName) : i.title);

function doneMessage(i: Item, a: Action, now: number): string {
	switch (a.type) {
		case "send":
			return "送信を開始しました";
		case "snooze":
			return i.snoozeUntil === null ? "スヌーズしました" : `スヌーズしました。${clock(i.snoozeUntil, now)}に戻ります`;
		case "dismiss":
			return i.source === "slack" && i.kind !== "action" ? "対応不要にしました" : "完了にしました";
		case "reopen":
			return "未対応に戻しました";
		case "repeat":
			return "平日は毎日出すようにしました";
		case "delete":
			return i.source === "manual" && i.routineId && i.status !== "done"
				? "今日の分を削除しました。次の平日にまた出ます"
				: "削除しました";
		case "delete_routine":
			return "毎日やることから削除しました";
		case "restore":
			return "削除を取り消しました";
	}
}

// Whether the action took the item itself away. A finished todo outlives its routine.
const removes = (i: Item, a: Action) => a.type === "delete" || (a.type === "delete_routine" && i.status !== "done");

// The way back that the toast offers, if there is one.
function undoFor(before: Item, a: Action, after: Item): { label: string; action: Action } | null {
	if (a.type === "delete" || a.type === "delete_routine") return { label: "元に戻す", action: { type: "restore" } };
	if (a.type === "repeat") return null;
	const label = undoLabel(before, after);
	return label === null ? null : { label, action: { type: "reopen" } };
}

const SAVE_DELAY_MS = 800;
const narrow = () => window.matchMedia("(max-width: 780px)").matches;

function syncFailure(status: Status | null): string | null {
	if (!status || status.consecutiveFailures === 0) return null;
	const what =
		status.consecutiveFailures === 1 ? "直近の同期に失敗しました" : `同期に${status.consecutiveFailures}回続けて失敗しています`;
	return `${what}。エラー: ${status.lastRun?.error ?? "不明"}`;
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
	const [reading, setReading] = useState(false);
	const [selection, setSelection] = useState<Selection>({ id: null, index: 0 });
	const [overlay, setOverlay] = useState<Overlay>(null);
	const listRef = useRef<HTMLElement>(null);
	const mainRef = useRef<HTMLElement>(null);
	const draftRef = useRef<HTMLTextAreaElement>(null);
	const addRef = useRef<HTMLInputElement>(null);
	const focusTarget = useRef<"selection" | HTMLElement | null>(null);
	const now = useNow(30_000);
	const { toast, show: showToast, close: closeToast } = useToast<{ item: Item; label: string; action: Action; restoreSelection: boolean }>();

	// Drafts save debounced, one save in flight per ticket. A failed save retries after the next good refresh.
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

	const refresh = useCallback(async () => {
		const issued = ++seq.current;
		try {
			// The status goes first. One newer than the list could end the judging of a ticket the list still has as drafting.
			const status = await api.status();
			const [tickets, todos] = await Promise.all([api.tickets(), api.todos()]);
			const before = store.current.items;
			const items = [...tickets.map(slackItem), ...todos.map(manualItem)];
			dispatch({ type: "loaded", seq: issued, items, status });
			setLoadError(null);
			setSyncError(null);
			const result = sendResult(before, store.current.items);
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

	const listed = useMemo(() => inbox.items && inbox.items.filter((i) => !isJudging(i, inbox.status)), [inbox.items, inbox.status]);
	const judging = inbox.items && listed ? inbox.items.length - listed.length : 0;
	const groups = useMemo(() => (listed ? groupsFor(tab, listed) : []), [tab, listed]);
	const rows = useMemo(() => groups.flatMap((g) => g.items), [groups]);
	const counts = useMemo(() => (listed ? countsFor(listed) : null), [listed]);
	const sel = resolveSelection(rows, selection);
	const selected = rows.find((t) => t.id === sel.id) ?? null;
	// What is on screen, for callbacks that answer after the render that started them.
	const shown = useRef({ rows, sel });
	shown.current = { rows, sel };

	// Keep the cursor where it resolved. If the selected row vanished and took the focus with it, the row
	// that took its place gets the focus.
	useEffect(() => {
		if (!selected && reading) setReading(false);
		if (sel.id === selection.id && sel.index === selection.index) return;
		if (selection.id !== null && sel.id !== selection.id && document.activeElement === document.body) {
			focusTarget.current ??= "selection";
		}
		setSelection(sel);
	});

	const focusCurrentRow = () => {
		const list = listRef.current;
		(list?.querySelector<HTMLElement>('.row[aria-current="true"]') ?? list)?.focus();
	};

	useLayoutEffect(() => {
		const target = focusTarget.current;
		if (!target) return;
		focusTarget.current = null;
		if (target instanceof HTMLElement && target.isConnected) target.focus();
		else if (!selected) addRef.current?.focus();
		else if (narrow() && reading) mainRef.current?.focus();
		else focusCurrentRow();
	});

	const backToList = () => {
		setReading(false);
		focusTarget.current = "selection";
	};

	const move = (step: 1 | -1) => {
		if (rows.length === 0) return;
		const index = Math.max(0, Math.min(sel.index + (sel.id === null ? 0 : step), rows.length - 1));
		focusTarget.current = "selection";
		setSelection({ id: rows[index]!.id, index });
	};

	const openTab = (next: Tab) => {
		setReading(false);
		setTab(next);
		setSelection({ id: null, index: 0 });
	};

	// The action in flight per item. The ref answers a second key press before the state has rendered.
	const acting = useRef(new Map<ItemId, Action["type"]>());
	const [pending, setPending] = useState<ReadonlyMap<ItemId, Action["type"]>>(acting.current);
	const [failure, setFailure] = useState<{ id: ItemId; message: string } | null>(null);

	// Resolves to the item as the server now holds it, or to the error to show. A ticket's draft is saved
	// first, so no action outruns typed text.
	const act = useCallback(
		async (i: Item, a: Action): Promise<Item | string> => {
			// Where the focus was when the action started. A late answer must not pull it from wherever the user went.
			const owner = document.activeElement;
			try {
				if (i.source === "slack") {
					await save(i.id);
					if (store.current.edits.get(i.id)?.state === "error") {
						const message = "返信案を保存できなかったので、操作を取りやめました。";
						setAnnouncement(message);
						return message;
					}
				}
				const item = await request(i, a);
				const adjacent = nextRowControl(i.id);
				if (adjacent) {
					focusTarget.current = adjacent;
				} else if (shown.current.sel.id === i.id && (document.activeElement === owner || document.activeElement === document.body)) {
					focusTarget.current = "selection";
				}
				if (removes(i, a)) dispatch({ type: "removed", seq: ++seq.current, id: i.id });
				else dispatch({ type: "changed", seq: ++seq.current, item });
				// A send keeps its row until Slack answers. The reader moves on to the next one at once.
				if (a.type === "send" && shown.current.sel.id === i.id) {
					const next = shown.current.rows[shown.current.sel.index + 1];
					if (next) setSelection({ id: next.id, index: shown.current.sel.index + 1 });
				}
				setAnnouncement(doneMessage(item, a, Date.now()));
				poller.current?.now();
				return item;
			} catch (err) {
				const message = errorText(err);
				setAnnouncement(message);
				if (isConflict(err)) poller.current?.now();
				return message;
			}
		},
		[dispatch, save],
	);

	// act, one action per item at a time. Answers null when the item already has one in flight.
	const actOnce = async (i: Item, a: Action): Promise<Item | string | null> => {
		if (acting.current.has(i.id)) return null;
		const flight = (type: Action["type"] | null) => {
			const next = new Map(acting.current);
			if (type) next.set(i.id, type);
			else next.delete(i.id);
			acting.current = next;
			setPending(next);
		};
		flight(a.type);
		setFailure(null);
		const result = await act(i, a);
		flight(null);
		return result;
	};

	const run = async (i: Item, a: Action, via: Via) => {
		const wasSelected = shown.current.sel.id === i.id;
		const result = await actOnce(i, a);
		if (result === null) return;
		const inReader = wasSelected && shown.current.sel.id === i.id;
		if (typeof result === "string") {
			if (inReader && (!narrow() || reading)) setFailure({ id: i.id, message: result });
			else showToast({ text: result, tone: "error", undo: null, hint: null });
			return;
		}
		// A send reports back once Slack has answered.
		if (a.type === "send") return;
		const back = undoFor(i, a, result);
		showToast({
			text: doneMessage(result, a, Date.now()),
			tone: "done",
			undo: back && { item: result, ...back, restoreSelection: inReader },
			hint: via === "pointer" && inReader && a.type !== "repeat" && a.type !== "restore" && a.type !== "delete_routine" ? capFor(a.type) : null,
		});
	};

	const undo = async () => {
		if (!toast?.undo) return;
		const { item, action, restoreSelection } = toast.undo;
		const current = shown.current.sel.id;
		closeToast();
		const result = await actOnce(item, action);
		if (result === null) return;
		if (typeof result === "string") {
			showToast({ text: result, tone: "error", undo: null, hint: null });
			return;
		}
		if (!restoreSelection || current !== shown.current.sel.id) return;
		focusTarget.current = "selection";
		setTab(tabOf(result));
		setSelection({ id: result.id, index: 0 });
	};

	// Resolves to whether the server took the todo. It lands in 未対応, so that tab opens to show it.
	const addTodo = async (title: string, repeat: boolean): Promise<boolean> => {
		try {
			const { todo } = await api.addTodo(title, repeat);
			dispatch({ type: "changed", seq: ++seq.current, item: manualItem(todo) });
			if (tab !== "todo") openTab("todo");
			setAnnouncement(`ToDoを追加しました: ${todo.title}`);
			return true;
		} catch (err) {
			const message = `ToDoを追加できませんでした。${errorText(err)}`;
			setAnnouncement(message);
			showToast({ text: message, tone: "error", undo: null, hint: null });
			return false;
		}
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
				focusTarget.current = "selection";
				return openTab(cmd.tab);
			case "edit": {
				const el = draftRef.current;
				if (!el || el.disabled) return;
				const edit = () => {
					el.focus();
					el.setSelectionRange(el.value.length, el.value.length);
				};
				if (narrow() && !reading) {
					setReading(true);
					requestAnimationFrame(edit);
				} else edit();
				return;
			}
			case "leave":
				if (narrow() && reading) return backToList();
				return focusCurrentRow();
			case "send": {
				if (t?.source !== "slack") return;
				const text = shownDraft(store.current, t);
				if (sendable(t, text)) void run(t, { type: "send", text }, via);
				return;
			}
			case "snooze":
				if (t && canAct(t, "snooze")) setOverlay({ type: "snooze", item: t, via });
				return;
			case "dismiss":
			case "reopen":
			case "delete":
				if (t && canAct(t, cmd.type)) void run(t, { type: cmd.type }, via);
				return;
			case "undo":
				return void undo();
			case "slack":
				if (t?.source === "slack") window.open(t.permalink, "_blank", "noopener,noreferrer");
				return;
			case "add":
				if (narrow() && reading) {
					setReading(false);
					requestAnimationFrame(() => addRef.current?.focus());
					return;
				}
				return addRef.current?.focus();
			case "help":
				return setOverlay({ type: "keys" });
		}
	};

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			// An open dialog owns the keyboard.
			if (overlay !== null || e.isComposing || e.keyCode === 229) return;
			const at = e.target instanceof Element ? e.target : null;
			if (e.key === "Escape" && narrow() && reading) return backToList();
			const listOnly = narrow() && !reading;
			const otherRow = at?.closest(".item-row:not(.selected)");
			const control = at?.closest("button:not(.row), a[href], summary") || (at?.closest(".row") && (listOnly || otherRow));
			const cmd = commandFor({
				key: e.key,
				mod: e.metaKey || e.ctrlKey,
				alt: e.altKey,
				shift: e.shiftKey,
				composing: e.isComposing,
				repeat: e.repeat,
				focus: at?.closest("textarea, input, select, [contenteditable]") ? "field" : control ? "control" : "none",
			});
			if (!cmd) return;
			e.preventDefault();
			if (otherRow && ["send", "snooze", "dismiss", "reopen", "delete", "slack", "edit"].includes(cmd.type)) return;
			// A hidden reader or focus on a different task must never send the selected draft.
			if (cmd.type === "send" && (listOnly || at?.closest(".add-todo"))) return;
			perform(cmd, "key");
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	const placeholder = inbox.items === null ? (loadError ?? "読み込み中…") : null;
	const me = inbox.status?.myUserId ?? null;
	const alert = loadError ?? syncFailure(inbox.status) ?? syncError;
	const draftError = inbox.status?.lastRun?.status === "ok" ? inbox.status.lastRun.error : null;
	const actions: RowActions = {
		pending,
		onSelect: (i) => {
			setSelection({ id: i.id, index: rows.indexOf(i) });
			setReading(true);
			if (narrow()) focusTarget.current = "selection";
		},
		onSnooze: (item) => setOverlay({ type: "snooze", item, via: "pointer" }),
		onComplete: (item) => void run(item, { type: "dismiss" }, "pointer"),
		onMenu: (item, at) => setOverlay({ type: "menu", item, at }),
	};

	return (
		<div
			className={`app${!selected ? " no-items" : reading ? " reading" : ""}`}
			onMouseDown={(e) => {
				// Keep the caret when operating another row. The dialog restores focus to it on close.
				if (e.button === 0 && document.activeElement === draftRef.current && e.target instanceof Element &&
					e.target.closest(".tick, .row-clock, .toast-undo")) e.preventDefault();
			}}
		>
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
					<h1 className="logo"><Hanamaru />宿題</h1>
					{inbox.status?.mode === "fake" && <span className="fake">テスト用データ</span>}
					<button
						className="icon-button"
						aria-label="キーボードショートカット"
						title="キーボードショートカット（?）"
						onClick={() => setOverlay({ type: "keys" })}
					>
						<IconKeys />
					</button>
				</header>
				<nav className="tabs" aria-label="宿題の状態">
					{TABS.map((t, i) => (
						<button
							key={t.id}
							className="tab"
							title={`${t.label}（${i + 1}）`}
							aria-current={tab === t.id ? "page" : undefined}
							onClick={() => openTab(t.id)}
						>
							{t.label}
							{counts && <span className="count">{counts[t.id]}</span>}
						</button>
					))}
				</nav>
				<AddTodo inputRef={addRef} cap={capFor("add")} onAdd={addTodo} />
				<ItemList
					key={tab}
					listRef={listRef}
					groups={groups}
					placeholder={placeholder}
					failed={loadError !== null}
					selectedId={selected?.id ?? null}
					now={now}
					tab={tab}
					me={me}
					actions={actions}
				/>
				<SyncFoot
					status={inbox.status}
					judging={judging}
					now={now}
					cleared={inbox.items ? clearedToday(inbox.items, now) : 0}
					failing={alert !== null}
					onSync={() => void sync()}
				/>
			</div>
			<main className="main" tabIndex={-1} ref={mainRef}>
				{selected?.source === "slack" ? (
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
						onBack={backToList}
						onCommand={(type: ReaderCommand) => perform({ type }, "pointer")}
					/>
				) : selected?.source === "manual" ? (
					<TodoReader
						key={selected.id}
						todo={selected}
						now={now}
						pending={pending.get(selected.id) ?? null}
						error={failure?.id === selected.id ? failure.message : null}
						position={{ index: sel.index, total: rows.length }}
						onMove={move}
						onBack={backToList}
						onCommand={(type: ReaderCommand) => perform({ type }, "pointer")}
						onMenu={(at) => actions.onMenu(selected, at)}
					/>
				) : placeholder !== null ? (
					<section className="reader empty">
						<p className={loadError ? "error" : "loading"}>{placeholder}</p>
					</section>
				) : (
					<Empty tab={tab} inbox={inbox} judging={judging} now={now} onSync={() => void sync()} />
				)}
			</main>
			{toast && <Toast toast={toast} onUndo={() => void undo()} onClose={closeToast} />}
			{overlay?.type === "keys" && <KeysDialog onClose={() => setOverlay(null)} />}
			{overlay?.type === "menu" && (
				<TodoMenu
					todo={overlay.item}
					at={overlay.at}
					deleteCap={capFor("delete")}
					onClose={() => setOverlay(null)}
					onPick={(type) => {
						setOverlay(null);
						void run(overlay.item, { type }, "pointer");
					}}
				/>
			)}
			{overlay?.type === "snooze" && (
				<SnoozeDialog
					subject={subject(overlay.item)}
					onClose={() => setOverlay(null)}
					onPick={(preset) => {
						setOverlay(null);
						void run(overlay.item, { type: "snooze", preset }, overlay.via);
					}}
				/>
			)}
		</div>
	);
}
