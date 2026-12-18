import type { SyncHealth } from "../../server/api.ts";
import type { Ticket } from "../../server/domain/types.ts";

export type { Ticket };
export type Status = SyncHealth & { myUserId: string | null; mode: "real" | "fake"; intervalMs: number };
export type SnoozePreset = "3h" | "tomorrow_morning";

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
	const res = await fetch(path, {
		method,
		headers: body === undefined ? {} : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
	return (await res.json()) as T;
}

export const api = {
	tickets: () => call<{ tickets: Ticket[] }>("GET", "/api/tickets").then((r) => r.tickets),
	status: () => call<Status>("GET", "/api/status"),
	sync: () => call<{ started: boolean }>("POST", "/api/sync", {}),
	saveDraft: (id: string, draft: string) => call("PUT", `/api/tickets/${id}/draft`, { draft }),
	send: (id: string, text: string) => call("POST", `/api/tickets/${id}/send`, { text }),
	snooze: (id: string, preset: SnoozePreset) => call("POST", `/api/tickets/${id}/snooze`, { preset }),
	dismiss: (id: string) => call("POST", `/api/tickets/${id}/dismiss`, {}),
	reopen: (id: string) => call("POST", `/api/tickets/${id}/reopen`, {}),
};
