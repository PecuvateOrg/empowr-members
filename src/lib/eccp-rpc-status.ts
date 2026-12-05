// Coach register RPC errors: a refusal from the database rules is 409; anything else is a
// real fault, logged by code only (never the body) and answered 500.
const REFUSALS = ["mem_eccp_invalid", "mem_eccp_target_mismatch", "mem_eccp_source_unavailable", "mem_course_checkin_invalid"];
export function eccpRpcStatus(error: { message?: string; code?: string }, where: string): 409 | 500 {
  if (REFUSALS.some((code) => error.message?.includes(code))) return 409;
  console.error(`${where} coach check-in failed`, error.code);
  return 500;
}
