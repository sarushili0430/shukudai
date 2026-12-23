import { TABS, type Tab } from "../inbox/inbox.ts";

export type Command =
	| { type: "move"; step: 1 | -1 }
	| { type: "tab"; tab: Tab }
	| { type: "edit" }
	| { type: "leave" }
	| { type: "send" }
	| { type: "snooze" }
	| { type: "dismiss" }
	| { type: "reopen" }
	| { type: "delete" }
	| { type: "undo" }
	| { type: "slack" }
	| { type: "add" }
	| { type: "help" };

// One key press, as the page sees it. focus is where the press landed: a text field, a button or link
// other than a list row, or anything else.
export type Press = {
	key: string;
	mod: boolean;
	alt: boolean;
	shift: boolean;
	composing: boolean;
	repeat?: boolean;
	focus: "field" | "control" | "none";
};

export type Shortcut = {
	group: "移動" | "宿題" | "タブ";
	// What the shortcut sheet and the inline hints show. "⌘" stands for the platform's modifier.
	caps: readonly string[];
	label: string;
	keys: readonly string[];
	mod?: true;
	// Most keys are letters, so they only work away from text fields.
	when?: "typing" | "always";
	command: Command;
};

// Every key the page answers to. The handler and the shortcut sheet both read this table.
export const SHORTCUTS: readonly Shortcut[] = [
	{ group: "移動", caps: ["J", "↓"], label: "次の宿題", keys: ["j", "ArrowDown"], command: { type: "move", step: 1 } },
	{ group: "移動", caps: ["K", "↑"], label: "前の宿題", keys: ["k", "ArrowUp"], command: { type: "move", step: -1 } },
	{ group: "移動", caps: ["↵", "R"], label: "返信案を編集する", keys: ["Enter", "r"], command: { type: "edit" } },
	{
		group: "移動",
		caps: ["esc"],
		label: "編集をやめて一覧に戻る",
		keys: ["Escape"],
		when: "typing",
		command: { type: "leave" },
	},
	{ group: "移動", caps: ["?"], label: "このキー一覧を開く", keys: ["?"], command: { type: "help" } },
	{
		group: "宿題",
		caps: ["⌘↵"],
		label: "返信案を送信する",
		keys: ["Enter"],
		mod: true,
		when: "always",
		command: { type: "send" },
	},
	{ group: "宿題", caps: ["H"], label: "スヌーズする", keys: ["h"], command: { type: "snooze" } },
	{ group: "宿題", caps: ["E"], label: "対応不要・完了にする", keys: ["e"], command: { type: "dismiss" } },
	{ group: "宿題", caps: ["U"], label: "未対応に戻す・スヌーズを解除する", keys: ["u"], command: { type: "reopen" } },
	{ group: "宿題", caps: ["⌫"], label: "ToDoを削除する", keys: ["Backspace", "Delete"], command: { type: "delete" } },
	{ group: "宿題", caps: ["Z"], label: "直前の操作を元に戻す", keys: ["z"], command: { type: "undo" } },
	{ group: "宿題", caps: ["O"], label: "Slackで開く", keys: ["o"], command: { type: "slack" } },
	{ group: "宿題", caps: ["C"], label: "ToDoを追加する", keys: ["c"], command: { type: "add" } },
	...TABS.map(
		(t, i): Shortcut => ({
			group: "タブ",
			caps: [String(i + 1)],
			label: t.label,
			keys: [String(i + 1)],
			command: { type: "tab", tab: t.id },
		}),
	),
];

const isLetter = (key: string) => key.length === 1 && key.toLowerCase() !== key.toUpperCase();

export function commandFor(p: Press): Command | null {
	// A key that confirms or cancels an IME conversion belongs to the IME.
	if (p.composing || p.alt) return null;
	// Caps Lock still types the shortcut. Shift with a letter does not.
	if (isLetter(p.key) && p.shift) return null;
	const key = isLetter(p.key) ? p.key.toLowerCase() : p.key;
	const typing = p.focus === "field";
	for (const s of SHORTCUTS) {
		if (!s.keys.includes(key) || (s.mod === true) !== p.mod) continue;
		if (s.when === "typing" ? !typing : s.when !== "always" && typing) continue;
		// Enter on a focused button or link presses it.
		if (key === "Enter" && !p.mod && p.focus === "control") continue;
		// Holding a key as the reader advances must never act on the next item.
		if (p.repeat && s.command.type !== "move") continue;
		return s.command;
	}
	return null;
}

type Hinted = Exclude<Command["type"], "move" | "tab">;

// The key cap to print next to a control that runs the command.
export function capFor(type: Hinted): string {
	const s = SHORTCUTS.find((x) => x.command.type === type);
	return s!.caps.at(-1)!;
}
