import type { Context } from "hono";
import type { z } from "zod";

// The :id route parameter, or null when the parser refuses it.
export function idParam<T>(c: Context, parse: (raw: string) => T): T | null {
	try {
		return parse(c.req.param("id") ?? "");
	} catch {
		return null;
	}
}

// The JSON body, or null when it is missing or does not fit the schema.
export async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
	const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
	return parsed.success ? parsed.data : null;
}
