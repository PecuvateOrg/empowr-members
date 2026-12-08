import type { MetadataRoute } from "next";
import { listOfferings } from "@/lib/catalogue";

const SITE_URL = "https://members.empowrcic.org";

// Public catalogue only: the same pages robots.ts leaves crawlable.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const offerings = await listOfferings({});
  return [
    { url: SITE_URL, changeFrequency: "weekly", priority: 1 },
    { url: `${SITE_URL}/sessions`, changeFrequency: "daily", priority: 0.9 },
    ...offerings.map((o) => ({ url: `${SITE_URL}/sessions/${o.slug}`, changeFrequency: "weekly" as const, priority: 0.8 })),
    { url: `${SITE_URL}/contact`, changeFrequency: "yearly", priority: 0.4 },
  ];
}
