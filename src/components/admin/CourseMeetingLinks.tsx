import Link from "next/link";
import { formatDate } from "@/lib/format";

export function CourseMeetingLinks({ dates, selected }: { dates: string[]; selected: string }) {
  return (
    <nav aria-label="Course session dates" className="flex flex-wrap gap-2">
      {dates.map((date) => (
        <Link
          key={date}
          href={`?date=${date}`}
          aria-current={date === selected ? "page" : undefined}
          className={`rounded-lg border px-3 py-2 text-sm font-bold ${date === selected ? "border-blue bg-blue-pale text-blue-dark" : "border-line text-mid hover:bg-blue-pale"}`}
        >
          {formatDate(date)}
        </Link>
      ))}
    </nav>
  );
}
