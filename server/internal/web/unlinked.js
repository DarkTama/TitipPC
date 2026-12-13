// The page a phone lands on when it is not linked. It links itself, in this browser:
// scan the PC's QR with the camera inside the page, or type the 6-digit code.
// The cookie that results belongs to this browser, which is the point.

import { loadI18n, t } from "/v/assets/js/i18n.js";
import { mountPrefs } from "/v/assets/js/prefs.js";
import { parseLinkText, codeDigits } from "/v/assets/js/linkcore.js";
import { peek, redeem, REDIRECT_MS } from "/v/assets/js/linkflow.js";
import { startScan } from "/v/assets/js/scanner.js";
import { unlinkedLayout, installButtonAfterLink } from "/v/assets/js/unlinkedlayout.js";
import { createStatusPoller, formatScanTime } from "/v/assets/js/linkstatus.js";
import { captureInstallPrompt, isStandalone, isIOSDevice } from "/v/assets/chat/js/install.js";

await loadI18n();
mountPrefs(); // the same theme and language buttons as login and enroll

const $ = (id) => document.getElementById(id);
const status = $("status");
const codeError = $("codeError");
const views = ["choose", "scanner", "codeForm", "form", "done", "statusScreen"];
let stopScan = null;
let cred = null;      // { token } or { code } once peek said yes
let childName = "";
const installer = captureInstallPrompt(window);
const env = { standalone: isStandalone(window), isIOS: isIOSDevice(navigator) };

const layout = unlinkedLayout(env);

function show(name) {
  // An iPhone Safari tab only shows the install steps (see unlinkedlayout.js).
  if (!layout.controls && name !== "done" && name !== "statusScreen") name = null;
  for (const v of views) $(v).hidden = v !== name;
  const quiet = name === "done" || name === "statusScreen";
  $("iosSteps").hidden = !layout.iosSteps || quiet;
  $("note").hidden = name !== "choose" || !layout.controls; // only on the first screen, never while typing a code
  $("title").hidden = name === "statusScreen";
}

function say(text, isError) {
  status.textContent = text;
  status.hidden = !text;
  status.className = isError ? "notice notice-error" : "muted";
}

// A mistake in the code field sits right under the field, announced by its live region.
function fieldError(text) {
  codeError.textContent = text || "";
  $("code").setAttribute("aria-invalid", text ? "true" : "false");
}

function endScan() {
  if (stopScan) { stopScan(); stopScan = null; }
}

// Camera not usable: say so in one line and put the cursor in the code field.
function fallbackToCode(key) {
  endScan();
  show("codeForm");
  say(t(key), false);
  $("code").focus();
}

async function begin(c) {
  say(t("link.loading"), false);
  const p = await peek(c);
  if (!p.ok) {
    if (c.code) { // a typed code stays in its field with the reason under it
      cred = null;
      say("", false);
      show("codeForm");
      fieldError(t(p.key));
      $("code").focus();
      return;
    }
    cred = null;
    show("choose");
    say(t(p.key), true);
    return;
  }
  fieldError("");
  cred = c;
  childName = p.childName;
  say("", false);
  $("ask").textContent = t("link.ask", { name: childName });
  $("deviceName").value = p.deviceName;
  show("form");
}

$("scanBtn").addEventListener("click", async () => {
  say("", false);
  show("scanner");
  try {
    stopScan = await startScan($("video"), (text) => {
      const token = parseLinkText(text, location.origin);
      if (!token) { say(t("unlinked.notOurs"), true); return false; }
      // The camera is off from here on; peek runs on the token alone.
      queueMicrotask(() => { stopScan = null; begin({ token }); });
      return true;
    });
  } catch (e) {
    fallbackToCode(e && e.name === "NotAllowedError" ? "unlinked.camDenied"
      : e && e.name === "NotFoundError" ? "unlinked.camNone" : "unlinked.camUnsupported");
  }
});

$("cancelScan").addEventListener("click", () => {
  endScan();
  say("", false);
  show("choose");
});

$("codeBtn").addEventListener("click", () => {
  say("", false);
  fieldError("");
  show("codeForm");
  $("code").focus();
});

$("codeBack").addEventListener("click", () => {
  fieldError("");
  show("choose");
});
$("code").addEventListener("input", () => fieldError(""));

$("codeForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const code = codeDigits($("code").value);
  if (!code) { fieldError(t("link.codeFormat")); $("code").focus(); return; }
  $("codeGo").disabled = true;
  await begin({ code });
  $("codeGo").disabled = false;
});

