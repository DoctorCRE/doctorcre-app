import { type ReactNode, useEffect, useId, useRef } from "react";

export function FocusModal({
  title,
  countLabel,
  filters,
  list,
  detail,
  footerLeft,
  footerRight,
  close,
  closeDisabled = false,
}: {
  title: string;
  countLabel?: string | undefined;
  filters?: ReactNode;
  list: ReactNode;
  detail?: ReactNode;
  footerLeft?: ReactNode;
  footerRight?: ReactNode;
  close: () => void;
  closeDisabled?: boolean;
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
      if (event.key !== "Escape" || event.defaultPrevented || closeDisabled || document.querySelector("dialog[open]")) {
        return;
      }
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [close, closeDisabled]);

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
        {filters && <div className="home-focus-filters">{filters}</div>}
        <div className={detail ? "home-focus-split" : "home-focus-split single"}>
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
