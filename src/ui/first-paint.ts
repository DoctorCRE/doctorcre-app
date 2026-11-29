(() => {
  const status = document.querySelector(".app-first-loading");
  const message = status?.getAttribute("data-failure");
  if (!status || !message) return;
  const startup = new AbortController();

  const finishFirstPaint = () => {
    startup.abort();
    window.removeEventListener("doctorcre-session-invalidated", finishFirstPaint);
    status.remove();
    document.documentElement.removeAttribute("data-first-paint");
  };

  const showFirstPaintFailure = () => {
    startup.abort();
    const reload = document.createElement("button");
    reload.type = "button";
    reload.textContent = "Reload page";
    reload.onclick = () => location.reload();
    status.replaceChildren(`${message} `, reload);
  };

  document.addEventListener("doctorcre:page-painted", finishFirstPaint, { signal: startup.signal });
  window.addEventListener("doctorcre-session-invalidated", finishFirstPaint, { once: true });
  window.addEventListener("unhandledrejection", showFirstPaintFailure, { signal: startup.signal });
  window.addEventListener(
    "error",
    (event: Event) => {
      if (event instanceof ErrorEvent || event.target instanceof HTMLScriptElement) showFirstPaintFailure();
    },
    { capture: true, signal: startup.signal },
  );
})();
