import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, Note, Section, Table, Warning } from "@/components/guides/GuideKit";

export const metadata: Metadata = { title: "Using the admin — Members Admin" };

/**
 * Guide 4: one section per admin menu entry, in menu order (admin-nav.ts).
 * Checked against main on 2026-11-01.
 */
export default function AdminGuidePage() {
  return (
    <GuidePage
      backHref="/admin/guides"
      backLabel="Guides"
      title="Using the admin"
      intro="One section per item in the menu on the left (the burger menu on a phone)."
    >
      <Section title="Dashboard and Check in">
        <p>
          The <strong>Dashboard</strong> shows the next 7 days. Tap a session to open its register.{" "}
          <strong>Check in</strong> is the full-screen door view; everything about
          it is in{" "}
          <Link href="/admin/guides/check-in" className="font-bold text-blue underline">
            Checking people in
          </Link>
          .
        </p>
      </Section>

      <Section title="Offerings">
        <p>Lists every session, course, camp and event. Inactive ones are hidden from the public.</p>
        <Table
          head={["Field", "Notes"]}
          rows={[
            ["URL slug", "The web address. Don't change it on a live session: EELA links point at it."],
            ["Booking model", "Per date, or Per course (one payment covers every week)."],
            ["Min / Max age", "Enforced at booking, subscribing and walk-ins."],
            ["Price, Walk-in price, Early bird price", "In pence: 700 = £7. Leave walk-in blank to turn walk-ins off."],
            ["Cancellation policy", "Standard (48h cancel and refund window) or Non-refundable."],
            ["Members can move to another date", "The self-serve date move."],
            ["Active", "Untick to hide without deleting."],
          ]}
        />
        <Warning>
          The cancellation and move settings are the customer-facing policy.
          Changing them changes what customers are offered straight away. Check
          with the office first.
        </Warning>
        <Note>
          This admin is where prices, ages, dates, times and venues are changed.
          EELA shows a change within the hour and the chat assistant within
          minutes; there is nothing to update on EELA by hand.
        </Note>
        <h3>Dates</h3>
        <p>
          <strong>Add a date</strong> with start, end, venue, capacity and
          early-bird capacity (blank means none; early-bird places are part of the
          capacity). A date with no bookings can be removed. Once anyone has
          booked, use <strong>Cancel session</strong> instead.
        </p>
        <Note>
          Subscribers are added to a new date overnight. Until then they show
          under Recently subscribed, so a new date can briefly look emptier than
          it is.
        </Note>
        <h3>Course runs</h3>
        <p>
          For per-course offerings: a label (for example &ldquo;Sept 2026
          intake&rdquo;), dates, weekly times, price, capacity and venue.
        </p>
      </Section>

      <Section title="Cancelling a session (Empowr cancels)">
        <ol>
          <li>On the date, press <strong>Cancel session</strong> and optionally write a reason. It goes in the email.</li>
          <li>
            Choose one outcome for everyone: <strong>Refund everyone</strong> or{" "}
            <strong>Credit everyone</strong> (credit lasts 12 months).
          </li>
          <li>
            Everyone booked is emailed, subscribers included. Unpaid holds are
            released.
          </li>
        </ol>
        <Note>
          Credit is spent in the basket on any session or course, for anyone in
          the household, within 12 months. A refund suits someone who
          won&rsquo;t book again.
        </Note>
      </Section>

      <Section title="Venues">
        <p>Name, postcode, address and default capacity. A date uses the venue capacity unless it sets its own.</p>
      </Section>

      <Section title="Private bookings">
        <p>
          Lists parties and coaching by type and date, with any blocked times.
          Members book and pay online themselves.
        </p>
        <ul>
          <li>
            <strong>Record a booking paid before online booking</strong>: only for
            bookings agreed and paid before online booking opened. Find the host,
            choose type, Saturday, start and length, then the skaters (each needs
            a signed waiver). The host is emailed a confirmation.
          </li>
          <li>
            <strong>Prices</strong>: what checkout charges each type, in pounds:
            the price, equipment hire (coaching only; party places include
            equipment) and the minimum and maximum skaters. New bookings use a
            change straight away and EELA shows it within the hour. Bookings
            already paid keep their price; skaters added later pay the new one.
          </li>
          <li>
            <strong>Block a time</strong>: keeps a Saturday slot out of online
            booking, for example something in Empowr&rsquo;s calendar. The reason
            is never shown to customers.
          </li>
        </ul>
        <p>Guests, waivers and extra paid skaters on the day are in the check-in guide.</p>
      </Section>

      <Section title="Skate hire stock">
        <p>
          Set how many pairs of free hire skates Empowr owns in each UK size
          (3 to 10). Skate Jam pay-as-you-go bookers can choose a size until a
          date has booked them all; subscriptions and walk-ins don&rsquo;t reserve
          hire. The same pairs are used at every Skate Jam, so the count is per
          date, not a total for the season.
        </p>
        <p>
          Below the counts, the next four Skate Jams show how many of each size
          are booked. The register shows the same sizes so the team can prepare
          the pairs.
        </p>
        <Note>
          A size set to 0 is not offered. Lowering a count never cancels a
          booking that already has a pair.
        </Note>
        <Warning>
          A size shown in red as &ldquo;over&rdquo; has more bookings than pairs.
          This happens when a late payment restores a booking after its pair was
          rebooked. Find an extra pair or contact the member.
        </Warning>
      </Section>

      <Section title="Messages">
        <p>
          <strong>New message</strong> tells families about something they have
          booked, by email, in their account and as a phone alert.
        </p>
        <ul>
          <li>
            Who to message: <strong>One session</strong>,{" "}
            <strong>A whole offering</strong> (every upcoming date), or{" "}
            <strong>One member</strong>. Coaches can message one session from the
            door view, and those appear here too.
          </li>
          <li>
            Press <strong>Check who it reaches</strong> before sending. One
            message goes to each family, naming all their skaters.
          </li>
          <li>
            <strong>Urgent</strong> only adds &ldquo;URGENT:&rdquo; to the subject.
          </li>
          <li>
            It sends straight away and can&rsquo;t be undone. Open a sent message
            to see who received it.
          </li>
        </ul>
        <Note>
          Not for marketing. Anything to all members goes through Brevo.
        </Note>
        <h3>Inbox</h3>
        <p>
          Messages members send us, from <strong>Contact us</strong> and from <strong>Report a problem or idea</strong>.
          Filter by kind with the buttons at the top. Reply from the message itself.
        </p>
        <Table
          head={["Kind", "What happens"]}
          rows={[
            ["Contact form", "A copy also goes to the CRM. Staff phone alert."],
            ["Problem", "Emailed to the tech team and a staff phone alert straight away."],
            ["Idea", "Emailed to the tech team for a regular review. Phone alert only if they want a reply."],
          ]}
        />
        <p>
          <strong>Report a problem or idea</strong> is only for the website and app. Members are told to use{" "}
          <strong>Contact us</strong> for anything about a session.
        </p>
        <Note>
          Only promise an answer where it says <strong>Reply wanted</strong>. A message here never changes or cancels a
          booking. Injuries, safeguarding worries and complaints about a person are asked to go to a session leader or
          the enquiries address; if one arrives here anyway, pass it on the same way straight away.
        </Note>
      </Section>

      <Section title="AI tool activity (using Claude with Members)">
        <p>
          Staff can connect Claude to Members and ask it questions or have it draft messages. It signs in as you and
          can only do what your role allows: administrators get everything below, coaches get sessions, registers
          and messages for one session from today to 7 days ahead.
        </p>
        <h3>Connecting</h3>
        <p>
          Step-by-step for Claude, ChatGPT and Claude Code, with copy buttons, is on <strong>Connect AI</strong> in the
          menu. In short: in Claude, open <strong>Settings → Connectors → Add custom connector</strong>. Name it{" "}
          <strong>Empowr Members</strong> and use the URL <strong>https://members.empowrcic.org/api/mcp</strong>. A
          Members sign-in opens: sign in with your usual Members account and tap <strong>Allow</strong>. Start a new
          chat to see the tools. The email on your Claude account does not matter; your Members sign-in decides your
          access.
        </p>
        <Table
          head={["Ask it to", "Who", "Notes"]}
          rows={[
            ["List upcoming sessions", "Admin, coach", "With how many are booked."],
            ["Show a register", "Admin, coach", "Names, ages, waiver, how they leave, and whether medical notes and a usable emergency contact are on file."],
            ["Find a member", "Admin", "The same search as the credit and waiver screens."],
            ["Show sent messages", "Admin", "The same list as Messages."],
            ["Message families", "Admin, coach", "Same audiences as the Messages screen. Admins can also message a course, one family or a fixed group."],
            ["Show or change skate hire stock", "Admin", "Pairs owned per size and what is reserved. A change applies straight away, with no preview step."],
            ["Add or change a date", "Admin", "Times, venue, capacity, early-bird places. Applies straight away; families already booked are not told unless you ask Claude to message them."],
            ["Cancel a session", "Admin", "Preview first. Paid bookings get account credit or a card refund (up to £500 a session), subscribers their pro-rata credit, families are emailed. At most 3 an hour."],
            ["Private bookings", "Admin", "List bookings and blocks, check free slots, block or unblock a Saturday time. Recording an old pre-launch booking and door top-ups stay on the screen."],
            ["Finish a stuck refund", "Admin", "Only a refund already approved that did not complete. It never starts a new refund."],
            ["Show or issue credit", "Admin", "General, booking (cancels that booking) or old-platform credit, up to £200 each, at most 10 an hour."],
          ]}
        />
        <Warning>
          A message, credit or session cancellation is always previewed first: Claude shows the text, the sender name and how many families it reaches,
          and nothing is sent until you say yes. Read the preview before you agree. AI tools can send at most 5
          messages an hour per person, to at most 300 families at once; use the Messages screen for anything bigger.
        </Warning>
        <Note>
          Registers in Claude never include medical notes or phone numbers, because that information would leave
          Members. Open the register here for those.
        </Note>
        <p>
          <strong>AI tool activity</strong> in the menu lists every message and credit previewed and issued through an AI tool,
          with who did it. They also appear under Messages and Credit notes. Removing someone from the staff list
          stops their AI access too (once the site has rebuilt). To disconnect, remove the connector in Claude.
        </p>
      </Section>

      <Section title="Discount codes">
        <p>
          Open <strong>Discount codes</strong> to create a percentage discount or
          a fixed amount off each place. Choose <strong>All sessions</strong> or
          <strong> One session type</strong>; a session type includes every date.
          You can set an expiry or leave it open-ended.
        </p>
        <p>
          Members enter one code in their basket. Only eligible places receive
          the discount, including early bird tickets. Account credit is applied
          afterwards. Subscriptions and private bookings are excluded.
        </p>
        <p>
          <strong>Pause</strong> stops new uses; <strong>Activate</strong> makes an
          unexpired code available again. To change the amount or session type,
          pause the old code and create a new one. A payment already started
          keeps its agreed price until it completes or expires.
        </p>
      </Section>

      <Section title="Credit notes">
        <p>
          Find the member by name, skater name, email or phone. They need a
          Members account. Then choose what the credit is for:
        </p>
        <ul>
          <li><strong>General credit</strong>, for example instead of a refund.</li>
          <li><strong>Cancel a Members booking and credit it</strong>: the place is released, no card refund.</li>
          <li><strong>A booking made on the old platform</strong>: record the platform, reference, session and date.</li>
        </ul>
        <p>
          Tick both confirmations (you&rsquo;ve checked who they are and it
          hasn&rsquo;t already been refunded or credited; they agreed to credit),
          then <strong>Apply credit</strong>. Credit lasts 12 months and shows on
          their account straight away. A refund that failed can be retried here
          with <strong>Retry approved refund</strong>.
        </p>
        <Note>
          Members spend credit in their basket: <strong>Use my session
          credit</strong> is ticked for them, and they pay any difference by card.
          It can&rsquo;t be used on subscriptions or walk-ins.
        </Note>
      </Section>

      <Section title="Restore a lost booking">
        <p>
          For when a member paid but has no booking. You&rsquo;ll normally hear
          from a &ldquo;Payment taken, no booking&rdquo; alert email.
        </p>
        <ol>
          <li>Paste the <strong>Checkout reference</strong> (starts with cs_) from the alert email.</li>
          <li><strong>Restore this booking</strong>. The app checks with Stripe and emails the ticket. It never takes or refunds money.</li>
          <li>
            If the email did not send, tell the member yourself. If it says
            the session is over capacity, tell the door. If they have already
            booked again, don&rsquo;t restore: refund the duplicate in Stripe.
          </li>
        </ol>
        <p>Only admins can open this page.</p>
      </Section>

      <Section title="Account deletions">
        <p>
          A member&rsquo;s deletion request locks their account once they confirm
          it by email, and it is erased automatically 14 days later. Every step is
          also tracked in PecuvateCRM Escalations.
        </p>
        <ul>
          <li>
            <strong>ON HOLD</strong>: a Stripe dispute or a staff hold stopped it.
            It is never erased until you <strong>Release hold</strong>.
          </li>
          <li>
            <strong>Reverse — keep the account</strong> restores it and emails the
            member. Possible at any time before erasure.
          </li>
          <li>
            <strong>Staff hold</strong>: find a member and set a hold for a
            safeguarding concern or incident the system can&rsquo;t see.
          </li>
        </ul>
        <Warning>Erasure can&rsquo;t be undone once it has run.</Warning>
      </Section>

      <Section title="Waivers and Waiver archive">
        <ul>
          <li>
            <strong>Waivers</strong>: search a skater, parent name or email to see
            if they have signed, on Members or the waiver site. A waiver counts for
            one year. No match means treat them as not signed. It also shows
            waiver cover for each private booking&rsquo;s guests.
          </li>
          <li>
            <strong>Waiver archive</strong>: waivers of people removed from a
            household, kept for 3 years (or until a child turns 21) in case of a
            claim. Only search with a reason.
          </li>
        </ul>
        <Note>Every waiver search is recorded with your email.</Note>
      </Section>

      <Section title="Analytics">
        <p>
          Signups, session bookings to date (private bookings and subscriptions are
          not included), how far people get (signed up, added a skater, booked
          and paid), a weekly trend, subscriptions and satisfaction. &ldquo;Could not load the
          figures&rdquo; means the numbers failed to load, not that they are zero.
        </p>
        <p>
          <strong>Satisfaction</strong> comes from the five faces members are sometimes shown on My bookings and their
          account page: average, number of answers, share for each face, trend by month and the latest comments. A member
          is asked once their account is 14 days old and they have a booking, then not again for 90 days after answering,
          or 30 after closing it. Staff are never asked or counted.
        </p>
      </Section>
    </GuidePage>
  );
}
