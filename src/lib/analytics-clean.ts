// Hides record IDs in page addresses before an analytics event leaves the browser. The rules are in
// @pecuvate/analytics-engine; this file only says which of our IDs are public.
import { createCleaner } from "@pecuvate/analytics-engine";

export const { cleanText, cleanEvent } = createCleaner({
  // Catalogue pages, where the ID names a public session or plan, not a person's record.
  // Every other ID is hidden, so a new page is safe without being listed here.
  publicIdPaths: ["/book/run", "/book", "/membership"],
});
