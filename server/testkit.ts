import { createFakeRunner, type FakeControls, type FakeMessage, type FakeSlack } from "./claude/fake.ts";
import { openDb } from "./db.ts";
import { ticketsWithStatus } from "./features/tickets/store.ts";
import type { Ticket } from "./features/tickets/ticket.ts";
import { parseChannelId, parseSlackTs, parseUserId, type SlackTs } from "./slack.ts";

export const ME = parseUserId("UME");
export const ALICE = parseUserId("UALICE");
export const DEV = parseChannelId("CDEV");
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

	// A message `minutesAgo` before the current clock.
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

	const all = (): Ticket[] => ticketsWithStatus(db, ["drafting", "open", "snoozed", "not_needed", "sending", "sent", "dismissed", "auto_done"]);

	return {
		db,
		runner,
		slack,
		deps: { db, runner, now, syncTimeoutMs: 60 * MINUTE },
		now,
		advance: (ms: number) => {
			clock += ms;
		},
		say,
		reply,
		all,
	};
}
