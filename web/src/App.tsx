import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DRAFT_EDITABLE, canApply } from "../../server/domain/ticket.ts";
import { api, type Status, type Ticket } from "./api.ts";
import { slackText } from "./slackText.ts";
import { clock, elapsed, overdue } from "./time.ts";

type Tab = "todo" | "snoozed" | "not_needed" | "done";

const TABS: { id: Tab; label: string; statuses: Ticket["status"][] }[] = [
	{ id: "todo", label: "未対応", statuses: ["drafting", "open", "sending"] },
	{ id: "snoozed", label: "スヌーズ中", statuses: ["snoozed"] },
	{ id: "not_needed", label: "不要に分類", statuses: ["not_needed"] },
	{ id: "done", label: "完了", statuses: ["sent", "dismissed", "auto_done"] },
];

type Group = { label: string; tickets: Ticket[] };

function groupsFor(tab: Tab, tickets: Ticket[]): Group[] {
	const statuses = TABS.find((t) => t.id === tab)!.statuses;
	const inTab = tickets.filter((t) => statuses.includes(t.status));
	if (tab === "done") return [{ label: "", tickets: inTab.sort((a, b) => b.updatedAt - a.updatedAt) }];
	const oldestFirst = inTab.sort((a, b) => a.receivedAt - b.receivedAt);
	if (tab !== "todo" && tab !== "snoozed") return [{ label: "", tickets: oldestFirst }];
	return [
		{ label: "返信", tickets: oldestFirst.filter((t) => t.kind === "reply") },
		{ label: "確認・作業", tickets: oldestFirst.filter((t) => t.kind === "action") },
		{ label: "返信案を作成中", tickets: oldestFirst.filter((t) => t.kind === null) },
	].filter((g) => g.tickets.length > 0 || g.label !== "返信案を作成中");
}

const DONE_LABEL: Partial<Record<Ticket["status"], string>> = {
	sent: "送信済み",
	dismissed: "対応不要にした",
	auto_done: "Slackで返信済み",
};

const placeName = (t: Ticket) =>
	t.channelKind === "channel" ? `#${t.channelName}` : t.channelKind === "dm" ? "DM" : `グループDM（${t.channelName}）`;

function useNow(ms: number) {
	const [now, setNow] = useState(Date.now());
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), ms);
		return () => clearInterval(id);
	}, [ms]);
	return now;
}

export function App() {
	const [tickets, setTickets] = useState<Ticket[]>([]);
	const [status, setStatus] = useState<Status | null>(null);
	const [tab, setTab] = useState<Tab>("todo");
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const now = useNow(30_000);

	const refresh = useCallback(async () => {
		try {
			const [t, s] = await Promise.all([api.tickets(), api.status()]);
			setTickets(t);
			setStatus(s);
			setLoadError(null);
		} catch (err) {
			setLoadError(err instanceof Error ? err.message : String(err));
		}
	}, []);

	const busy = status?.running === true || tickets.some((t) => t.status === "sending" || t.status === "drafting");
	useEffect(() => {
		void refresh();
		const id = setInterval(refresh, busy ? 2000 : 15_000);
		return () => clearInterval(id);
	}, [refresh, busy]);

	const groups = useMemo(() => groupsFor(tab, tickets), [tab, tickets]);
	const visible = groups.flatMap((g) => g.tickets);
	const selected = visible.find((t) => t.id === selectedId) ?? visible[0] ?? null;

	const counts = useMemo(
		() => Object.fromEntries(TABS.map((t) => [t.id, tickets.filter((x) => t.statuses.includes(x.status)).length])),
		[tickets],
	);

	// After an action moves the ticket out of this tab, keep the cursor at the same place in the list.
	const act = async (fn: () => Promise<unknown>) => {
		const index = selected ? visible.indexOf(selected) : 0;
		await fn();
		const fresh = await api.tickets();
		setTickets(fresh);
		const next = groupsFor(tab, fresh).flatMap((g) => g.tickets);
		if (!next.some((t) => t.id === selected?.id)) setSelectedId(next[Math.min(index, next.length - 1)]?.id ?? null);
	};

	return (
		<div className="app">
			<Header status={status} now={now} loadError={loadError} onSync={() => api.sync().then(refresh)} />
			<nav className="tabs" aria-label="チケットの状態">
				{TABS.map((t) => (
					<button
						key={t.id}
						className="tab"
						aria-current={tab === t.id ? "page" : undefined}
						onClick={() => {
							setTab(t.id);
							setSelectedId(null);
						}}
					>
						{t.label}
						<span className="count">{counts[t.id]}</span>
					</button>
				))}
			</nav>
			<main className="panes">
				<TicketList
					groups={groups}
					selected={selected}
					now={now}
					tab={tab}
					me={status?.myUserId ?? null}
					onSelect={(t) => setSelectedId(t.id)}
				/>
				{selected ? (
					<Detail key={selected.id} ticket={selected} me={status?.myUserId ?? null} now={now} act={act} />
				) : (
					<section className="detail empty">
						<p>{tab === "todo" ? "未対応の宿題はありません。" : "ここに表示するチケットはありません。"}</p>
					</section>
				)}
			</main>
		</div>
	);
}

