/* Shared motion for inner pages: scroll reveals, count-up metrics and a
   gentle pointer tilt. Everything is progressive enhancement. */

(function () {
  "use strict";

  var reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function setupReveals() {
    var items = Array.prototype.slice.call(document.querySelectorAll("[data-reveal]"));
    var groups = Array.prototype.slice.call(document.querySelectorAll("[data-reveal-group]"));

    groups.forEach(function (group) {
      Array.prototype.slice.call(group.children).forEach(function (child, index) {
        child.setAttribute("data-reveal", "");
        child.style.setProperty("--reveal-delay", Math.min(index * 90, 450) + "ms");
        items.push(child);
      });
    });

    if (!items.length) return;

    if (reducedMotion || !("IntersectionObserver" in window)) {
      items.forEach(function (item) {
        item.classList.remove("reveal-pending");
      });
      return;
    }

    items.forEach(function (item) {
      if (item.classList.contains("is-visible")) return;
      item.classList.add("reveal-pending");
    });

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.12 }
    );

    items.forEach(function (item) {
      observer.observe(item);
    });

    // Fast scrolling or anchor jumps can skip past a tall section without it
    // ever intersecting. Reveal anything that is now above the viewport.
    var revealPassed = function () {
      var limit = window.innerHeight * 0.92;
      items.forEach(function (item) {
        if (item.classList.contains("is-visible")) return;
        if (item.getBoundingClientRect().top < limit) {
          item.classList.add("is-visible");
          observer.unobserve(item);
        }
      });
    };

    window.addEventListener("scroll", revealPassed, { passive: true });
    revealPassed();
  }

  function setupCounters() {
    var counters = Array.prototype.slice.call(document.querySelectorAll("[data-count]"));
    if (!counters.length) return;

    var format = function (value, decimals) {
      return Number(value).toLocaleString("en-IN", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });
    };

    var animate = function (node) {
      var target = parseFloat(node.getAttribute("data-count") || "0");
      var decimals = parseInt(node.getAttribute("data-decimals") || "0", 10);
      var prefix = node.getAttribute("data-prefix") || "";
      var suffix = node.getAttribute("data-suffix") || "";

      if (!isFinite(target)) return;

      if (reducedMotion) {
        node.textContent = prefix + format(target, decimals) + suffix;
        return;
      }

      var duration = 1500;
      var started = null;

      var tick = function (timestamp) {
        if (started === null) started = timestamp;
        var progress = Math.min((timestamp - started) / duration, 1);
        var eased = 1 - Math.pow(1 - progress, 3);
        node.textContent = prefix + format(target * eased, decimals) + suffix;
        if (progress < 1) window.requestAnimationFrame(tick);
        else node.textContent = prefix + format(target, decimals) + suffix;
      };

      window.requestAnimationFrame(tick);
    };

    if (!("IntersectionObserver" in window)) {
      counters.forEach(animate);
      return;
    }

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          animate(entry.target);
          observer.unobserve(entry.target);
        });
      },
      { threshold: 0.4 }
    );

    counters.forEach(function (node) {
      observer.observe(node);
    });
  }

  function setupTilt() {
    if (reducedMotion || !window.matchMedia("(pointer: fine)").matches) return;

    Array.prototype.slice.call(document.querySelectorAll("[data-tilt]")).forEach(function (card) {
      var frame = 0;

      card.addEventListener("pointermove", function (event) {
        var rect = card.getBoundingClientRect();
        var x = (event.clientX - rect.left) / rect.width - 0.5;
        var y = (event.clientY - rect.top) / rect.height - 0.5;
        window.cancelAnimationFrame(frame);
        frame = window.requestAnimationFrame(function () {
          card.style.transform =
            "perspective(900px) rotateX(" + (-y * 5).toFixed(2) + "deg) rotateY(" +
            (x * 7).toFixed(2) + "deg) translateY(-2px)";
        });
      });

      card.addEventListener("pointerleave", function () {
        window.cancelAnimationFrame(frame);
        card.style.transform = "";
      });
    });
  }

  function setupHeaderNav() {
    Array.prototype.slice.call(document.querySelectorAll(".app-header")).forEach(function (header) {
      var toggle = header.querySelector(".app-menu-toggle");
      var nav = header.querySelector(".app-nav");
      if (!toggle || !nav) return;

      var setOpen = function (open) {
        header.classList.toggle("is-open", open);
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
        toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      };

      toggle.addEventListener("click", function (event) {
        event.stopPropagation();
        setOpen(!header.classList.contains("is-open"));
      });

      nav.addEventListener("click", function (event) {
        if (event.target.closest("a, button")) setOpen(false);
      });

      document.addEventListener("click", function (event) {
        if (!header.contains(event.target)) setOpen(false);
      });

      document.addEventListener("keydown", function (event) {
        if (event.key === "Escape" && header.classList.contains("is-open")) {
          setOpen(false);
          toggle.focus();
        }
      });

      window.addEventListener("resize", function () {
        if (window.innerWidth > 780) setOpen(false);
      });
    });
  }

  function init() {
    setupReveals();
    setupCounters();
    setupTilt();
    setupHeaderNav();

    var year = document.getElementById("year");
    if (year) year.textContent = String(new Date().getFullYear());
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
