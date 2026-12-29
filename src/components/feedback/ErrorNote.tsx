import { AlertTriangle } from "lucide-react";

/** Error message in the brand kit's style: black words on soft red, with a red icon. */
export function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-soft px-4 py-3 text-sm font-semibold text-black">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
