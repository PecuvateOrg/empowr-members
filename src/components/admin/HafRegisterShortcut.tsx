import { ClipboardList, ExternalLink } from "lucide-react";
import { getHafRegisterUrl } from "@/lib/haf-register";

export async function HafRegisterShortcut() {
  const url = await getHafRegisterUrl();
  if (!url) return null;

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex min-h-11 items-center gap-3 rounded-2xl border border-line bg-card px-5 py-4 font-extrabold text-black transition-colors hover:bg-blue-pale/40"
    >
      <ClipboardList className="h-5 w-5 shrink-0 text-blue" aria-hidden />
      <span className="flex-1">
        HAF Camp Register
        <span className="block text-sm font-semibold text-mid">
          Holiday Activities · opens in a new tab
        </span>
      </span>
      <ExternalLink className="h-4 w-4 shrink-0 text-blue" aria-hidden />
    </a>
  );
}
