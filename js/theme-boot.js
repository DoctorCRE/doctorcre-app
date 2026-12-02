// Runs in <head> before first paint: put the saved theme and Color Assist on <html>
// so css/tokens.css paints the right ground at once. js/shell.js keeps them current.
(() => {
  document.addEventListener("error", event => {
    if (!(event.target instanceof HTMLScriptElement) || !event.target.matches("script[data-page-entry]")) return;
    const loading = document.querySelector(".app-first-loading");
    if (!loading) return;
    const reload = document.createElement("button");
    reload.type = "button";
    reload.className = "btn";
    reload.textContent = "Reload";
    reload.addEventListener("click", () => location.reload());
    loading.replaceChildren("This page couldn’t load. ", reload);
    document.documentElement.setAttribute("data-first-paint", "");
  }, true);
  document.addEventListener("load", event => {
    const link = event.target;
    if (link instanceof HTMLLinkElement && link.matches('link[data-font-stylesheet="early"][rel="preload"][as="style"]')) {
      link.rel = "stylesheet";
    }
  }, true);
  if (location.pathname === "/search") {
    document.addEventListener("compositionstart", event => {
      if (event.target.id === "searchQuery") event.target.dataset.composing = "true";
    }, true);
    document.addEventListener("compositionend", event => {
      if (event.target.id === "searchQuery") delete event.target.dataset.composing;
    }, true);
  }
  const root = document.documentElement;
  let theme = "dark", assist = false;
  try {
    const saved = JSON.parse(localStorage.getItem("doctorcre.visual-preferences") || "{}");
    if (saved.theme === "light" || saved.theme === "dark") theme = saved.theme;
    else if (localStorage.getItem("dealroom-theme") === "light") theme = "light";
    assist = localStorage.getItem("dealroom-color-assist") === "on";
    if (root.hasAttribute("data-first-paint")) {
      const page = location.pathname;
      if (!root.hasAttribute("data-home-today-from-engine") && localStorage.getItem(`doctorcre:sidebar:${page}`) === "open") {
        root.dataset.firstSidebar = "open";
      }
      const noToday = new Set([
        "/deals",
        "/clients",
        "/leads",
        "/vendors",
        "/calendar",
        "/updates",
        "/notifications",
        "/settings",
        "/doc-chats",
      ]);
      const genericToday =
        !noToday.has(page) &&
        !page.startsWith("/doc/conversations/") &&
        !(page === "/" && new URLSearchParams(location.search).get("view") !== "charts");
      const today = genericToday ? localStorage.getItem(`doctorcre:today:${page}`) : null;
      if (today !== null && today !== "closed") root.dataset.firstToday = "open";
    }
  } catch {
    // Private browsing can deny storage; the dark first paint is still usable.
  }
  root.dataset.theme = theme;
  if (assist) root.dataset.colorAssist = "on";
})();
