import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export type ThemePreference = "light" | "dark" | "system";

const STORAGE_KEY = "gw-theme";

function resolveTheme(pref: ThemePreference): "light" | "dark" {
  if (pref === "light" || pref === "dark") return pref;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyTheme(pref: ThemePreference): "light" | "dark" {
  const resolved = resolveTheme(pref);
  if (document.documentElement.dataset.theme && document.documentElement.dataset.theme !== resolved) {
    document.documentElement.classList.add("theme-switching");
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    void document.documentElement.offsetHeight;
    document.documentElement.classList.remove("theme-switching");
  } else {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  }
  return resolved;
}

export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === "light" || saved === "dark" || saved === "system") return saved;
    } catch {}
    return "system";
  });

  useEffect(() => {
    applyTheme(preference);
    try {
      localStorage.setItem(STORAGE_KEY, preference);
    } catch {}
  }, [preference]);

  useEffect(() => {
    if (preference !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [preference]);

  return { preference, setPreference };
}

/**
 * Compact single-button theme menu with explicit Light / Dark / System choices.
 */
export function ThemeToggle() {
  const { preference, setPreference } = useTheme();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const options: Array<{ id: ThemePreference; label: string; icon: React.ReactNode }> = [
    { id: "light", label: "Light", icon: <Sun size={13} /> },
    { id: "dark", label: "Dark", icon: <Moon size={13} /> },
    { id: "system", label: "System", icon: <Monitor size={13} /> },
  ];

  const current = options.find((o) => o.id === preference) ?? options[2]!;

  return (
    <div className="popover-anchor" ref={rootRef}>
      <button
        type="button"
        className={`theme-trigger ${open ? "active" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title={`Theme: ${current.label}`}
        aria-label={`Theme: ${current.label}`}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {current.icon}
      </button>
      {open && (
        <div className="gw-popover theme-menu" role="menu" aria-label="Theme options">
          {options.map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="menuitemradio"
              aria-checked={preference === opt.id}
              className={`gw-popover-item ${preference === opt.id ? "active" : ""}`}
              onClick={() => {
                setPreference(opt.id);
                setOpen(false);
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                {opt.icon}
                {opt.label}
              </span>
              {preference === opt.id && <Check size={12} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
