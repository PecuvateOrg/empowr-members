import "server-only";
import { getAuthedCheckinStaff } from "@/lib/admin";

/** Signed external register URLs are private runtime configuration, not public links. */
export async function getHafRegisterUrl(): Promise<string | null> {
  const configured = process.env.MEMBERS_HAF_REGISTER_URL?.trim();
  if (!configured) return null;

  try {
    const url = new URL(configured);
    if (
      url.origin !== "https://app.holidayactivities.com" ||
      url.username || url.password ||
      !/^\/app\/activities\/[^/]+\/register\/?$/.test(url.pathname) ||
      !url.searchParams.get("_slt") ||
      !url.searchParams.get("signature")
    ) return null;

    // Check explicitly here, not just in a layout: a signed URL is sensitive.
    if (!(await getAuthedCheckinStaff())) return null;
    return url.toString();
  } catch {
    // Never log the signed URL, including on malformed configuration.
    return null;
  }
}
