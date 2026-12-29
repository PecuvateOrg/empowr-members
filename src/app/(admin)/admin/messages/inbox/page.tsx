// Admin -> Messages -> Inbox: what members sent through the contact form and /feedback (newest first).
import type { Metadata } from "next";
import Link from "next/link";
import { formatInTimeZone } from "date-fns-tz";
import { Inbox } from "lucide-react";
import { TIMEZONE } from "@/lib/business-rules";
import { countUnreadContactMessages, listContactMessages, type ContactStatus } from "@/lib/contact-inbox";
import { KIND_LABEL, type MessageKind } from "@/lib/feedback-core";
import { MessagesTabs } from "@/components/admin/MessagesTabs";
import { StaffAlertsToggle } from "@/components/admin/StaffAlertsToggle";

export const metadata: Metadata = { title: "Inbox — Members Admin" };
export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<ContactStatus, string> = { open: "Open", replied: "Replied", closed: "Closed" };

const KINDS = Object.keys(KIND_LABEL) as MessageKind[];

export default async function AdminInboxPage({ searchParams }: { searchParams: Promise<{ kind?: string }> }) {
  const { kind: requested } = await searchParams;
  const kind = KINDS.find((k) => k === requested);
  const [messages, unread] = await Promise.all([listContactMessages(100, kind), countUnreadContactMessages()]);

  return (
    <main className="mx-auto max-w-4xl space-y-6 px-4 py-10 sm:px-6">
      <MessagesTabs active="inbox" unread={unread} />
      <div>
        <h1 className="text-3xl font-black tracking-tight text-black">Inbox</h1>
        <p className="mt-1 text-mid">
          Messages from the contact form and the in-app feedback page. Contact-form messages also go to the
          CRM. Reply here and it reaches the family in their account and by email.
        </p>
      </div>

      <StaffAlertsToggle />

      <nav aria-label="Filter by kind" className="flex flex-wrap gap-2">
        {[undefined, ...KINDS].map((k) => (
          <Link
            key={k ?? "all"}
            href={k ? `/admin/messages/inbox?kind=${k}` : "/admin/messages/inbox"}
            aria-current={k === kind ? "page" : undefined}
            className={`inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-bold ${
              k === kind ? "border-blue bg-blue text-white" : "border-line bg-card text-black hover:text-blue"
            }`}
          >
            {k ? KIND_LABEL[k] : "All"}
          </Link>
        ))}
      </nav>

      {messages.length === 0 ? (
        <div className="rounded-2xl border border-line bg-card p-8 text-center">
          <Inbox className="mx-auto h-8 w-8 text-blue" aria-hidden />
          <p className="mt-3 font-extrabold text-black">{kind ? "Nothing of this kind yet" : "No messages yet"}</p>
          <p className="mt-1 text-sm text-mid">When a member sends us a message, it appears here.</p>
        </div>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-card">
          {messages.map((m) => (
            <li key={m.id}>
              <Link href={`/admin/messages/inbox/${m.id}`} className="flex items-start justify-between gap-4 px-5 py-4 hover:bg-warm-white">
                <div className="min-w-0">
                  <p className={`truncate text-black ${m.read_at ? "font-semibold" : "font-black"}`}>
                    {!m.read_at && <span className="mr-2 inline-block h-2 w-2 rounded-full bg-blue align-middle" aria-label="Unread" />}
                    {m.name} · {m.topic}
                    {m.reply_wanted && <span className="ml-2 text-xs font-bold text-blue">Reply wanted</span>}
                  </p>
                  <p className="truncate text-sm text-mid">{m.body}</p>
                </div>
                <div className="shrink-0 text-right text-xs font-bold text-mid">
                  <p>{formatInTimeZone(m.created_at, TIMEZONE, "d MMM, h:mmaaa")}</p>
                  <p className={m.status === "open" ? "text-blue" : ""}>{STATUS_LABEL[m.status]}</p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
