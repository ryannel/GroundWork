import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  delayMs?: number;
}

interface Pos {
  top: number;
  left: number;
  placement: "top" | "bottom";
}

/**
 * Lightweight portal tooltip that never clips inside overflow:hidden drawers or scroll rails.
 */
export function Tooltip({ content, children, delayMs = 90 }: TooltipProps) {
  const triggerRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<Pos | null>(null);

  const updatePos = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const tipWidth = tipRef.current?.offsetWidth ?? 210;
    const tipHeight = tipRef.current?.offsetHeight ?? 44;
    const margin = 8;

    const placeBottom = rect.top < tipHeight + margin + 10;
    const top = placeBottom ? rect.bottom + 6 : rect.top - 6;

    const center = rect.left + rect.width / 2;
    const half = tipWidth / 2;
    const clampedLeft = Math.min(
      Math.max(center, margin + half),
      window.innerWidth - margin - half,
    );

    setPos({
      top,
      left: clampedLeft,
      placement: placeBottom ? "bottom" : "top",
    });
  }, []);

  const show = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    if (delayMs <= 0) {
      setOpen(true);
      return;
    }
    timerRef.current = window.setTimeout(() => {
      setOpen(true);
    }, delayMs);
  }, [delayMs]);

  const hide = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setOpen(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    updatePos();
    const raf = window.requestAnimationFrame(updatePos);
    const onScrollOrResize = () => setOpen(false);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open, updatePos]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <>
      <span
        ref={triggerRef}
        className="gw-tooltip-trigger"
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
      >
        {children}
      </span>
      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={tipRef}
            role="tooltip"
            className={`gw-tooltip gw-tooltip-${pos?.placement ?? "top"}`}
            style={
              pos
                ? { top: pos.top, left: pos.left, opacity: 1 }
                : { top: -9999, left: -9999, opacity: 0 }
            }
          >
            {content}
          </div>,
          document.body,
        )}
    </>
  );
}