$("form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const go = $("go");
  go.disabled = true;
  go.textContent = t("link.working");
  const out = await redeem(cred, $("deviceName").value);
  go.disabled = false;
  go.textContent = t("link.button");
  if (!out.ok) {
    cred = null;
    show("choose");
    say(t(out.key), true);
    return;
  }
  if (out.pending) {
    // The server now holds the request; the status screen asks it what became of it.
    say("", false);
    await watchStatus();
    return;
  }
  show("done");
  say(t("link.done", { name: childName }), false);
  // The install button needs the browser's prompt, which may arrive late: look now and once more.
  const offer = () => { $("installBtn").hidden = !installButtonAfterLink({ hasPrompt: installer.has(), ...env }); };
  offer();
  window.addEventListener("beforeinstallprompt", () => setTimeout(offer, 0));
  $("installBtn").addEventListener("click", async () => { await installer.prompt(); offer(); });
  setTimeout(() => location.replace("/"), installer.has() ? REDIRECT_MS * 4 : REDIRECT_MS);
});

window.addEventListener("pagehide", endScan);
document.addEventListener("visibilitychange", () => { if (document.hidden) endScan(); });

// ---- the status screen: the server decides what this phone shows ----

async function fetchStatus() {
  const res = await fetch("/api/vps/link/status", { credentials: "same-origin", cache: "no-store" });
  if (!res.ok) return null;
  return res.json();
}

function renderStatus(v) {
  if (v.mode === "scanner") { // the request is gone (or never was): back to linking
    show("choose");
    say("", false);
    return;
  }
  if (v.mode !== "status") return; // "home": the poller is about to navigate
  endScan();
  say("", false);
  show("statusScreen");
  const waiting = v.status === "pending";
  $("stTitle").textContent = t(v.titleKey);
  $("stTitle").hidden = waiting; // while waiting, the pulsing line below says it
  $("stPendingText").textContent = t(v.titleKey);
  $("stPending").hidden = !waiting;
  $("stHint").hidden = !waiting;
  $("cancelReq").hidden = !waiting;
  const child = $("stChild");
  child.textContent = v.childName ? t("link.status.child", { name: v.childName }) : "";
  child.hidden = !v.childName;
  const when = formatScanTime(v.createdAt, document.documentElement.lang);
  $("stTime").textContent = when ? t("link.status.scanned", { when }) : "";
  $("stTime").hidden = !when;
  $("stReason").textContent = v.reason ? t("link.status.reason", { reason: v.reason }) : "";
  $("stReason").hidden = !v.reason;
  $("retryBtn").hidden = !v.retry;
}

const poller = createStatusPoller({
  fetchStatus,
  render: renderStatus,
  navigate: (path) => location.replace(path),
  isHidden: () => document.hidden,
});

// Ask once, then keep asking while a request is pending and this page is visible.
async function watchStatus(first) {
  if (first === undefined) {
    try { first = await fetchStatus(); } catch (e) { first = null; }
  }
  poller.start(first || { status: "unlinked" });
}

$("retryBtn").addEventListener("click", async () => {
  poller.stop();
  $("retryBtn").disabled = true;
  try {
    // The device cookie is HttpOnly: the server drops it for a request that has ended.
    await fetch("/api/vps/link/reset", { method: "POST", credentials: "same-origin" });
  } catch (e) { /* offline: the next visit asks again */ }
  $("retryBtn").disabled = false;
  show("choose");
  say("", false);
});

// "Batalkan permintaan": the server withdraws the pending device (the admin's card closes) and
// drops the cookie; the phone goes back to the first screen.
$("cancelReq").addEventListener("click", async () => {
  poller.stop();
  $("cancelReq").disabled = true;
  try {
    await fetch("/api/vps/link/cancel", { method: "POST", credentials: "same-origin" });
  } catch (e) { /* offline: the request stays; the next visit asks again */ }
  $("cancelReq").disabled = false;
  show("choose");
  say("", false);
});

document.addEventListener("visibilitychange", () => poller.visibility());

// First paint: a phone whose cookie is a pending, declined, expired or superseded request
// gets the status screen, never a fresh scanner.
say(t("link.status.loading"), false);
for (const v of views) $(v).hidden = true;
$("title").hidden = true;
$("note").hidden = true;
$("iosSteps").hidden = true;
await watchStatus();
