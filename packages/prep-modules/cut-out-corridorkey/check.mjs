// Machine check for cut-out.corridorkey (ticket 806): verifies that CORRIDORKEY_DIR points to a user-installed
// CorridorKey 2.0 folder containing infer.py. Never downloads or copies anything.
import { CORRIDORKEY_ENV, inspectCorridorKeyDir } from "./corridorkey.mjs";

const result = inspectCorridorKeyDir(process.env[CORRIDORKEY_ENV]);
console.log(JSON.stringify(result.ok ? { ok: true } : { ok: false, detail: result.detail }));
