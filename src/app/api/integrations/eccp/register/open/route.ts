import { NextResponse } from "next/server";
import { openRegister } from "@/lib/eccp-register-open";
import { callRegisterBackend } from "@/lib/eccp-register";
import { ECCP_REGISTER_COOKIE, registerAccessEnabled } from "@/lib/eccp-register-rules";

export async function POST(request: Request) {
  const result = await openRegister(request, { enabled: registerAccessEnabled, exchange: code => callRegisterBackend("exchange", code) });
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  if (result.status !== 303) return NextResponse.json({ error: result.error }, { status: result.status, headers });
  const response = NextResponse.redirect(result.location, { status: 303, headers });
  response.cookies.set(ECCP_REGISTER_COOKIE, result.token, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: result.maxAge });
  return response;
}
