export const MENTION_ME = "@自分";

// Slack mrkdwn tokens into plain readable text: mentions, channels, links, dates. Entities are decoded last
// so an escaped "&lt;" in the message never turns into a token.
export function slackText(text: string, me: string | null): string {
	return text
		.replace(/<@([A-Z0-9]+)(?:\|([^>]+))?>/g, (_, id: string, name?: string) => (id === me ? MENTION_ME : `@${name ?? id}`))
		.replace(/<!(channel|here|everyone)(?:\|[^>]*)?>/g, "@$1")
		.replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (_, label?: string) => label || "@グループ")
		.replace(/<!date\^[^|>]*\|([^>]*)>/g, "$1")
		.replace(/<#[A-Z0-9]+(?:\|([^>]*))?>/g, (_, name?: string) => `#${name || "チャンネル"}`)
		.replace(/<mailto:([^|>]+)(?:\|([^>]+))?>/g, (_, addr: string, label?: string) =>
			label && label !== addr ? `${label} (${addr})` : addr,
		)
		.replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
		.replace(/<(https?:[^>]+)>/g, "$1")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}
