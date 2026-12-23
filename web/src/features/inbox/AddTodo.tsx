import { useState, type KeyboardEvent, type RefObject } from "react";
import { MAX_TITLE_LENGTH } from "../../../../server/features/todos/todo.ts";
import { IconArrow, IconPlus, IconRepeat } from "../../ui/icons.tsx";
import { Kbd } from "../../ui/Kbd.tsx";

// Enter adds the todo and empties the field for the next one. onAdd answers false when the server
// refused it, and the text comes back unless something new was typed meanwhile.
export function AddTodo(props: {
	inputRef: RefObject<HTMLInputElement | null>;
	cap: string;
	onAdd: (title: string, repeat: boolean) => Promise<boolean>;
}) {
	const [title, setTitle] = useState("");
	const [repeat, setRepeat] = useState(false);
	const add = () => {
		const text = title.trim();
		if (text === "") return;
		setTitle("");
		setRepeat(false);
		void props.onAdd(text, repeat).then((added) => {
			if (added || props.inputRef.current?.value) return;
			setTitle(text);
			setRepeat(repeat);
		});
	};
	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		// keyCode 229 is the Enter that confirms an IME conversion in Safari, where isComposing is already false.
		if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
		e.preventDefault();
		add();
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
			{title.trim() ? (
				<>
					<button
						className="repeat-todo"
						aria-pressed={repeat}
						title="平日は毎日、一覧に出します"
						onClick={() => {
							setRepeat(!repeat);
							props.inputRef.current?.focus();
						}}
					>
						<IconRepeat />
						毎日
					</button>
					<button className="submit-todo" aria-label="入力したToDoを追加" onClick={() => {
						add();
						props.inputRef.current?.focus();
					}}>
						<IconArrow />
					</button>
				</>
			) : <Kbd cap={props.cap} />}
		</div>
	);
}
