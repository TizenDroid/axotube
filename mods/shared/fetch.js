import { scheduleTimeout } from "./scheduler.js";
// Shared fetch helpers. Network-calling features (DeArrow, SponsorBlock,
// web config, updater) reuse this deadline wrapper. The Promise.race deadline
// is intentional: old Tizen may expose fetch without abortable-fetch
// support, so AbortController alone is not a reliable timeout there.

export var FETCH_TIMEOUT = 5000;

function createCallerAbortError(signal) {
  if (signal && signal.reason !== undefined) return signal.reason;
  try {
    if (typeof DOMException === "function") {
      return new DOMException("The operation was aborted.", "AbortError");
    }
  } catch (e) {}
  var err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

export function createFetchWithTimeout(timeout) {
  return function (url, options) {
    var opts = options || {};
    var callerSignal = opts && opts.signal ? opts.signal : null;
    if (callerSignal && callerSignal.aborted) {
      return Promise.reject(createCallerAbortError(callerSignal));
    }

    var controller = null;
    try {
      if (typeof AbortController === "function") controller = new AbortController();
    } catch (e) {}

    var onCallerAbort = null;
    var callerAbortPromise = null;
    if (callerSignal) {
      callerAbortPromise = new Promise(function (_, reject) {
        onCallerAbort = function () {
          try {
            if (controller) controller.abort();
          } catch (e) {}
          reject(createCallerAbortError(callerSignal));
        };
        if (callerSignal.aborted) {
          onCallerAbort();
        } else if (typeof callerSignal.addEventListener === "function") {
          try {
            callerSignal.addEventListener("abort", onCallerAbort);
          } catch (e) {}
        }
      });
    }

    var requestOptions = opts;
    if (controller) {
      requestOptions = {};
      for (var key in opts) {
        if (Object.prototype.hasOwnProperty.call(opts, key)) {
          requestOptions[key] = opts[key];
        }
      }
      requestOptions.signal = controller.signal;
    }

    var timeoutId = null;
    var timeoutPromise = new Promise(function (_, reject) {
      timeoutId = scheduleTimeout(function () {
        try {
          if (controller) controller.abort();
        } catch (e) {}
        reject(new Error("Fetch timed out after " + timeout + "ms"));
      }, timeout);
    });

    var cleanup = function () {
      if (typeof timeoutId === "function") {
        timeoutId();
        timeoutId = null;
      }
      if (callerSignal && onCallerAbort && typeof callerSignal.removeEventListener === "function") {
        try {
          callerSignal.removeEventListener("abort", onCallerAbort);
        } catch (e) {}
        onCallerAbort = null;
      }
    };

    var raceList = [fetch(url, requestOptions), timeoutPromise];
    if (callerAbortPromise) raceList.push(callerAbortPromise);

    return Promise.race(raceList).then(
      function (res) {
        cleanup();
        return res;
      },
      function (err) {
        cleanup();
        throw err;
      }
    );
  };
}

export var fetchWithTimeout = createFetchWithTimeout(FETCH_TIMEOUT);
