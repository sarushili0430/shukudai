// Slack mrkdwn tokens into plain readable text: <@U123> mentions, <!channel>, <url|label> links.
export function slackText(text: string, me: string | null): string {
	return text
		.replace(/<@([A-Z0-9]+)(?:\|([^>]+))?>/g, (_, id: string, name?: string) => (id === me ? "@自分" : `@${name ?? id}`))
		.replace(/<!(channel|here|everyone)>/g, "@$1")
		.replace(/<!subteam\^[A-Z0-9]+\|([^>]+)>/g, "$1")
		.replace(/<#[A-Z0-9]+\|([^>]*)>/g, "#$1")
		.replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
		.replace(/<(https?:[^>]+)>/g, "$1")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}
