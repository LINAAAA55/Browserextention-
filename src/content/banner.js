// In-page warning banner shown on lookalike (fake Amazon) domains.
// Drawn inside a closed shadow root so the page's CSS cannot hide or restyle it.
self.TrustGuard = self.TrustGuard || {};

TrustGuard.showWarningBanner = function (title, message) {
  if (document.getElementById("trustguard-warning-host")) return;

  const host = document.createElement("div");
  host.id = "trustguard-warning-host";
  host.style.cssText = "all: initial; position: fixed; top: 0; left: 0; right: 0; z-index: 2147483647;";
  const root = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.textContent = `
    .bar { display: flex; gap: 12px; align-items: center; padding: 12px 16px;
           background: #d93025; color: #fff; font: 14px/1.4 system-ui, sans-serif;
           box-shadow: 0 2px 8px rgba(0,0,0,.3); }
    .icon { font-size: 22px; }
    .text { flex: 1; }
    strong { display: block; font-size: 15px; }
    button { background: #fff; color: #d93025; border: 0; border-radius: 4px;
             padding: 6px 12px; font: 600 13px system-ui, sans-serif; cursor: pointer; }
  `;

  const bar = document.createElement("div");
  bar.className = "bar";
  bar.setAttribute("role", "alert");
  const icon = document.createElement("span");
  icon.className = "icon";
  icon.textContent = "⚠";
  const text = document.createElement("div");
  text.className = "text";
  const strong = document.createElement("strong");
  strong.textContent = title;
  text.append(strong, document.createTextNode(message));
  const close = document.createElement("button");
  close.textContent = "Dismiss";
  close.addEventListener("click", () => host.remove());
  bar.append(icon, text, close);

  root.append(style, bar);
  (document.body || document.documentElement).append(host);
};
