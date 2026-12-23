import { useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

const STEP: Record<string, number> = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 };

// For a list of buttons in a dialog: the arrows, or j and k, move the focus around it.
export function stepFocus(e: KeyboardEvent<HTMLElement>) {
	const step = STEP[e.key];
	if (step === undefined) return;
	e.preventDefault();
	const options = [...e.currentTarget.querySelectorAll("button")];
	const at = options.indexOf(document.activeElement as HTMLButtonElement);
	options[(at + step + options.length) % options.length]?.focus();
}

// A native modal dialog: it traps the focus, and closing it hands the focus back to whatever opened it.
export function Modal(props: {
	label: string;
	className: string;
	style?: CSSProperties;
	onClose: () => void;
	children: ReactNode;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const dialog = ref.current!;
		dialog.showModal();
		return () => dialog.close();
	}, []);
	return (
		<dialog
			ref={ref}
			className={props.className}
			style={props.style}
			aria-label={props.label}
			onCancel={(e) => {
				e.preventDefault();
				props.onClose();
			}}
			onClick={(e) => e.target === ref.current && props.onClose()}
			onContextMenu={(e) => {
				e.preventDefault();
				if (e.target === ref.current) props.onClose();
			}}
		>
			{props.children}
		</dialog>
	);
}
