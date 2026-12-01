import { type ReactNode, useEffect, useId, useRef } from "react";

const TABBABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not(:disabled)",
  "input:not(:disabled):not([type='hidden'])",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "summary",
  "[tabindex]:not([tabindex='-1']):not(:disabled)",
  "[contenteditable='true']",
].join(", ");

function tabbableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter((el) => {
    if (el.closest("[inert], [hidden], [aria-hidden='true']")) return false;
    if (el.tabIndex < 0) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return el.getClientRects().length > 0;
  });
}

export function FocusModal({
  title,
  countLabel,
  notice,
  filters,
  list,
  detail,
  footerLeft,
  footerRight,
  close,
  closeDisabled = false,
  stacked = false,
}: {
  title: string;
  countLabel?: string | undefined;
  notice?: ReactNode;
  filters?: ReactNode;
  list: ReactNode;
  detail?: ReactNode;
  footerLeft?: ReactNode;
  footerRight?: ReactNode;
  close: () => void;
  closeDisabled?: boolean;
  stacked?: boolean;
}) {
  const titleId = useId();
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.contains(document.activeElement)) {
      dialog.focus({ preventScroll: true });
    }
  }, []);

  useEffect(() => {
    const backdrop = backdropRef.current;
    if (!backdrop) return;
    let startedOnBackdrop = false;
    const onMouseDown = (event: MouseEvent) => {
      startedOnBackdrop = event.target === backdrop;
    };
    const onClick = (event: MouseEvent) => {
      if (startedOnBackdrop && event.target === backdrop && !closeDisabled) close();
      startedOnBackdrop = false;
    };
    backdrop.addEventListener("mousedown", onMouseDown);
    backdrop.addEventListener("click", onClick);
    return () => {
      backdrop.removeEventListener("mousedown", onMouseDown);
      backdrop.removeEventListener("click", onClick);
    };
  }, [close, closeDisabled]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        // Yield to a native modal dialog or an active side-panel dialog stacked above the Focus Modal.
        const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
        if (
          openDialogs.some((openDialog) => openDialog.matches(":modal") || openDialog.contains(document.activeElement))
        ) {
          return;
        }
        const dialog = dialogRef.current;
        if (!dialog) return;
        const tabbable = tabbableElements(dialog);
        const first = tabbable[0];
        const last = tabbable[tabbable.length - 1];
        if (!first || !last) {
          event.preventDefault();
          dialog.focus({ preventScroll: true });
          return;
        }
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (event.shiftKey) {
          if (!active || active === first || active === dialog || !dialog.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || active === dialog || !dialog.contains(active)) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (event.key !== "Escape" || event.defaultPrevented || closeDisabled || document.querySelector("dialog[open]")) {
        return;
      }
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [close, closeDisabled]);

  const splitClass = `home-focus-split${detail ? "" : " single"}${stacked ? " stacked" : ""}`;

  return (
    <div ref={backdropRef} className="home-focus-backdrop">
      <div
        ref={dialogRef}
        className="home-focus-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="home-focus-head">
          <div className="home-focus-title-wrap">
            <h2 id={titleId}>{title}</h2>
            {countLabel && <span className="home-count-pill">{countLabel}</span>}
          </div>
          <button
            type="button"
            className="home-focus-close"
            disabled={closeDisabled}
            aria-label="Close focus window"
            onClick={close}
          >
            Close <kbd className="home-kbd">Esc</kbd>
          </button>
        </header>
        {notice}
        {filters && <div className="home-focus-filters">{filters}</div>}
        <div className={splitClass}>
          <div className="home-focus-list">{list}</div>
          {detail && <div className="home-focus-detail">{detail}</div>}
        </div>
        {(footerLeft || footerRight) && (
          <footer className="home-focus-foot">
            <span>{footerLeft}</span>
            <span className="home-focus-foot-right">{footerRight}</span>
          </footer>
        )}
      </div>
    </div>
  );
}
