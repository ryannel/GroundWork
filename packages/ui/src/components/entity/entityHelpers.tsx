import type { ReactNode } from "react";

export function renderInlineBackticks(text: string): ReactNode {
  if (!text.includes("`")) return text;
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={idx} className="inline-code">
        {part.slice(1, -1)}
      </code>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

export function humanizeId(raw: string): string {
  const withoutPrefix = raw.replace(
    /^(service|app|module|store|cache|topic|message|schema|system|external|endpoint|handler|screen):/i,
    "",
  );
  const leaf = withoutPrefix.includes("/") ? withoutPrefix.split("/").pop()! : withoutPrefix;
  return (
    leaf
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[-_]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ") || raw
  );
}
