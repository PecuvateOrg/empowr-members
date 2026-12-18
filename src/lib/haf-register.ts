import "server-only";

/** Signed external register URLs are private runtime configuration, not public links. */
export function getHafRegisterUrlForOccurrence(occurrenceId: string): string | null {
  // The caller supplies the occurrence from an active, server-validated ECCP grant.
  const allowed = (process.env.MEMBERS_HAF_REGISTER_OCCURRENCE_IDS ?? "").split(",").map(id => id.trim());
  if (!occurrenceId || !allowed.includes(occurrenceId)) return null;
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

    return url.toString();
  } catch {
    // Never log the signed URL, including on malformed configuration.
    return null;
  }
}
