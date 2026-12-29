import type { Metadata } from "next";
import Link from "next/link";
import { ContactForm } from "@/components/ContactForm";
import { feedbackHref } from "@/lib/feedback-core";

export const metadata: Metadata = { title: "Contact us — Empowr Members" };

export default function ContactPage() {
  return (
    <main className="mx-auto w-full max-w-2xl space-y-6 px-4 py-10">
      <div>
        <h1 className="text-3xl font-black">Contact us</h1>
        <p className="mt-1 text-mid">
          Questions about bookings, subscriptions, parties or your account — send us a message and
          we&apos;ll get back to you.
        </p>
        <p className="mt-2 text-mid">
          Signed in, and something on this website or app isn&apos;t working, or you have an idea for it?{" "}
          <Link href={feedbackHref("/contact")} className="font-bold text-blue underline">
            Tell us here
          </Link>
          .
        </p>
      </div>
      <ContactForm />
    </main>
  );
}
