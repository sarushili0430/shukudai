import { slackParts } from "./slackText.ts";

// Local artwork only. A workspace name or a private document URL must never reach an icon service.
export const SERVICES = {
	slack: { name: "Slack", domains: ["slack.com"] },
	notion: { name: "Notion", domains: ["notion.so", "notion.site", "notion.com"] },
	github: { name: "GitHub", domains: ["github.com"] },
	linear: { name: "Linear", domains: ["linear.app"] },
	figma: { name: "Figma", domains: ["figma.com"] },
	drive: { name: "Google Drive", domains: ["drive.google.com", "docs.google.com"] },
	gmail: { name: "Gmail", domains: ["mail.google.com"] },
	calendar: { name: "Google Calendar", domains: ["calendar.google.com"] },
	asana: { name: "Asana", domains: ["asana.com"] },
};

export type Service = keyof typeof SERVICES;
const ids = Object.keys(SERVICES) as Service[];

// Match the actual host, including workspace subdomains, never a substring in a path or display label.
export function serviceFor(url: string) {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return;
	}
	if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return;
	const host = parsed.hostname.replace(/\.$/, "");
	return ids.find((id) => SERVICES[id].domains.some((d) => host === d || host.endsWith(`.${d}`)));
}

export function linkedServices(text: string): Service[] {
	const services = new Set<Service>();
	for (const { url } of slackParts(text, null)) {
		const service = url && serviceFor(url);
		if (service) services.add(service);
	}
	return [...services];
}

// Personal tasks can name a service explicitly even if there is no link, e.g. "[Notion] 議事録".
export function todoService(title: string): Service | undefined {
	const first = title.trimStart().toLowerCase();
	const prefix = ids.find((id) => {
		const name = SERVICES[id].name.toLowerCase();
		return (
			first.startsWith(`[${name}]`) ||
			first.startsWith(`【${name}】`) ||
			(first.startsWith(name) && /^(?:$|[\s:：のにでをへ])/.test(first.slice(name.length)))
		);
	});
	return prefix ?? linkedServices(title)[0];
}
