import type { ReactNode } from "react";
import { IconRepeat, IconTrash } from "../../ui/icons.tsx";
import { Kbd } from "../../ui/Kbd.tsx";
import { Modal, stepFocus } from "../../ui/Modal.tsx";
import type { ManualItem } from "./inbox.ts";

export type Point = { x: number; y: number };
export type TodoMenuAction = "repeat" | "delete" | "delete_routine";

type Entry = { type: TodoMenuAction; label: string; icon: ReactNode };

// A finished todo of a routine may be from any day, so there deleting takes away the record, not today's.
export function todoMenu(t: ManualItem): Entry[] {
	const done = t.status === "done";
	const remove = (label: string): Entry => ({ type: "delete", label, icon: <IconTrash /> });
	if (t.routineId !== null) {
		return [
			remove(done ? "この記録を削除" : "今日の分を削除"),
			{ type: "delete_routine", label: "毎日やることごと削除", icon: <IconTrash /> },
		];
	}
	return [...(done ? [] : [{ type: "repeat", label: "毎日くり返す", icon: <IconRepeat /> } as const]), remove("削除")];
}

// Opens where the pointer is, and stays inside the window.
export function TodoMenu(props: {
	todo: ManualItem;
	at: Point;
	deleteCap: string;
	onPick: (type: TodoMenuAction) => void;
	onClose: () => void;
}) {
	const { todo, at } = props;
	const style = { left: `min(${at.x}px, 100vw - 252px)`, top: `min(${at.y}px, 100vh - 136px)` };
	return (
		<Modal label={`「${todo.title}」の操作`} className="todo-menu" style={style} onClose={props.onClose}>
			<p className="todo-menu-title">{todo.title}</p>
			<ul onKeyDown={stepFocus}>
				{todoMenu(todo).map((e) => (
					<li key={e.type}>
						<button className="option" onClick={() => props.onPick(e.type)}>
							{e.icon}
							<span>{e.label}</span>
							{e.type === "delete" && <Kbd cap={props.deleteCap} />}
						</button>
					</li>
				))}
			</ul>
		</Modal>
	);
}
