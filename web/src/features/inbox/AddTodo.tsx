import { useState, type KeyboardEvent, type RefObject } from "react";
import { MAX_TITLE_LENGTH } from "../../../../server/features/todos/todo.ts";
import { IconPlus } from "../../ui/icons.tsx";
import { Kbd } from "../../ui/Kbd.tsx";

// Enter adds the todo and empties the field for the next one. onAdd answers false when the server
// refused it, and the text comes back unless something new was typed meanwhile.
export function AddTodo(props: {
	inputRef: RefObject<HTMLInputElement | null>;
	cap: string;
	onAdd: (title: string) => Promise<boolean>;
}) {
	const [title, setTitle] = useState("");
	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		// keyCode 229 is the Enter that confirms an IME conversion in Safari, where isComposing is already false.
		if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
		// Kept from the page's shortcuts, so ⌘↵ here adds the todo rather than sending the reply on screen.
		e.preventDefault();
		e.stopPropagation();
		const text = title.trim();
		if (text === "") return;
		setTitle("");
		void props.onAdd(text).then((added) => {
			if (!added) setTitle((typed) => (typed === "" ? text : typed));
		});
	};
	return (
		<div className="add-todo">
			<IconPlus />
			<input
				ref={props.inputRef}
				value={title}
				onChange={(e) => setTitle(e.target.value)}
				onKeyDown={onKeyDown}
				maxLength={MAX_TITLE_LENGTH}
				enterKeyHint="done"
				placeholder="ToDoを追加"
				aria-label="ToDoを追加"
			/>
			<Kbd cap={props.cap} />
		</div>
	);
}
