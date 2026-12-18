import { useCallback, useEffect, useRef, useState } from "react";
import { IconAlert, IconCheck, IconClose } from "./icons.tsx";
import { Kbd } from "./Kbd.tsx";

// undo carries whatever the caller needs to undo the action, next to the button's label.
export type ToastState<Undo extends { label: string } = { label: string }> = {
	key: number;
	text: string;
	tone: "done" | "error";
	undo: Undo | null;
	// The key that does what the pointer just did.
	hint: string | null;
};

const TOAST_MS = 7000;

// The toast on screen. A newer one replaces it, and each closes itself after TOAST_MS.
export function useToast<Undo extends { label: string }>() {
	const [toast, setToast] = useState<ToastState<Undo> | null>(null);
	const key = useRef(0);
	const show = useCallback((t: Omit<ToastState<Undo>, "key">) => setToast({ ...t, key: ++key.current }), []);
	useEffect(() => {
		if (!toast) return;
		const id = setTimeout(() => setToast((t) => (t?.key === toast.key ? null : t)), TOAST_MS);
		return () => clearTimeout(id);
	}, [toast]);
	const close = useCallback(() => setToast(null), []);
	return { toast, show, close };
}

export function Toast(props: { toast: ToastState; onUndo: () => void; onClose: () => void }) {
	const { toast } = props;
	return (
		<div className={`toast ${toast.tone}`} key={toast.key}>
			{toast.tone === "error" ? <IconAlert /> : <IconCheck />}
			<span className="toast-text">{toast.text}</span>
			{toast.hint && (
				<span className="toast-hint">
					次は <Kbd cap={toast.hint} /> でも
				</span>
			)}
			{toast.undo && (
				<button className="toast-undo" onClick={props.onUndo}>
					{toast.undo.label}
					<Kbd cap="Z" />
				</button>
			)}
			<button className="toast-close" aria-label="閉じる" onClick={props.onClose}>
				<IconClose />
			</button>
		</div>
	);
}
