import type { ReactNode } from "react";

const icon = (children: ReactNode) => () => (
	<svg
		className="icon"
		viewBox="0 0 16 16"
		width="16"
		height="16"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.5"
		strokeLinecap="round"
		strokeLinejoin="round"
		aria-hidden="true"
	>
		{children}
	</svg>
);

export const IconUp = icon(<path d="m4 10 4-4 4 4" />);
export const IconDown = icon(<path d="m4 6 4 4 4-4" />);
export const IconBack = icon(<path d="M14 8H2.5M7 3.5 2.5 8 7 12.5" />);
export const IconArrow = icon(<path d="M2 8h11.5M9 3.5 13.5 8 9 12.5" />);
export const IconReply = icon(<path d="M6.5 3 2 7.2l4.5 4.2V8.6C10 8.6 12.6 10 14 13c-.2-5.6-2.8-7.7-7.5-7.7z" />);
export const IconReturn = icon(<path d="M2.5 3.5v4H6m-3.5 0a5.5 5.5 0 1 1 1.6 4.4" />);
export const IconSend = icon(<path d="M14.3 1.8 1.6 7.1l5.1 2.1 2.2 5.2zM6.7 9.2l7.6-7.4" />);
export const IconSpark = icon(<path d="M6.4 2.8C6 6.9 5.2 8 1.2 8.6c4 .6 4.8 1.7 5.2 5.8.6-4.1 1.4-5.2 5.4-5.8-4-.6-4.8-1.7-5.4-5.8ZM12 1v4.3M9.8 3.2h4.4" />);
export const IconKeys = icon(
	<>
		<rect x="1" y="3" width="14" height="10" rx="2" />
		<path d="M4 6h.1M6.6 6h.1M9.2 6h.1M11.8 6h.1M4 8.5h.1M6.6 8.5h.1M9.2 8.5h.1M11.8 8.5h.1M6 10.8h4" />
	</>,
);
export const IconOut = icon(<path d="M6 3.5H3.5v9h9V10M9 3.5h3.5V7M12.5 3.5 7 9" />);
export const IconSync = icon(<path d="M13 8a5 5 0 0 1-8.9 3.1M3 8a5 5 0 0 1 8.9-3.1M12.5 2v3h-3M3.5 14v-3h3" />);
export const IconClock = icon(
	<>
		<circle cx="8" cy="8" r="5.5" />
		<path d="M8 5v3.2l2 1.3" />
	</>,
);
export const IconCheck = icon(<path d="m3.5 8.5 3 3 6-7" />);
export const IconClose = icon(<path d="m4 4 8 8M12 4l-8 8" />);
export const IconTrash = icon(<path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.6 8.5h6.8l.6-8.5M6.7 7v3.5M9.3 7v3.5" />);
export const IconRepeat = icon(<path d="M11 1.5 13.5 4 11 6.5M13.5 4h-8a3 3 0 0 0-3 3v.5M5 14.5 2.5 12 5 9.5M2.5 12h8a3 3 0 0 0 3-3v-.5" />);
export const IconPlus = icon(<path d="M8 3.5v9M3.5 8h9" />);
export const IconPencil = icon(<path d="M10.5 3 13 5.5 5.5 13H3v-2.5zM9 4.5 11.5 7" />);
export const IconAlert = icon(
	<>
		<path d="M8 2.5 14 13H2z" />
		<path d="M8 6.5v3M8 11.3v.2" />
	</>,
);
export const IconBubble = icon(
	<path d="M4 3h8a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 12 11H7.5L5 13.5V11H4a1.5 1.5 0 0 1-1.5-1.5v-5A1.5 1.5 0 0 1 4 3z" />,
);
export const IconCheckbox = icon(
	<>
		<rect x="2.5" y="2.5" width="11" height="11" rx="2.5" />
		<path d="m5.5 8.2 1.8 1.8 3.2-3.8" />
	</>,
);

// 花丸: the spiral-and-petals mark a teacher draws on finished homework. One stroke, so it can be drawn in.
const HANAMARU = (() => {
	const at = (r: number, a: number) => `${(50 + r * Math.cos(a)).toFixed(1)} ${(50 + r * Math.sin(a)).toFixed(1)}`;
	const turns = 2.6;
	const steps = 96;
	const reach = 20;
	const start = -Math.PI / 2;
	const spiral = Array.from({ length: steps + 1 }, (_, i) => {
		const t = i / steps;
		return at(2 + t * (reach - 2), start + t * turns * 2 * Math.PI);
	});
	const petals = 6;
	const end = start + turns * 2 * Math.PI;
	const chord = 2 * reach * Math.sin(Math.PI / petals);
	const r = (chord * 0.57).toFixed(1);
	const loops = Array.from(
		{ length: petals },
		(_, i) => `A${r} ${r} 0 1 1 ${at(reach, end + ((i + 1) / petals) * 2 * Math.PI)}`,
	);
	return `M${spiral[0]} L${spiral.slice(1).join(" ")} ${loops.join(" ")}`;
})();

export const Hanamaru = () => (
	<svg className="hanamaru" viewBox="0 0 100 100" width="128" height="128" fill="none" aria-hidden="true">
		<path d={HANAMARU} pathLength={1} />
	</svg>
);
