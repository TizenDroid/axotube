// Developer access on the TV: the question the viewer answers, the settings entry, and
// running code in this page when there is no debugger session (service/devAccess.js).
import { getServiceUrl } from "../core/runtimeState.js";
import { nativeJSONStringify } from "../config.js";
import { fetchWithTimeout } from "../shared/fetch.js";
import { hasNativeResolver } from "../shared/nativeCommand.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { t } from "../translations/t.js";
import { buttonItem, overlayPanelItemListRenderer, showModal, showToast } from "../ui/ytUI.js";

const SERVICE_URL = "http://127.0.0.1:8090";
const JOB_POLL_MS = 1000;
const MAX_ANSWER_CHARS = 256 * 1024;

let askedId = null;
let jobBaseUrl = null;
let jobTimer = null;

function post(url, body) {
  return fetchWithTimeout(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: nativeJSONStringify(body),
  });
}

function serviceBaseUrl() {
  return (getServiceUrl() || SERVICE_URL).replace(/\/+$/, "");
}

function choice(title, icon, value) {
  const commands = [{ signalAction: { signal: "POPUP_BACK" } }];
  if (value) commands.unshift({ customAction: { action: "AXO_DEV_ACCESS_SET", parameters: value } });
  return buttonItem({ title }, { icon }, commands);
}

// The safe answer is selected first, so a stray OK press never allows anything.
function askViewer(id) {
  showModal(
    { title: t("devAccess.requestTitle"), subtitle: t("devAccess.requestSubtitle") },
    overlayPanelItemListRenderer(
      [
        choice(t("devAccess.deny"), "CLOSE", { action: "off" }),
        choice(t("devAccess.allow"), "CHECK_BOX", { action: "on", id }),
      ],
      0,
    ),
    // An own id per question: YouTube keeps a window with a known id where it is, so a
    // question left open under the settings would hide the next one.
    `axo-dev-access-${id}`,
  );
}

// The settings entry.
export function showDevAccess() {
  return fetchWithTimeout(`${serviceBaseUrl()}/api/dev-access`)
    .then((res) => {
      if (!res.ok) throw new Error(`developer access HTTP ${res.status}`);
      return res.json();
    })
    .then((status) => {
      const on = status.state === "on";
      const subtitle = on
        ? t("devAccess.minutesLeft", { minutes: Math.ceil(status.remainingMs / 60000) })
        : t("devAccess.menuSubtitle");
      showModal(
        { title: t("settings.devAccess.title"), subtitle },
        overlayPanelItemListRenderer(
          on
            ? [choice(t("devAccess.keepOn"), "CHECK_BOX"), choice(t("devAccess.turnOff"), "CLOSE", { action: "off" })]
            : [choice(t("devAccess.keepOff"), "CLOSE"), choice(t("devAccess.allow"), "CHECK_BOX", { action: "on" })],
          0,
        ),
        `axo-dev-access-menu-${Date.now()}`,
      );
    })
    .catch(() => showToast(t("app.name"), t("devAccess.unavailable")));
}

export function setDevAccess(value) {
  const baseUrl = serviceBaseUrl();
  return post(`${baseUrl}/api/dev-access`, value)
    .then((res) => {
      if (res.status === 409) {
        showToast(t("app.name"), t("devAccess.ended"));
        return;
      }
      if (!res.ok) throw new Error(`developer access HTTP ${res.status}`);
      return res.json().then((status) => {
        showToast(t("app.name"), t(status.state === "on" ? "devAccess.on" : "devAccess.off"));
        handleDevAccessStatus(baseUrl, status);
      });
    })
    .catch(() => showToast(t("app.name"), t("devAccess.unavailable")));
}

// Called with every command poll. status is missing while developer access is off.
export function handleDevAccessStatus(baseUrl, status) {
  if (status && status.state === "pending" && status.id !== askedId && hasNativeResolver()) {
    askedId = status.id;
    askViewer(status.id);
  }
  if (status && status.state === "on" && status.viaPage) {
    jobBaseUrl = baseUrl;
    if (!jobTimer) jobTimer = scheduleTimeout(pollJob, 0);
  } else {
    stopJobs();
  }
}

function stopJobs() {
  jobBaseUrl = null;
  if (typeof jobTimer === "function") jobTimer();
  jobTimer = null;
}

function pollJob() {
  const baseUrl = jobBaseUrl;
  if (!baseUrl) return;
  fetchWithTimeout(`${baseUrl}/api/dev-access/job`)
    .then((res) => (res.ok ? res.json() : { active: false }))
    .then((job) => {
      if (!job.active) {
        stopJobs();
        return;
      }
      if (job.id) runJob(baseUrl, job);
      if (jobBaseUrl) jobTimer = scheduleTimeout(pollJob, JOB_POLL_MS);
    })
    // The next command poll starts this again if it is still on.
    .catch(stopJobs);
}

function runJob(baseUrl, job) {
  new Promise((resolve) => resolve((0, eval)(job.code)))
    .then((value) => {
      const json = nativeJSONStringify(value);
      if (json && json.length > MAX_ANSWER_CHARS) throw new Error("The answer is larger than 256 KB");
      return { id: job.id, ok: true, type: typeof value, json: json || "null" };
    })
    .catch((err) => ({ id: job.id, ok: false, error: String((err && err.stack) || err).slice(0, 4000) }))
    .then((answer) => post(`${baseUrl}/api/dev-access/result`, answer))
    .catch(() => {});
}
