/* =========================================================
   Scrap Uncle — Landing page interactions
   No build step. GSAP + ScrollTrigger are optional enhancements.
   ========================================================= */

(() => {
  "use strict";

  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------------------------------------------------------
     Colour theme switcher
     --------------------------------------------------------- */

  function setupPalette() {
    const picker = document.querySelector("[data-palette-picker]");
    const toggle = document.querySelector("[data-palette-toggle]");
    const menu = document.querySelector("[data-palette-menu]");
    if (!picker || !toggle || !menu) return;

    const root = document.documentElement;
    const options = Array.from(menu.querySelectorAll("[data-palette-option]"));
    if (!options.length) return;

    const order = options.map((option) => option.dataset.paletteOption);
    const labels = new Map(
      options.map((option) => [
        option.dataset.paletteOption,
        option.querySelector(".theme-option-label")?.textContent.trim() ||
          option.dataset.paletteOption,
      ])
    );
    const name = toggle.querySelector("[data-palette-name]");
    const status = document.querySelector("[data-palette-status]");
    let isOpen = false;

    const current = () =>
      order.includes(root.dataset.palette) ? root.dataset.palette : order[0];

    const selectedOption = () =>
      options.find((option) => option.dataset.paletteOption === current()) || options[0];

    const closeMenu = (returnFocus) => {
      isOpen = false;
      toggle.setAttribute("aria-expanded", "false");
      picker.classList.remove("is-open");
      menu.hidden = true;
      if (returnFocus) toggle.focus();
    };

    const openMenu = () => {
      if (isOpen) return;
      isOpen = true;
      toggle.setAttribute("aria-expanded", "true");
      picker.classList.add("is-open");
      menu.hidden = false;
      selectedOption().focus();
      document.dispatchEvent(new CustomEvent("scrapuncle:close-nav"));
    };

    const apply = (palette, announce) => {
      const next = order.includes(palette) ? palette : order[0];
      root.dataset.palette = next;

      if (name) name.textContent = labels.get(next);
      toggle.setAttribute("aria-label", `Colour theme: ${labels.get(next)}. Choose a theme.`);
      toggle.title = `Colour theme: ${labels.get(next)}`;

      options.forEach((option) => {
        const selected = option.dataset.paletteOption === next;
        option.setAttribute("aria-checked", String(selected));
        option.tabIndex = selected ? 0 : -1;
      });

      if (announce && status) {
        status.textContent = `${labels.get(next)} colour theme applied.`;
      }

      try {
        localStorage.setItem("scrapuncle.palette", next);
      } catch (error) {
        /* Storage is optional; the active palette still applies for this visit. */
      }
    };

    apply(current(), false);

    toggle.addEventListener("click", () => {
      if (isOpen) closeMenu(false);
      else openMenu();
    });

    toggle.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        openMenu();
      }
    });

    menu.addEventListener("click", (event) => {
      const option = event.target.closest("[data-palette-option]");
      if (!option) return;
      apply(option.dataset.paletteOption, true);
      closeMenu(true);
    });

    menu.addEventListener("keydown", (event) => {
      const index = options.indexOf(document.activeElement);

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const start = index === -1 ? 0 : index;
        options[(start + delta + options.length) % options.length].focus();
        return;
      }

      if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        options[event.key === "Home" ? 0 : options.length - 1].focus();
        return;
      }

      if (event.key === "Tab") {
        // Close the popover and let Tab continue from the trigger.
        closeMenu(false);
        toggle.focus();
      }
    });

    picker.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && isOpen) {
        event.preventDefault();
        closeMenu(true);
      }
    });

    document.addEventListener("click", (event) => {
      if (isOpen && !picker.contains(event.target)) closeMenu(false);
    });

    document.addEventListener("scrapuncle:close-palette", () => {
      if (isOpen) closeMenu(false);
    });

    // The control only appears once it can actually switch palettes.
    picker.classList.add("is-ready");
  }

  /* ---------------------------------------------------------
     Header: scroll state + mobile navigation
     --------------------------------------------------------- */

  function setupHeader() {
    const header = document.querySelector("[data-header]");
    const toggle = document.querySelector(".nav-toggle");
    const nav = document.querySelector("#primary-nav");
    if (!header || !toggle || !nav) return;

    const onScroll = () => {
      header.classList.toggle("is-scrolled", window.scrollY > 16);
    };

    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });

    const setOpen = (open) => {
      toggle.setAttribute("aria-expanded", String(open));
      nav.classList.toggle("is-open", open);
      document.body.classList.toggle("nav-open", open);
      if (open) document.dispatchEvent(new CustomEvent("scrapuncle:close-palette"));
    };

    toggle.addEventListener("click", () => {
      setOpen(toggle.getAttribute("aria-expanded") !== "true");
    });

    nav.addEventListener("click", (event) => {
      if (event.target.closest("a")) setOpen(false);
    });

    document.addEventListener("scrapuncle:close-nav", () => setOpen(false));

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setOpen(false);
    });

    document.addEventListener("click", (event) => {
      if (toggle.getAttribute("aria-expanded") === "true" && !header.contains(event.target)) {
        setOpen(false);
      }
    });

    window.addEventListener(
      "resize",
      () => {
        if (window.innerWidth > 920) setOpen(false);
      },
      { passive: true }
    );
  }

  /* ---------------------------------------------------------
     Scroll spy for the primary navigation
     --------------------------------------------------------- */

  function setupScrollSpy() {
    const links = Array.from(document.querySelectorAll('#primary-nav a[href^="#"]'));
    if (!links.length || !("IntersectionObserver" in window)) return;

    const sections = links
      .map((link) => document.querySelector(link.getAttribute("href")))
      .filter(Boolean);

    if (!sections.length) return;

    const setCurrent = (id) => {
      links.forEach((link) => {
        if (link.getAttribute("href") === `#${id}`) {
          link.setAttribute("aria-current", "true");
        } else {
          link.removeAttribute("aria-current");
        }
      });
    };

    const visible = new Set();

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) visible.add(entry.target.id);
          else visible.delete(entry.target.id);
        });

        const current = sections.map((section) => section.id).find((id) => visible.has(id));
        if (current) setCurrent(current);
        else links.forEach((link) => link.removeAttribute("aria-current"));
      },
      { rootMargin: "-45% 0px -45% 0px", threshold: 0 }
    );

    sections.forEach((section) => observer.observe(section));
  }

  /* ---------------------------------------------------------
     Workflow: interactive tabs with autoplay + progress bars
     --------------------------------------------------------- */

  function setupWorkflow() {
    const shell = document.querySelector(".workflow-shell");
    const tabs = Array.from(document.querySelectorAll(".wf-step"));
    const panels = Array.from(document.querySelectorAll(".wf-panel"));
    if (!shell || !tabs.length || panels.length !== tabs.length) return;

    const AUTOPLAY_MS = 7000;
    let index = 0;
    let timer = null;
    let inView = false;
    let hovered = false;
    let focused = false;

    const isHeld = () => prefersReducedMotion || hovered || focused;
    const canPlay = () => inView && !isHeld();

    const stopTimer = () => {
      window.clearTimeout(timer);
      timer = null;
    };

    const restartBar = () => {
      const bar = tabs[index].querySelector(".wf-step-bar i");
      if (!bar) return;
      bar.style.animation = "none";
      void bar.offsetWidth; // force reflow so the animation can restart
      bar.style.animation = "";
    };

    const play = () => {
      stopTimer();
      if (!canPlay()) return;
      restartBar();
      timer = window.setTimeout(() => select(index + 1), AUTOPLAY_MS);
    };

    const select = (next, options = {}) => {
      index = (next + tabs.length) % tabs.length;

      tabs.forEach((tab, i) => {
        const active = i === index;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
      });

      panels.forEach((panel, i) => {
        const active = i === index;
        panel.classList.toggle("is-active", active);
        panel.setAttribute("aria-hidden", String(!active));
      });

      if (options.focus) tabs[index].focus();

      restartBar();
      play();
    };

    tabs.forEach((tab, i) => {
      tab.addEventListener("click", () => select(i));

      tab.addEventListener("keydown", (event) => {
        let target = null;

        switch (event.key) {
          case "ArrowDown":
          case "ArrowRight":
            target = index + 1;
            break;
          case "ArrowUp":
          case "ArrowLeft":
            target = index - 1;
            break;
          case "Home":
            target = 0;
            break;
          case "End":
            target = tabs.length - 1;
            break;
          default:
            return;
        }

        event.preventDefault();
        select(target, { focus: true });
      });
    });

    // Hold autoplay while the user is reading or interacting.
    shell.addEventListener("mouseenter", () => {
      hovered = true;
      stopTimer();
    });

    shell.addEventListener("mouseleave", () => {
      hovered = false;
      play();
    });

    shell.addEventListener("focusin", () => {
      focused = true;
      stopTimer();
    });

    shell.addEventListener("focusout", (event) => {
      if (!shell.contains(event.relatedTarget)) {
        focused = false;
        play();
      }
    });

    if ("IntersectionObserver" in window) {
      const observer = new IntersectionObserver(
        ([entry]) => {
          inView = entry.isIntersecting;
          if (inView) {
            restartBar();
            play();
          } else {
            stopTimer();
          }
        },
        { threshold: 0.25 }
      );
      observer.observe(shell);
    } else {
      inView = true;
      play();
    }

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        stopTimer();
      } else {
        play();
      }
    });
  }

  /* ---------------------------------------------------------
     Animated counters
     --------------------------------------------------------- */

  function setupCounters() {
    const counters = Array.from(document.querySelectorAll("[data-count]"));
    if (!counters.length) return;

    const format = (value, decimals) =>
      value.toLocaleString("en-IN", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });

    const animate = (el) => {
      const target = Number.parseFloat(el.dataset.count || "0");
      const decimals = Number.parseInt(el.dataset.decimals || "0", 10);
      const suffix = el.dataset.suffix || "";

      if (prefersReducedMotion || !Number.isFinite(target)) {
        el.textContent = format(target, decimals) + suffix;
        return;
      }

      const duration = 1700;
      const start = performance.now();

      const tick = (now) => {
        const progress = Math.min((now - start) / duration, 1);
        const eased = 1 - (1 - progress) ** 3;
        el.textContent = format(target * eased, decimals) + suffix;

        if (progress < 1) {
          window.requestAnimationFrame(tick);
        } else {
          el.textContent = format(target, decimals) + suffix;
        }
      };

      window.requestAnimationFrame(tick);
    };

    if (!("IntersectionObserver" in window)) {
      counters.forEach(animate);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            animate(entry.target);
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.4 }
    );

    counters.forEach((counter) => observer.observe(counter));
  }

  /* ---------------------------------------------------------
     Motion: hero entrance + scroll reveals (GSAP when present)
     --------------------------------------------------------- */

  function setupMotion() {
    if (!window.gsap || prefersReducedMotion) return;

    const { gsap } = window;

    if (window.ScrollTrigger) {
      gsap.registerPlugin(window.ScrollTrigger);
    }

    const heroTimeline = gsap.timeline({
      defaults: { ease: "power3.out", duration: 0.8 },
    });

    heroTimeline
      .from(".eyebrow", { y: -14, opacity: 0, duration: 0.55 })
      .from(".hero-title", { y: 30, opacity: 0 }, "-=0.25")
      .from(".hero-sub", { y: 18, opacity: 0 }, "-=0.55")
      .from(".hero-actions .btn", { y: 14, opacity: 0, stagger: 0.1, duration: 0.5 }, "-=0.4")
      .from(".hero-proof", { y: 12, opacity: 0, duration: 0.5 }, "-=0.35")
      .from(".hero-visual", { y: 36, opacity: 0, scale: 0.97, duration: 1.05 }, "-=0.8")
      .from(".hero-stat", { y: 16, opacity: 0, stagger: 0.08, duration: 0.5 }, "-=0.65");

    if (!window.ScrollTrigger) return;

    gsap.utils.toArray("[data-reveal]").forEach((el) => {
      gsap.from(el, {
        y: 34,
        opacity: 0,
        duration: 0.9,
        scrollTrigger: { trigger: el, start: "top 82%", once: true },
      });
    });

    gsap.utils.toArray("[data-reveal-group]").forEach((group) => {
      gsap.from(group.children, {
        y: 26,
        opacity: 0,
        duration: 0.7,
        stagger: 0.08,
        scrollTrigger: { trigger: group, start: "top 85%", once: true },
      });
    });

    // Gentle float on the hero support cards.
    gsap.to(".float-verified", {
      y: -10,
      duration: 4.5,
      repeat: -1,
      yoyo: true,
      ease: "sine.inOut",
    });

    gsap.to(".float-payout", {
      y: 8,
      duration: 5.5,
      repeat: -1,
      yoyo: true,
      ease: "sine.inOut",
      delay: 0.4,
    });
  }

  /* ---------------------------------------------------------
     Subtle pointer tilt on the hero pickup card
     --------------------------------------------------------- */

  function setupTilt() {
    const card = document.querySelector("[data-tilt-card]");
    if (!card || prefersReducedMotion) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;

    let frame = 0;

    const apply = (rotateX, rotateY) => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        card.style.transform = `rotateX(${rotateX}deg) rotateY(${rotateY}deg)`;
      });
    };

    card.addEventListener("pointermove", (event) => {
      const rect = card.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width - 0.5;
      const y = (event.clientY - rect.top) / rect.height - 0.5;
      apply(-y * 6, x * 8);
    });

    card.addEventListener("pointerleave", () => apply(0, 0));
  }

  /* ---------------------------------------------------------
     Init
     --------------------------------------------------------- */

  function init() {
    setupPalette();
    setupHeader();
    setupScrollSpy();
    setupWorkflow();
    setupCounters();
    setupMotion();
    setupTilt();

    const year = document.getElementById("year");
    if (year) year.textContent = String(new Date().getFullYear());
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
