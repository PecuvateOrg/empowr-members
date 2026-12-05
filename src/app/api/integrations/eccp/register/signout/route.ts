import { cookies } from "next/headers";
import { callRegisterBackend } from "@/lib/eccp-register";
import { NextResponse } from "next/server";
import { ECCP_ORIGIN, ECCP_REGISTER_COOKIE, MEMBERS_REGISTER_ORIGIN, matchingOrigin } from "@/lib/eccp-register-rules";
export async function POST(request: Request) {
  if (!matchingOrigin(request, MEMBERS_REGISTER_ORIGIN)) return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  const token = (await cookies()).get(ECCP_REGISTER_COOKIE)?.value;
  if (token) await callRegisterBackend("revoke", token);
  const response = NextResponse.redirect(`${ECCP_ORIGIN}/my-shifts`, { status: 303, headers: { "Cache-Control": "no-store" } });
  response.cookies.set(ECCP_REGISTER_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
