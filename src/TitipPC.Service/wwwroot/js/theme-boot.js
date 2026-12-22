// Runs synchronously in <head>, before the first paint: applies the saved theme so a dark choice
// does not flash light, and marks the page as scripted (login.css uses .js). A classic script in a
// file, not inline, so it passes the VPS's CSP (default-src 'self').
(function () {
  document.documentElement.classList.add('js');
  try {
    var m = localStorage.getItem('pc.theme');
    if (m === 'light' || m === 'dark') document.documentElement.dataset.theme = m;
  } catch (e) { /* storage blocked: the system theme applies */ }
})();
