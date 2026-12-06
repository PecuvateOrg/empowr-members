import Link from "next/link";
import type { ReactNode } from "react";
import { MapPin } from "lucide-react";
// Value imports come from lib/offering-types, never lib/catalogue: that
// module carries `import "server-only"`, and this card is rendered by
// the client-side filter UI on /sessions. A type-only import is erased
// at compile time and stays safe.
import type { CatalogueListingOffering } from "@/lib/catalogue";
import { TYPE_LABELS_SINGULAR } from "@/lib/offering-types";
import { formatAgeRange, formatPrice } from "@/lib/format";
import { descriptionPlainText } from "@/components/catalogue/FormattedDescription";

export function OfferingCard({ offering }: { offering: CatalogueListingOffering }) {
  return (
    <CatalogueCard
      href={`/sessions/${offering.slug}`}
      label={TYPE_LABELS_SINGULAR[offering.type]}
      title={offering.title}
      age={formatAgeRange(offering.age_min, offering.age_max)}
      description={offering.description ? descriptionPlainText(offering.description) : undefined}
      venue={offering.venues.length > 0 ? offering.venues.map((venue) => venue.name).join(" & ") : null}
      price={
        <>
          {formatPrice(offering.price_pence)}
          {offering.enrolment_scope === "per_run" && (
            <span className="text-sm font-bold text-mid"> / course</span>
          )}
        </>
      }
    />
  );
}

export function CatalogueCard({
  href,
  label,
  title,
  age,
  description,
  venue,
  price,
}: {
  href: string;
  label: string;
  title: string;
  age?: string;
  description?: string;
  venue?: string | null;
  price: ReactNode;
}) {
  return (
    <Link
      href={href}
      className="group flex flex-col rounded-2xl bg-card p-6 shadow-sm transition-shadow duration-200 hover:shadow-md"
    >
      <div className="flex items-start justify-between gap-3">
        <span className="rounded-full bg-blue-pale px-3 py-1 text-xs font-bold text-blue-dark">
          {label}
        </span>
        {age && (
          <span className="rounded-full bg-red-soft px-3 py-1 text-xs font-bold text-red-dark">
            {age}
          </span>
        )}
      </div>
      <h2 className="mt-3 text-xl font-extrabold text-black transition-colors group-hover:text-blue">
        {title}
      </h2>
      {description !== undefined && (
        <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-mid">
          {description}
        </p>
      )}
      <div className="mt-auto flex items-center justify-between gap-3 pt-4">
        {typeof venue === "string" && (
          <span className="flex min-w-0 items-start gap-1 text-sm font-semibold text-muted">
            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{venue}</span>
          </span>
        )}
        {venue === null && (
          <span className="text-sm font-semibold text-muted">
            Venue varies
          </span>
        )}
        <span className="ml-auto font-black text-blue">
          {price}
        </span>
      </div>
    </Link>
  );
}
