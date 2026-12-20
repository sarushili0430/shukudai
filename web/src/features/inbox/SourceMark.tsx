import type { ReactElement } from "react";
import { IconBubble, IconCheckbox } from "../../ui/icons.tsx";
import type { Source } from "./inbox.ts";

// Every source the list holds, and how it shows itself. Rows and the reader tell sources apart only here.
const SOURCES: Record<Source, { label: string; Icon: () => ReactElement }> = {
	slack: { label: "Slack", Icon: IconBubble },
	manual: { label: "ToDo", Icon: IconCheckbox },
};

// The source's icon. The label is printed beside it when labelled, else read out and shown on hover.
export function SourceMark({ source, labelled = false }: { source: Source; labelled?: boolean }) {
	const { label, Icon } = SOURCES[source];
	return (
		<span className={`source ${source}`} title={labelled ? undefined : label}>
			<Icon />
			<span className={labelled ? "source-label" : "sr-only"}>{label}</span>
		</span>
	);
}
