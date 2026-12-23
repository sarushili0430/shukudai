import type { SyncHealth } from "../../server/features/sync/routes.ts";
import type { Ticket, TicketId } from "../../server/features/tickets/ticket.ts";
import type { Todo, TodoId } from "../../server/features/todos/todo.ts";
import type { SnoozePreset } from "../../server/snooze.ts";

export type { SnoozePreset, Ticket };
export type Status = SyncHealth & { myUserId: string | null; mode: "real" | "fake"; intervalMs: number };

// A failed request. status is null when the server could not be reached; code is the server's {"error": ...}.
class ApiError extends Error {
	readonly status: number | null;
	readonly code: string | null;
	constructor(status: number | null, code: string | null) {
		super(status === null ? "network error" : `${status} ${code ?? ""}`.trim());
		this.name = "ApiError";
		this.status = status;
		this.code = code;
	}
}

export const isConflict = (err: unknown) => err instanceof ApiError && err.status === 409;

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
	let res: Response;
	try {
		res = await fetch(path, {
			method,
			headers: body === undefined ? {} : { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	} catch {
		throw new ApiError(null, null);
	}
	if (!res.ok) {
		const payload: unknown = await res.json().catch(() => null);
		const code =
			typeof payload === "object" && payload !== null && "error" in payload && typeof payload.error === "string"
				? payload.error
				: null;
		throw new ApiError(res.status, code);
	}
	return (await res.json()) as T;
}

// Every write answers with the ticket or todo as the server now holds it.
type Changed = { ticket: Ticket };
type ChangedTodo = { todo: Todo };

export const api = {
	tickets: () => call<{ tickets: Ticket[] }>("GET", "/api/tickets").then((r) => r.tickets),
	status: () => call<Status>("GET", "/api/status"),
	sync: () => call<{ started: boolean }>("POST", "/api/sync", {}),
	saveDraft: (id: TicketId, draft: string) => call<Changed>("PUT", `/api/tickets/${id}/draft`, { draft }),
	send: (id: TicketId, text: string) => call<Changed>("POST", `/api/tickets/${id}/send`, { text }),
	snooze: (id: TicketId, preset: SnoozePreset) => call<Changed>("POST", `/api/tickets/${id}/snooze`, { preset }),
	dismiss: (id: TicketId) => call<Changed>("POST", `/api/tickets/${id}/dismiss`, {}),
	reopen: (id: TicketId) => call<Changed>("POST", `/api/tickets/${id}/reopen`, {}),
	todos: () => call<{ todos: Todo[] }>("GET", "/api/todos").then((r) => r.todos),
	addTodo: (title: string, repeat: boolean) => call<ChangedTodo>("POST", "/api/todos", { title, repeat }),
	snoozeTodo: (id: TodoId, preset: SnoozePreset) => call<ChangedTodo>("POST", `/api/todos/${id}/snooze`, { preset }),
	doneTodo: (id: TodoId) => call<ChangedTodo>("POST", `/api/todos/${id}/done`, {}),
	reopenTodo: (id: TodoId) => call<ChangedTodo>("POST", `/api/todos/${id}/reopen`, {}),
	repeatTodo: (id: TodoId) => call<ChangedTodo>("POST", `/api/todos/${id}/repeat`, {}),
	// The deletes answer with the todo as it was, so the toast can offer it back.
	deleteTodo: (id: TodoId) => call<ChangedTodo>("DELETE", `/api/todos/${id}`, {}),
	deleteRoutine: (id: TodoId) => call<ChangedTodo>("DELETE", `/api/todos/${id}/routine`, {}),
	restoreTodo: (id: TodoId) => call<ChangedTodo>("POST", `/api/todos/${id}/restore`, {}),
};

// The one place a failed request becomes words on the screen.
export function errorText(err: unknown): string {
	if (!(err instanceof ApiError)) return "予期しないエラーが起きました。";
	if (err.status === null) return "サーバーに接続できません。";
	if (err.code === "claimed") return "同じ会話に未対応のチケットがあります。そちらで返信してください。";
	if (err.status === 409) return "ほかの操作で状態が変わりました。最新の状態を表示しています。";
	return `サーバーでエラーが起きました（${err.status}）。`;
}
