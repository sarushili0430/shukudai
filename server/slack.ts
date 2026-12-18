declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };

export type SlackTs = Brand<string, "SlackTs">;
export type ChannelId = Brand<string, "ChannelId">;
export type UserId = Brand<string, "UserId">;

export const SLACK_TS_PATTERN = "^\\d+\\.\\d+$";
export const SLACK_ID_PATTERN = "^[A-Z0-9]+$";

const slackTsRe = new RegExp(SLACK_TS_PATTERN);
const slackIdRe = new RegExp(SLACK_ID_PATTERN);

export function brandChecked<T extends string>(re: RegExp, what: string, raw: string): T {
	if (!re.test(raw)) throw new Error(`invalid ${what}: ${JSON.stringify(raw)}`);
	return raw as T;
}

export const parseSlackTs = (raw: string) => brandChecked<SlackTs>(slackTsRe, "Slack ts", raw);
export const parseChannelId = (raw: string) => brandChecked<ChannelId>(slackIdRe, "channel id", raw);
export const parseUserId = (raw: string) => brandChecked<UserId>(slackIdRe, "user id", raw);

// Slack ts is "<unix seconds>.<micro seconds>". Compare as integers so "9.5" < "10.1".
function tsMicros(ts: SlackTs): bigint {
	const [sec = "0", frac = ""] = ts.split(".");
	return BigInt(sec) * 1_000_000n + BigInt(frac.padEnd(6, "0").slice(0, 6));
}

export const compareTs = (a: SlackTs, b: SlackTs): number => {
	const d = tsMicros(a) - tsMicros(b);
	return d < 0n ? -1 : d > 0n ? 1 : 0;
};

export const tsToMs = (ts: SlackTs): number => Number(tsMicros(ts) / 1000n);

export type SlackMessage = {
	ts: SlackTs;
	userId: UserId;
	userName: string;
	text: string;
	isBot: boolean;
};

export const CHANNEL_KINDS = ["channel", "dm", "group_dm"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
