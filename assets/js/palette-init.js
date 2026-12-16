/* Applies the saved colour palette before first paint so the landing page
   never flashes the default theme. Loaded synchronously in <head>. */
(() => {
  const palettes = ["meadow", "sage", "terracotta", "ochre", "lagoon", "plum", "ink"];
  try {
    const saved = localStorage.getItem("scrapuncle.palette");
    if (palettes.includes(saved)) document.documentElement.dataset.palette = saved;
  } catch (error) {
    /* Storage can be unavailable in private contexts; the default palette still applies. */
  }
})();
