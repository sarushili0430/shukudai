import { createApp } from "./app.ts";
import { createFakeRunner, type FakeControls, type FakeMessage, type FakeSlack } from "./claude/fake.ts";
import { openDb } from "./db.ts";
import { createSyncer } from "./features/sync/sync.ts";
import { ticketsWithStatus } from "./features/tickets/store.ts";
import { TICKET_STATUSES, type Ticket } from "./features/tickets/ticket.ts";
import { parseChannelId, parseSlackTs, parseUserId, type SlackTs } from "./slack.ts";

export const ME = parseUserId("UME");
const ALICE = parseUserId("UALICE");
const DEV = parseChannelId("CDEV");
export const DM_ALICE = parseChannelId("DALICE");

export const MINUTE = 60_000;

export function harness(controls: Partial<FakeControls> = {}) {
	let clock = Date.UTC(2026, 11, 18, 3, 0, 0);
	const now = () => clock;
	const db = openDb(":memory:");
	const slack: FakeSlack = {
		me: ME,
		myName: "自分",
		channels: [
			{ id: DEV, name: "dev", kind: "channel" },
			{ id: DM_ALICE, name: "alice", kind: "dm" },
		],
		messages: [],
	};
	const runner = createFakeRunner(slack, controls, now);
	let seq = 0;

	const say = (m: Partial<FakeMessage> & { text: string; minutesAgo: number }): FakeMessage => {
		const sec = Math.floor((clock - m.minutesAgo * MINUTE) / 1000);
		const message: FakeMessage = {
			ts: parseSlackTs(`${sec}.${String(++seq).padStart(6, "0")}`),
			channelId: DEV,
			threadTs: null,
			userId: ALICE,
			userName: "alice",
			isBot: false,
			mentionsMe: true,
			...m,
		};
		slack.messages.push(message);
		return message;
	};

	const reply = (to: { channelId: FakeMessage["channelId"]; threadTs: SlackTs | null }, text = "返信しました") =>
		runner.append({ channelId: to.channelId, threadTs: to.threadTs, userId: ME, userName: "自分", text, isBot: false });

	const all = (): Ticket[] => ticketsWithStatus(db, TICKET_STATUSES);

	return {
		db,
		runner,
		slack,
		deps: { db, runner, now, syncTimeoutMs: 60 * MINUTE, researchPerSync: 3 },
		now,
		advance: (ms: number) => {
			clock += ms;
		},
		say,
		reply,
		all,
	};
}

type SearchRow = { ts: string; userId?: string; text?: string; channel?: string; participants?: string; thread?: string; bot?: boolean };

// What the Slack search tool returns through the PostToolUse hook, in the format measured on 2026-12-23.
export function searchOutput(rows: SearchRow[], cursor: string | null = null) {
	const result = ({ ts, userId = "UALICE", text = "", channel = "#dev (ID: CDEV)", participants, thread, bot }: SearchRow, i: number) =>
		[
			`### Result ${i + 1} of ${rows.length}`,
			`Channel: ${channel}`,
			...(participants ? [`Participants: ${participants}`] : []),
			`From: alice (Alice A) <alice@example.com> (ID: ${userId}) ${bot ? " [BOT]" : ""}`,
			"Time: 2026-12-21 16:05:51 JST",
			`Message_ts: ${ts}`,
			`Permalink: [link](https://x.slack.com/archives/CDEV/p${ts.replace(".", "")}${thread ? `?thread_ts=${thread}&cid=CDEV` : ""})`,
			"Text: ",
			typed(text),
			"\n---\n\n",
		].join("\n");
	const found = rows.length > 0 ? `## Messages (${rows.length} results)\n${rows.map(result).join("")}` : "No results found.\n";
	return toolOutput({
		results: `# Search Results for: \n\n${found}`,
		pagination_info: cursor ? `For the next page of results use cursor \`${cursor}\`\n` : "End of results - No more pages available.\n",
	});
}

type ThreadRow = { ts: string; author?: string; text: string };

// What slack_read_thread returns: the parent, then a page of replies.
export function threadOutput(parent: ThreadRow, replies: ThreadRow[], cursor: string | null = null) {
	const message = ({ ts, author = "alice <alice@example.com> (UALICE)", text }: ThreadRow) =>
		`From: ${author}\nTime: 2026-12-22 15:50:37 JST\nMessage TS: ${ts}\n${typed(text)}\n`;
	const page = replies.map((r, i) => `--- Reply ${i + 1} of ${replies.length} ---\n${message(r)}`).join("\n");
	const rest = replies.length > 0 ? `=== THREAD REPLIES (${replies.length} of 99 replies) ===\n\n${page}` : "No thread messsages\n";
	return toolOutput({
		messages: `Channel: #dev (CDEV)\n\n=== THREAD PARENT MESSAGE ===\n${message(parent)}\n${rest}`,
		pagination_info: cursor
			? `There are more messages in this thread. To view the next page, use cursor: \`${cursor}\`\n`
			: "There are no more messages in this thread.\n",
	});
}

const toolOutput = (body: object) => [{ type: "text", text: JSON.stringify(body) }];
const typed = (text: string) => (text === "" ? "" : text.split("\n").map((l) => (l === "" ? ">" : `> ${l}`)).join("\n"));

// The HTTP app over a harness, and a POST to it with a JSON body, as the page sends one.
export function testApp(h: ReturnType<typeof harness>) {
	const app = createApp({
		...h.deps,
		syncer: createSyncer(h.deps),
		allowedHosts: ["localhost"],
		staticRoot: null,
		mode: "fake",
		intervalMs: 600_000,
	});
	const post = (path: string, json: unknown = {}) =>
		app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
	return { app, post };
}
