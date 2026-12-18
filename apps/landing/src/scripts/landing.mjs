// The landing page's behaviour: copy buttons and the install method, the
// header that narrows on scroll, the laptop that fits the first screen, the
// app's screen tabs, the code tabs, the setup console that plays once, and
// the detail sheets that grow out of the hub's cards.

import { onPage } from "./page.ts";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

function announce(message) {
  const status = document.querySelector(".sr-status");

  if (status) status.textContent = message;
}

async function copyCommand(button) {
  const source = button.dataset.copy
    ? document.querySelector(button.dataset.copy)
    : null;

  const text = button.dataset.copyText ?? source?.textContent ?? "";
  button.dataset.copyLabel ??= button.textContent.trim();
  const label = button.dataset.copyLabel;

  try {
    await navigator.clipboard.writeText(text);
  } catch {
    announce("Couldn’t copy. Select the command and copy it yourself.");

    return;
  }

  button.textContent = "Copied";
  announce("Command copied.");
  setTimeout(() => {
    button.textContent = label;
    announce("");
  }, 2000);
}

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest("[data-copy], [data-copy-text]");

  if (button instanceof HTMLElement) copyCommand(button);
});

document.addEventListener("change", (event) => {
  const input = event.target;

  if (!(input instanceof HTMLInputElement) || !input.dataset.command) return;

  for (const other of document.querySelectorAll(".install-method input")) {
    other.checked = other.value === input.value;
  }

  for (const code of document.querySelectorAll("[data-install-command]")) {
    code.textContent = input.dataset.command;
  }
});

// The header narrows a little once the page scrolls.
function setupHeader(signal) {
  const header = document.querySelector(".site-header.is-island");

  if (!header) return;
  const tighten = () => header.classList.toggle("tight", scrollY > 12);
  tighten();
  addEventListener("scroll", tighten, { passive: true, signal });
}

// The laptop is scaled so the headline, the buttons and the laptop fit the
// first screen. On a phone it is a phone-shaped screen.
function fitLaptop() {
  const laptop = document.querySelector("#laptop");

  if (!laptop) return;

  if (innerWidth <= 760) {
    laptop.style.setProperty(
      "--s",
      String(Math.min(0.82, (innerWidth - 80) / 390))
    );

    return;
  }

  const top = laptop.getBoundingClientRect().top + scrollY;
  const byHeight = (innerHeight - top - 78 - 26 - 34) / 700;
  const byWidth = (Math.min(innerWidth, 1400) - 160) / 1120;

  laptop.style.setProperty(
    "--s",
    String(Math.max(0.4, Math.min(byHeight, byWidth, 1)))
  );
}

// The app mock renders at a fixed size and is scaled to its box's width.
function scalePreview(preview) {
  const frame = preview.querySelector("iframe");

  if (!frame || preview.closest(".screen")) return;
  const width = preview.clientWidth;

  if (width > 0) {
    preview.style.setProperty("--k", String(width / frame.offsetWidth));
  }
}

// Tabs with arrow keys, Home and End; `choose` shows the chosen one.
function setupTabs(tablist, choose, signal) {
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];

  function select(index, focus) {
    const next = (index + tabs.length) % tabs.length;

    for (const [position, tab] of tabs.entries()) {
      tab.setAttribute("aria-selected", String(position === next));
      tab.tabIndex = position === next ? 0 : -1;
    }

    choose(tabs[next], next);

    if (focus) tabs[next].focus();
  }

  tablist.addEventListener(
    "click",
    (event) => {
      const tab =
        event.target instanceof Element && event.target.closest('[role="tab"]');

      const index = tabs.indexOf(tab);

      if (index !== -1) select(index, false);
    },
    { signal }
  );

  tablist.addEventListener(
    "keydown",
    (event) => {
      const current = tabs.findIndex(
        (tab) => tab.getAttribute("aria-selected") === "true"
      );

      const target = new Map([
        ["ArrowRight", current + 1],
        ["ArrowLeft", current - 1],
        ["Home", 0],
        ["End", tabs.length - 1],
      ]).get(event.key);

      if (target === undefined) return;
      event.preventDefault();
      select(target, true);
    },
    { signal }
  );
}

function setupScreens(signal) {
  const tablist = document.querySelector(".screens");
  const frame = document.querySelector(".screen iframe");

  if (!tablist || !frame) return;

  setupTabs(
    tablist,
    (tab) => {
      const panel = document.querySelector("#laptop-screen");

      panel?.setAttribute("aria-labelledby", tab.id);
      const url = `/app-preview.html${tab.dataset.screen ?? ""}`;

      // Replaced, not pushed: the page's Back leaves it, not the screens shown.
      if (frame.contentWindow) frame.contentWindow.location.replace(url);
      else frame.src = url;
    },
    signal
  );
}

