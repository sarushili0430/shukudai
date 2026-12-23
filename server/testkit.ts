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
	const network = { online: true };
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
		network,
		deps: { db, runner, online: async () => network.online, now, syncTimeoutMs: 60 * MINUTE, researchPerSync: 3 },
		now,
		advance: (ms: number) => {
			clock += ms;
		},
		say,
		reply,
		all,
	};
}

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
