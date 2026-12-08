// Runs before first paint on the home page only, as a classic script. It decides whether the short
// intro plays, so the hero does not flash in and then hide. The intro plays only on a fresh visit
// from outside the site: never after a link to a section, on reload or back, from another page of
// this site, or when the visitor asks for reduced motion. It reads and stores nothing.
(function () {
  try {
    var root = document.documentElement;
    if (location.hash || /[?&]nointro\b/.test(location.search)) return;
    if (!window.matchMedia || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // A tab opened in the background has no frames to play the intro with.
    if (document.hidden) return;
    var entry = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
    if (entry && entry.type !== 'navigate') return;
    if (document.referrer) {
      try { if (new URL(document.referrer).origin === location.origin) return; } catch (error) { /* an unreadable referrer counts as outside */ }
    }
    root.classList.add('is-intro');
    // If assets/home.mjs never takes over, the page shows itself after a few seconds.
    setTimeout(function () {
      if (!root.classList.contains('is-intro-running')) root.classList.remove('is-intro');
    }, 2500);
    // The intro itself ends in about five seconds. Past eight, show the page whatever happened.
    setTimeout(function () { root.classList.remove('is-intro'); }, 8000);
  } catch (error) {
    document.documentElement.classList.remove('is-intro');
  }
})();