function setupCode(signal) {
  for (const box of document.querySelectorAll("[data-code-tabs]")) {
    const tablist = box.querySelector('[role="tablist"]');

    if (!tablist) continue;

    setupTabs(
      tablist,
      (tab) => {
        const id = tab.getAttribute("aria-controls");

        for (const panel of box.querySelectorAll('[role="tabpanel"]')) {
          panel.hidden = panel.id !== id;
        }
      },
      signal
    );
  }
}

function setupTerminal(signal) {
  const term = document.querySelector(".term");

  if (!term || !("IntersectionObserver" in window) || reducedMotion.matches) {
    return;
  }

  term.classList.add("wait");

  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      term.classList.add("play");
      observer.disconnect();
    },
    { threshold: 0.35 }
  );

  observer.observe(term);
  signal.addEventListener("abort", () => observer.disconnect());
}

// The sheets: a card fills the dialog from its <template>, the dialog grows
// out of the card, and shrinks back into it when it closes.
function setupSheets(signal) {
  const dialog = document.querySelector("dialog.sheet");
  const body = dialog?.querySelector(".sheet-body");

  if (!dialog || !body) return;
  let from = null;
  let closing = false;

  // Opening eases out of the card; closing eases in and fades to nothing as
  // it lands on it, so no squashed ghost of the sheet lingers over the card.
  // The backdrop fades along instead of vanishing at the end.
  function grow(card, reverse) {
    if (reducedMotion.matches || !card || !dialog.animate) {
      return Promise.resolve();
    }

    const a = card.getBoundingClientRect();
    const b = dialog.getBoundingClientRect();
    const atCard = `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})`;

    const timing = reverse
      ? { duration: 240, easing: "cubic-bezier(.4,0,.9,.6)", fill: "forwards" }
      : { duration: 340, easing: "cubic-bezier(.2,.8,.2,1)" };

    dialog.style.transformOrigin = "0 0";
    dialog.animate(
      { opacity: reverse ? [1, 0] : [0, 1] },
      { ...timing, pseudoElement: "::backdrop" }
    );

    return dialog
      .animate(
        reverse
          ? [
              { transform: "none", opacity: 1 },
              { opacity: 0.6, offset: 0.6 },
              { transform: atCard, opacity: 0 },
            ]
          : [
              { transform: atCard, opacity: 0.2 },
              { transform: "none", opacity: 1 },
            ],
        timing
      )
      .finished.catch(() => {});
  }

  function open(card) {
    const template = document.querySelector(`#sheet-${card.dataset.sheet}`);

    if (!(template instanceof HTMLTemplateElement)) return;
    body.replaceChildren(template.content.cloneNode(true));
    from = card;
    dialog.showModal();
    dialog.scrollTop = 0;

    for (const preview of dialog.querySelectorAll("[data-app-preview]")) {
      scalePreview(preview);
    }

    grow(card, false);
  }

  async function shut() {
    if (closing || !dialog.open) return;
    closing = true;
    await grow(from, true);
    dialog.close();

    // Drop the closing animations' held last frame before the next open.
    for (const animation of document.getAnimations()) {
      if (animation.effect?.target === dialog) animation.cancel();
    }

    body.replaceChildren();
    closing = false;
    from?.focus();
  }

  for (const card of document.querySelectorAll("[data-sheet]")) {
    card.addEventListener("click", () => open(card), { signal });
  }

  dialog
    .querySelector(".sheet-close")
    ?.addEventListener("click", shut, { signal });
  dialog.addEventListener(
    "cancel",
    (event) => {
      event.preventDefault();
      shut();
    },
    { signal }
  );
  // A click on the backdrop lands on the dialog itself.
  dialog.addEventListener(
    "click",
    (event) => {
      if (event.target === dialog) shut();
    },
    { signal }
  );
  signal.addEventListener("abort", () => {
    if (dialog.open) dialog.close();
  });
}

onPage((signal) => {
  setupHeader(signal);

  if (!document.querySelector(".showroom")) return;

  for (const group of document.querySelectorAll(".install-method")) {
    delete group.dataset.pending;
  }

  fitLaptop();
  addEventListener(
    "resize",
    () => {
      fitLaptop();

      for (const preview of document.querySelectorAll("[data-app-preview]")) {
        scalePreview(preview);
      }
    },
    { passive: true, signal }
  );
  setupScreens(signal);
  setupCode(signal);
  setupTerminal(signal);
  setupSheets(signal);
});
