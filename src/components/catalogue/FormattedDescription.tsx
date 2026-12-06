import type { ReactNode } from "react";

// Plain-text field, with deliberately small Markdown support. React escapes
// all text. Never render admin-provided HTML or use dangerouslySetInnerHTML.
export function descriptionPlainText(input: string | null | undefined): string {
  if (!input) return "";
  return input
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/^\s*[-*] /gm, "")
    .replace(/\s*\n+\s*/g, " ")
    .trim();
}

function boldSpans(line: string): ReactNode[] {
  return line.split(/(\*\*[^*\n]+\*\*)/g).map((part, index) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
      <strong key={index} className="font-extrabold text-black">{part.slice(2, -2)}</strong>
    ) : part
  );
}

export function FormattedDescription({ text, compact = false }: { text: string; compact?: boolean }) {
  // Each nonempty line is a separate paragraph. A blank line is optional;
  // newlines entered in the editor always result in visible spacing.
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return (
    <div className={compact ? "min-w-0 max-w-full space-y-1 break-words [overflow-wrap:anywhere]" : "min-w-0 max-w-full space-y-3 break-words [overflow-wrap:anywhere]"}>
      {lines.map((line, index) => (
        line.startsWith("- ") || line.startsWith("* ") ? (
          <p key={index} className="min-w-0 max-w-full pl-4 before:content-['•'] before:mr-2">
            {boldSpans(line.slice(2))}
          </p>
        ) : <p key={index}>{boldSpans(line)}</p>
      ))}
    </div>
  );
}
