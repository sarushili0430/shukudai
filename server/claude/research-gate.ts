import { appendFileSync, readFileSync } from "node:fs";
import { gate } from "./research-tools.ts";

const [allowedLog, callLog] = process.argv.slice(2) as [string, string];
const call = JSON.parse(readFileSync(0, "utf8")) as {
	hook_event_name?: unknown;
	tool_name?: unknown;
	tool_input?: unknown;
	tool_response?: unknown;
};
const name = typeof call.tool_name === "string" ? call.tool_name : "";
const decision = gate(name);
if (call.hook_event_name === "PostToolUse") {
	if (decision?.allow) {
		appendFileSync(callLog, `${JSON.stringify({ tool: name, input: call.tool_input ?? null, response: call.tool_response ?? null })}\n`);
	}
} else if (decision !== null) {
	if (decision.allow) appendFileSync(allowedLog, `${name}\n`);
	const reason = decision.allow ? `${decision.source} read tool` : decision.reason;
	process.stdout.write(
		JSON.stringify({
			hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision.allow ? "allow" : "deny", permissionDecisionReason: reason },
		}),
	);
}