function Header(props: { status: Status | null; now: number; loadError: string | null; onSync: () => void }) {
	const { status, now, loadError } = props;
	const failing = (status?.consecutiveFailures ?? 0) > 0 || loadError !== null;
	return (
		<header className={failing ? "header failing" : "header"}>
			<h1 className="logo">宿題</h1>
			<div className="sync">
				{status?.mode === "fake" && <span className="fake">テスト用データ</span>}
				<span className="last-sync">
					{status?.lastSuccessAt
						? `最終同期 ${clock(status.lastSuccessAt, now)}（${elapsed(status.lastSuccessAt, now)}前）`
						: "まだ同期していません"}
				</span>
				<button className="secondary" onClick={props.onSync} disabled={status?.running}>
					{status?.running ? "同期中…" : "今すぐ同期"}
				</button>
			</div>
			{failing && (
				<p className="sync-error" role="alert">
					{loadError
						? `サーバーに接続できません: ${loadError}`
						: `${status!.consecutiveFailures === 1 ? "直近の同期に失敗しました" : `同期に${status!.consecutiveFailures}回続けて失敗しています`}。エラー: ${status!.lastRun?.error ?? "不明"}`}
				</p>
			)}
		</header>
	);
}

function TicketList(props: {
	groups: Group[];
	selected: Ticket | null;
	now: number;
	tab: Tab;
	me: string | null;
	onSelect: (t: Ticket) => void;
}) {
	return (
		<section className="list" aria-label="チケット一覧">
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
									aria-current={props.selected?.id === t.id ? "true" : undefined}
									onClick={() => props.onSelect(t)}
								>
									<span className="row-head">
										<span className="author">{t.authorName}</span>
										<span className="place">{placeName(t)}</span>
										{props.tab === "done" ? (
											<span className="done-label">{DONE_LABEL[t.status]}</span>
										) : (
											<Mark from={t.receivedAt} now={props.now} />
										)}
									</span>
									<span className="row-summary">
										{t.summary ?? slackText(t.context.find((m) => m.ts === t.triggerTs)?.text ?? "", props.me)}
									</span>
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
	me: string | null;
	now: number;
	act: (fn: () => Promise<unknown>) => Promise<void>;
}) {
	const { ticket: t, me, now, act } = props;
	const [text, setText] = useState(t.draft ?? "");
	const [saved, setSaved] = useState<"saved" | "dirty" | "error">("saved");
	const [error, setError] = useState<string | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [pending, setPending] = useState(false);
	const finished = t.status === "sent" || t.status === "dismissed" || t.status === "auto_done";
	const editable = !pending && DRAFT_EDITABLE.has(t.status);

	const save = (value: string) => {
		if (timer.current) clearTimeout(timer.current);
		return api.saveDraft(t.id, value).then(
			() => setSaved("saved"),
			() => setSaved("error"),
		);
	};

	const onChange = (value: string) => {
		setText(value);
		setSaved("dirty");
		if (timer.current) clearTimeout(timer.current);
		timer.current = setTimeout(() => void save(value), 800);
	};

	// One request at a time, so a double click never reaches the server twice.
	const run = (fn: () => Promise<unknown>) => {
		if (pending) return;
		setPending(true);
		setError(null);
		if (timer.current) clearTimeout(timer.current);
		act(fn)
			.catch((err) => setError(err instanceof Error ? err.message : String(err)))
			.finally(() => setPending(false));
	};

	return (
		<section className="detail" aria-label="チケットの詳細">
			<div className="detail-head">
				<p className="meta">
					<span>{placeName(t)}</span>
					<span>{t.authorName}</span>
					<span>{clock(t.receivedAt, now)}に受信</span>
					{!finished && <Mark from={t.receivedAt} now={now} />}
				</p>
				<a className="open-slack" href={t.permalink} target="_blank" rel="noreferrer">
					Slackで開く
				</a>
			</div>
			<h2 className="summary">{t.summary ?? "返信案を作成しています…"}</h2>

			<ol className="thread" aria-label="スレッド">
				{t.context.map((m) => (
					<li key={m.ts} className={m.ts === t.triggerTs ? "msg trigger" : m.userId === me ? "msg mine" : "msg"}>
						<span className="msg-head">
							<span className="msg-author">{m.userId === me ? "自分" : m.userName || m.userId}</span>
							<time>{clock(Number(m.ts.split(".")[0]) * 1000, now)}</time>
						</span>
						<span className="msg-text">
							{m.ts === t.triggerTs ? <mark>{slackText(m.text, me)}</mark> : slackText(m.text, me)}
						</span>
					</li>
				))}
			</ol>

			{finished ? (
				<DoneNote ticket={t} />
			) : (
				<div className="compose">
					<label htmlFor="draft" className="compose-label">
						返信案
						<span className="save-state">
							{saved === "dirty" ? "編集中" : saved === "error" ? "保存できませんでした" : ""}
						</span>
					</label>
					<textarea
						id="draft"
						value={text}
						onChange={(e) => onChange(e.target.value)}
						onBlur={() => saved === "dirty" && void save(text)}
						disabled={!editable}
						rows={Math.min(12, Math.max(4, text.split("\n").length + 1))}
						placeholder={t.status === "drafting" ? "返信案を作成しています…" : "返信を書く"}
					/>
					{t.lastError && <p className="error">送信できませんでした: {t.lastError}</p>}
					{error && <p className="error">操作できませんでした: {error}</p>}
					<div className="actions">
						{canApply(t.status, "send_started") && (
							<button
								className="primary"
								disabled={pending || text.trim() === ""}
								onClick={() => run(() => api.send(t.id, text))}
							>
								送信
							</button>
						)}
						{t.status === "sending" && (
							<button className="primary" disabled>
								送信中…
							</button>
						)}
						{canApply(t.status, "reopen") && (
							<button className="secondary" disabled={pending} onClick={() => run(() => api.reopen(t.id))}>
								未対応に戻す
							</button>
						)}
						{canApply(t.status, "snooze") && (
							<>
								<button className="secondary" disabled={pending} onClick={() => run(() => api.snooze(t.id, "3h"))}>
									スヌーズ 3時間
								</button>
								<button className="secondary" disabled={pending} onClick={() => run(() => api.snooze(t.id, "tomorrow_morning"))}>
									スヌーズ 明日朝
								</button>
							</>
						)}
						{canApply(t.status, "dismiss") && (
							<button className="quiet" disabled={pending} onClick={() => run(() => api.dismiss(t.id))}>
								対応不要
							</button>
						)}
					</div>
				</div>
			)}
		</section>
	);
}

function DoneNote({ ticket: t }: { ticket: Ticket }) {
	if (t.status === "auto_done") return <p className="done-note">Slackで返信済みのため完了にしました。</p>;
	if (t.status === "dismissed") return <p className="done-note">対応不要にしました。</p>;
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
