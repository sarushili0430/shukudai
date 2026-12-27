// How the draft step did, from what I did with its answers. Prints counts only, never message text.
import { loadConfig } from "../../config.ts";
import { openDb } from "../../db.ts";
import { draftReport } from "./draft-log.ts";

const config = loadConfig(process.env);
console.log(`db: ${config.dbPath}`);
console.log(draftReport(openDb(config.dbPath)));
