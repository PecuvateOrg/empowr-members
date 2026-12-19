import type { Venue } from "@/lib/catalogue";

// schema.org Place for a session venue, so search and AI answers can tell
// where each session runs. The area is stated per venue, never as Empowr's
// own location (owner 2026-12-18: Empowr is not a one-area organisation).
// Same output as Empowr EELA's lib/venue-place.ts; Members already stores
// the address and postcode as separate fields, so nothing is parsed here.
//
// The local authority area is looked up from the postcode (postcodes.io,
// public, no key). A lookup failure only drops containedInPlace; it never
// fails a render, because the address alone is still correct.

const POSTCODE = /^([A-Z]{1,2}\d[\dA-Z]?) ?(\d[A-Z]{2})$/i;
const LOOKUP_REVALIDATE = 86400;

export function normalisePostcode(postcode: string | null): string | null {
  const m = postcode?.trim().match(POSTCODE);
  return m ? `${m[1]} ${m[2]}`.toUpperCase() : null;
}

// Postcode → local authority district ("Lewisham"), one bulk call per page.
export async function districts(postcodes: (string | null)[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = [...new Set(postcodes.map(normalisePostcode).filter((p): p is string => !!p))];
  if (!unique.length) return out;
  try {
    const res = await fetch("https://api.postcodes.io/postcodes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ postcodes: unique }),
      next: { revalidate: LOOKUP_REVALIDATE },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as {
      result: { query: string; result: { admin_district?: string } | null }[];
    };
    for (const r of body.result) {
      const d = r.result?.admin_district;
      if (d) out.set(r.query.toUpperCase(), d);
    }
  } catch (e) {
    console.warn(`venue-place: area lookup failed (${(e as Error).message}); address only`);
  }
  return out;
}

export function placeFor(venue: Venue, area: Map<string, string>) {
  const postcode = normalisePostcode(venue.postcode);
  // The address column may end with the town ("50 Turnham Road, London").
  const parts = (venue.address ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (postcode && parts.length && normalisePostcode(parts[parts.length - 1]) === postcode) parts.pop();
  const locality = parts.length > 1 && /^london$/i.test(parts[parts.length - 1]) ? parts.pop() : undefined;
  const district = postcode ? area.get(postcode) : undefined;
  return {
    "@type": "Place",
    name: venue.name,
    address: {
      "@type": "PostalAddress",
      ...(parts.length ? { streetAddress: parts.join(", ") } : {}),
      ...(locality ? { addressLocality: locality } : {}),
      ...(postcode ? { postalCode: postcode } : {}),
      addressCountry: "GB",
    },
    ...(district ? { containedInPlace: { "@type": "AdministrativeArea", name: district } } : {}),
  };
}
