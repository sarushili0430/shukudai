import { useLayoutEffect, useRef, type ReactNode } from "react";

// A native modal dialog: it traps the focus, and closing it hands the focus back to whatever opened it.
export function Modal(props: { label: string; className: string; onClose: () => void; children: ReactNode }) {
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
			aria-label={props.label}
			onCancel={(e) => {
				e.preventDefault();
				props.onClose();
			}}
			onClick={(e) => e.target === ref.current && props.onClose()}
		>
			{props.children}
		</dialog>
	);
}
