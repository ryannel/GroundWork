/* Groundwork — Multi-page static site script
 * Handles theme toggle, accessible mobile nav, ARIA tabs, video controls,
 * prefers-reduced-motion, and copy-to-clipboard with live announcements.
 */
(function () {
  "use strict";

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  // ---- Theme toggle ----
  const themeBtn = document.getElementById("theme-toggle");
  function syncThemeButton() {
    if (!themeBtn) return;
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    themeBtn.setAttribute("aria-pressed", String(isDark));
    themeBtn.setAttribute(
      "aria-label",
      isDark ? "Switch to light theme" : "Switch to dark theme"
    );
  }
  syncThemeButton();
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next =
        document.documentElement.getAttribute("data-theme") === "dark"
          ? "light"
          : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try {
        localStorage.setItem("gw-site-theme", next);
      } catch {}
      syncThemeButton();
    });
  }

  // ---- Mobile navigation drawer ----
  const navToggle = document.getElementById("nav-toggle");
  const navMenu = document.getElementById("primary-nav");
  if (navToggle && navMenu) {
    function setNavOpen(open) {
      navToggle.setAttribute("aria-expanded", String(open));
      navToggle.setAttribute(
        "aria-label",
        open ? "Close navigation menu" : "Open navigation menu"
      );
      navMenu.classList.toggle("is-open", open);
    }
    navToggle.addEventListener("click", () => {
      const isOpen = navToggle.getAttribute("aria-expanded") === "true";
      setNavOpen(!isOpen);
    });
    navMenu.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => setNavOpen(false));
    });
    document.addEventListener("click", (e) => {
      if (
        navToggle.getAttribute("aria-expanded") === "true" &&
        !navMenu.contains(e.target) &&
        !navToggle.contains(e.target)
      ) {
        setNavOpen(false);
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && navToggle.getAttribute("aria-expanded") === "true") {
        setNavOpen(false);
        navToggle.focus();
      }
    });
  }

  // ---- Generic accessible ARIA tablists ----
  function initTablist(tablistEl, onSelect) {
    const tabs = Array.from(tablistEl.querySelectorAll('[role="tab"]'));
    if (!tabs.length) return;

    function activate(tab, moveFocus) {
      tabs.forEach((t) => {
        const selected = t === tab;
        t.setAttribute("aria-selected", String(selected));
        t.setAttribute("tabindex", selected ? "0" : "-1");
        const panelId = t.getAttribute("aria-controls");
        if (panelId) {
          const panel = document.getElementById(panelId);
          if (panel) {
            panel.hidden = !selected;
          }
        }
      });
      if (moveFocus) tab.focus();
      if (onSelect) onSelect(tab);
    }

    tabs.forEach((tab, idx) => {
      tab.addEventListener("click", () => activate(tab, false));
      tab.addEventListener("keydown", (e) => {
        let nextIdx = null;
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
          nextIdx = (idx + 1) % tabs.length;
        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
          nextIdx = (idx - 1 + tabs.length) % tabs.length;
        } else if (e.key === "Home") {
          nextIdx = 0;
        } else if (e.key === "End") {
          nextIdx = tabs.length - 1;
        }
        if (nextIdx !== null) {
          e.preventDefault();
          activate(tabs[nextIdx], true);
        }
      });
    });

    const initial = tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0];
    activate(initial, false);
  }

  // ---- Showcase video + tab panels ----
  const showcaseTablist = document.querySelector(".showcase-tabs");
  const showcaseVideo = document.getElementById("showcase-video");
  const showcaseToggle = document.getElementById("showcase-toggle");
  const showcaseStatus = document.getElementById("showcase-status");

  if (showcaseTablist && showcaseVideo) {
    function updatePlayBtn() {
      if (!showcaseToggle) return;
      const paused = showcaseVideo.paused;
      showcaseToggle.textContent = paused ? "Play clip" : "Pause clip";
      showcaseToggle.setAttribute(
        "aria-label",
        paused ? "Play showcase video clip" : "Pause showcase video clip"
      );
    }

    function loadClipFromTab(tab) {
      const videoSrc = tab.getAttribute("data-video");
      const posterSrc = tab.getAttribute("data-poster");
      if (!videoSrc) return;

      const currentSrc = showcaseVideo.getAttribute("data-current-src");
      if (currentSrc !== videoSrc) {
        showcaseVideo.setAttribute("data-current-src", videoSrc);
        if (posterSrc) showcaseVideo.poster = posterSrc;
        showcaseVideo.src = videoSrc;
        showcaseVideo.load();
        if (showcaseStatus) showcaseStatus.textContent = "Loading clip…";
      }

      if (!reducedMotion.matches) {
        const p = showcaseVideo.play();
        if (p && typeof p.catch === "function") {
          p.catch(() => updatePlayBtn());
        }
      } else {
        showcaseVideo.pause();
      }
      updatePlayBtn();
    }

    showcaseVideo.addEventListener("playing", () => {
      if (showcaseStatus) showcaseStatus.textContent = "";
      updatePlayBtn();
    });
    showcaseVideo.addEventListener("pause", updatePlayBtn);
    showcaseVideo.addEventListener("canplay", () => {
      if (showcaseStatus) showcaseStatus.textContent = "";
    });
    showcaseVideo.addEventListener("error", () => {
      if (showcaseStatus) {
        showcaseStatus.textContent = "Preview video unavailable — open the interactive demo to explore live.";
      }
      updatePlayBtn();
    });

    if (showcaseToggle) {
      showcaseToggle.addEventListener("click", () => {
        if (showcaseVideo.paused) {
          showcaseVideo.play().catch(() => {});
        } else {
          showcaseVideo.pause();
        }
        updatePlayBtn();
      });
    }

    if (reducedMotion.matches) {
      showcaseVideo.removeAttribute("autoplay");
      showcaseVideo.pause();
    }
    if (typeof reducedMotion.addEventListener === "function") {
      reducedMotion.addEventListener("change", (e) => {
        if (e.matches) {
          showcaseVideo.pause();
          updatePlayBtn();
        }
      });
    }

    initTablist(showcaseTablist, loadClipFromTab);
  }

  // ---- Q&A tab panels ----
  const qaTablist = document.querySelector(".qa-questions");
  if (qaTablist) {
    initTablist(qaTablist);
  }

  // ---- Copy-to-clipboard buttons with live region ----
  const liveRegion = document.getElementById("a11y-live");
  function announce(msg) {
    if (!liveRegion) return;
    liveRegion.textContent = "";
    window.setTimeout(() => {
      liveRegion.textContent = msg;
    }, 30);
  }

  const copyTimers = new WeakMap();
  document.querySelectorAll(".copy-btn").forEach((btn) => {
    const orig = btn.textContent;
    btn.addEventListener("click", async () => {
      const targetId = btn.getAttribute("data-copy-target");
      const el = targetId ? document.getElementById(targetId) : null;
      if (!el) return;
      const prevTimer = copyTimers.get(btn);
      if (prevTimer) window.clearTimeout(prevTimer);

      const text = el.textContent.trim();
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          throw new Error("Clipboard API unavailable");
        }
        btn.textContent = "Copied";
        btn.classList.add("copied");
        announce("Command copied to clipboard.");
        copyTimers.set(
          btn,
          window.setTimeout(() => {
            btn.textContent = orig;
            btn.classList.remove("copied");
          }, 1600)
        );
      } catch {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
        btn.textContent = "Selected";
        announce("Clipboard unavailable. Command text is selected; press Control C or Command C to copy.");
        copyTimers.set(
          btn,
          window.setTimeout(() => {
            btn.textContent = orig;
          }, 2400)
        );
      }
    });
  });

  // ---- Optional CLI filter on cli.html ----
  const cliSearch = document.getElementById("cli-filter");
  if (cliSearch) {
    const cards = Array.from(document.querySelectorAll(".cli-card"));
    const emptyMsg = document.getElementById("cli-empty");
    const countEl = document.getElementById("cli-count");
    cliSearch.addEventListener("input", () => {
      const q = cliSearch.value.trim().toLowerCase();
      let visible = 0;
      cards.forEach((card) => {
        const match = !q || card.textContent.toLowerCase().includes(q);
        card.hidden = !match;
        if (match) visible++;
      });
      if (emptyMsg) emptyMsg.hidden = visible > 0;
      const statusText = q
        ? `Showing ${visible} of ${cards.length} command groups for "${cliSearch.value.trim()}"`
        : `Showing all ${cards.length} command groups`;
      if (countEl) countEl.textContent = statusText;
      announce(statusText);
    });
  }
})();
