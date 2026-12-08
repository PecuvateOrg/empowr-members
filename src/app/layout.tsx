import type { Metadata } from "next";
import { shopOrdersEnabled } from "@/lib/shop-orders-server";
import { Nunito } from "next/font/google";
import { Footer } from "@/components/Footer";
import PostHogProvider from "@/components/PostHogProvider";
import CookieConsentBanner from "@/components/CookieConsentBanner";
import { BottomNav, BottomNavSpacer } from "@/components/BottomNav";
import { INSTALL_CAPTURE_SCRIPT } from "@/lib/push-client";
import "./globals.css";


// Installable-app standard (2026-11-23): the service worker (public/sw.js) controls every page, so the
// offline page works everywhere. Registered in the page head, before React, so it never waits on hydration.
const SW_REGISTER = `if("serviceWorker"in navigator){navigator.serviceWorker.register("/sw.js",{updateViaCache:"none"}).catch(function(){})}`;

const nunito = Nunito({ subsets: ["latin"], variable: "--font-nunito" });

export const metadata: Metadata = {
  metadataBase: new URL("https://members.empowrcic.org"),
  // Launched publicly 2026-08-27 — the temporary `robots: { index: false }`
  // that sat here through the review period has been removed, so every route
  // now indexes normally. app/robots.ts allows the crawl of the public
  // catalogue; member and admin areas are disallowed there because they are
  // behind auth, not because they are secret.
  title: "Empowr Members",
  description:
    "Book sessions, manage your subscriptions, and access everything Empowr CIC offers — in one place.",
  manifest: "/site.webmanifest",
  // "./" resolves to each page's own URL (ARS R4).
  alternates: { canonical: "./" },
  icons: {
    icon: [
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon.ico" },
    ],
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    title: "Empowr Members",
    description:
      "Book sessions, manage your subscriptions, and access everything Empowr CIC offers — in one place.",
    url: "https://members.empowrcic.org",
    siteName: "Empowr Members",
    images: [{ url: "/og-image.png", width: 1200, height: 630 }],
    locale: "en_GB",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Empowr Members",
    description:
      "Book sessions, manage your subscriptions, and access everything Empowr CIC offers — in one place.",
    images: ["/og-image.png"],
  },
};

// Organization description: first sentence of the CNS Base Narrative
// (company/identity/overview.md). Social profiles: company/operations/links.md.
const JSON_LD = [
  {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "Empowr CIC",
    url: "https://empowrcic.org",
    description:
      "Empowr CIC is a movement working towards becoming a nationally recognised Health Activities Provider promoting lifelong wellbeing through experiential learning.",
    sameAs: [
      "https://www.linkedin.com/company/empowr-cic",
      "https://www.instagram.com/empowr.cic",
      "https://www.facebook.com/empowr.cic",
    ],
  },
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Empowr Members",
    url: "https://members.empowrcic.org",
    description:
      "Book Empowr CIC sessions, manage memberships and access everything Empowr offers in one place.",
  },
];

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en-GB" className={nunito.variable}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: SW_REGISTER }} />
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(JSON_LD) }} />
        {/* Catch the browser's install offer before React loads: see lib/install-event.ts. */}
        <script dangerouslySetInnerHTML={{ __html: INSTALL_CAPTURE_SCRIPT }} />
      </head>
      <body
        className={`flex min-h-screen flex-col bg-cream font-sans antialiased`}
      >
        <PostHogProvider>
          <div className="flex flex-1 flex-col">{children}</div>
          <Footer />
          {/* AFTER the footer, deliberately: the spacer has to be the
              last thing in the body or the footer sits under the fixed
              bar. Both render only on member-facing routes and only
              below 640px. */}
          <BottomNavSpacer />
          <CookieConsentBanner />
          <BottomNav shopOrders={shopOrdersEnabled()} />
        </PostHogProvider>
      </body>
    </html>
  );
}
