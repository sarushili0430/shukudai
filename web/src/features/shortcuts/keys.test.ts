import { describe, expect, it } from "vitest";
import { TABS } from "../inbox/inbox.ts";
import { SHORTCUTS, capFor, commandFor, type Press } from "./keys.ts";

const press = (key: string, over: Partial<Press> = {}): Press => ({
	key,
	mod: false,
	alt: false,
	shift: false,
	composing: false,
	focus: "none",
	...over,
});

describe("commandFor", () => {
	it("moves with j/k and the arrows", () => {
		expect(commandFor(press("j"))).toEqual({ type: "move", step: 1 });
		expect(commandFor(press("ArrowDown"))).toEqual({ type: "move", step: 1 });
		expect(commandFor(press("k"))).toEqual({ type: "move", step: -1 });
		expect(commandFor(press("ArrowUp"))).toEqual({ type: "move", step: -1 });
	});

	it("leaves every single key to a text field", () => {
		for (const s of SHORTCUTS) {
			if (s.mod || s.when === "typing") continue;
			for (const key of s.keys) expect(commandFor(press(key, { focus: "field" })), key).toBeNull();
		}
	});

	it("sends with the modifier and Enter from anywhere, a text field included", () => {
		expect(commandFor(press("Enter", { mod: true, focus: "field" }))).toEqual({ type: "send" });
		expect(commandFor(press("Enter", { mod: true }))).toEqual({ type: "send" });
		expect(commandFor(press("Enter", { mod: true, focus: "control" }))).toEqual({ type: "send" });
	});

	it("never acts on a key that belongs to an IME conversion", () => {
		expect(commandFor(press("Enter", { mod: true, focus: "field", composing: true }))).toBeNull();
		expect(commandFor(press("Escape", { focus: "field", composing: true }))).toBeNull();
		expect(commandFor(press("e", { composing: true }))).toBeNull();
	});

	it("allows held navigation keys without repeating actions on the next item", () => {
		expect(commandFor(press("j", { repeat: true }))).toEqual({ type: "move", step: 1 });
		expect(commandFor(press("Enter", { mod: true, repeat: true }))).toBeNull();
		expect(commandFor(press("e", { repeat: true }))).toBeNull();
	});

	it("opens the draft with Enter or r, but lets Enter press a focused button", () => {
		expect(commandFor(press("Enter"))).toEqual({ type: "edit" });
		expect(commandFor(press("r", { focus: "control" }))).toEqual({ type: "edit" });
		expect(commandFor(press("Enter", { focus: "control" }))).toBeNull();
	});

	it("leaves the draft with Escape only while typing", () => {
		expect(commandFor(press("Escape", { focus: "field" }))).toEqual({ type: "leave" });
		expect(commandFor(press("Escape"))).toBeNull();
	});

	it("ignores browser and system chords", () => {
		expect(commandFor(press("r", { mod: true }))).toBeNull();
		expect(commandFor(press("e", { alt: true }))).toBeNull();
		expect(commandFor(press("E", { shift: true }))).toBeNull();
	});

	it("still works with Caps Lock on", () => {
		expect(commandFor(press("E"))).toEqual({ type: "dismiss" });
	});

	it("opens the sheet with ?, which needs Shift on most keyboards", () => {
		expect(commandFor(press("?", { shift: true }))).toEqual({ type: "help" });
	});

	it("goes to the ToDo field with c, from the list or a button but not while typing", () => {
		expect(commandFor(press("c"))).toEqual({ type: "add" });
		expect(commandFor(press("c", { focus: "control" }))).toEqual({ type: "add" });
		expect(commandFor(press("c", { focus: "field" }))).toBeNull();
		expect(commandFor(press("c", { mod: true }))).toBeNull();
	});

	it("gives each tab its number", () => {
		TABS.forEach((t, i) => expect(commandFor(press(String(i + 1)))).toEqual({ type: "tab", tab: t.id }));
	});
});

describe("the shortcut table", () => {
	it("binds each key to one command per modifier and focus", () => {
		const seen = new Set<string>();
		for (const s of SHORTCUTS) {
			for (const key of s.keys) {
				const id = `${s.mod ? "mod+" : ""}${key}/${s.when ?? "idle"}`;
				expect(seen.has(id), id).toBe(false);
				seen.add(id);
			}
		}
	});

	it("prints the letter, not the alternative, as a control's hint", () => {
		expect(capFor("edit")).toBe("R");
		expect(capFor("send")).toBe("⌘↵");
		expect(capFor("snooze")).toBe("H");
		expect(capFor("add")).toBe("C");
	});
});
