/**
 * polyfills.js - browser-API polyfills for Tizen 4 (Chromium 47 / 56).
 *
 * Covers APIs that core-js does NOT polyfill (DOM/browser-runtime APIs):
 *   - globalThis
 *   - NodeList.forEach / HTMLCollection.forEach
 *   - EventTarget (constructable, instanceof-safe, once & handleEvent support)
 *   - AbortController / AbortSignal (with any, abort, timeout, reason, onabort, throwIfAborted)
 *   - CustomEvent (constructable)
 *   - Promise.prototype.finally
 *   - Promise.allSettled
 *   - Array.prototype.flat / flatMap
 *   - String.prototype.replaceAll
 *   - Object.entries / Object.values / Object.fromEntries
 *   - queueMicrotask
 *   - Element.prototype.closest / matches
 *   - performance.timeOrigin
 *   - ClientRect.prototype.x / y
 *   - Node.prototype.isConnected
 *   - PointerEvent fallback
 *   - Intl.Locale (minimal)
 *   - ES2015-ES2017 built-ins called directly by the app bundle
 *
 * Every polyfill is installed only when the engine lacks the feature, so modern engines
 * keep their own implementation. Methods are defined non-enumerable: a plain assignment
 * to a prototype would show up in for...in loops over arrays and strings in app code.
 *
 * This file must be imported BEFORE any application module.
 * It is intentionally written in plain ES5 so Babel/Terser cannot break it.
 */

/* eslint-disable no-var, prefer-arrow-callback, no-prototype-builtins */
'use strict';

// Defines a method or value without making it enumerable, like the built-ins themselves.
function defineHidden(target, name, value) {
  Object.defineProperty(target, name, { value: value, writable: true, configurable: true, enumerable: false });
}

// -----------------------------------------------------------------------------
// globalThis
// -----------------------------------------------------------------------------
(function () {
  if (typeof globalThis !== 'undefined') return;
  try {
    // W3C trick - works in strict mode
    Object.defineProperty(Object.prototype, '__globalThis__', {
      get: function () { return this; },
      configurable: true
    });
    /* global __globalThis__ */
    __globalThis__.globalThis = __globalThis__; // eslint-disable-line no-undef
    delete Object.prototype.__globalThis__;
  } catch (_e) {
    // Fallback where Object.prototype cannot take the getter. Every block below uses
    // window, so the page always has it.
    window.globalThis = window;
  }
}());

// -----------------------------------------------------------------------------
// NodeList.forEach / HTMLCollection.forEach
// Chrome 47 (Tizen 4) does not have these; they were added in Chrome 51.
// -----------------------------------------------------------------------------
(function () {
  var hasIter = typeof Symbol === 'function' && !!Symbol.iterator && typeof Array.prototype[Symbol.iterator] === 'function';
  if (window.NodeList && window.NodeList.prototype) {
    if (!window.NodeList.prototype.forEach) {
      defineHidden(window.NodeList.prototype, 'forEach', Array.prototype.forEach);
    }
    if (hasIter && !window.NodeList.prototype[Symbol.iterator]) {
      defineHidden(window.NodeList.prototype, Symbol.iterator, Array.prototype[Symbol.iterator]);
    }
  }
  if (window.HTMLCollection && window.HTMLCollection.prototype) {
    if (!window.HTMLCollection.prototype.forEach) {
      defineHidden(window.HTMLCollection.prototype, 'forEach', Array.prototype.forEach);
    }
    if (hasIter && !window.HTMLCollection.prototype[Symbol.iterator]) {
      defineHidden(window.HTMLCollection.prototype, Symbol.iterator, Array.prototype[Symbol.iterator]);
    }
  }
}());

// -----------------------------------------------------------------------------
// EventTarget - Safe Constructable Polyfill
// Older Tizen browsers ship EventTarget as a non-constructable interface.
// config.js does:  export const configChangeEmitter = new EventTarget();
//
// IMPORTANT: If EventTarget exists natively we must NOT replace its prototype,
// because it is the foundation of the DOM prototype chain (Node, Element, etc.
// inherit from it). Replacing the prototype destroys instanceof checks and
// causes "Illegal Invocation" crashes in YouTube's core routing logic.
// Using Object.create(EventTargetFacade.prototype) ensures both
// `new EventTarget() instanceof EventTarget` and `document instanceof EventTarget`
// are true while avoiding native method invocation on facade instances.
// -----------------------------------------------------------------------------
(function () {
  var NativeEventTarget = window.EventTarget;
  if (typeof NativeEventTarget !== 'undefined') {
    try {
      new NativeEventTarget();
      return; // Already constructable - nothing to do
    } catch (_e) {
      /* Exists but throws on new. Apply non-destructive constructable facade. */
    }
  }

  function isValidListener(cb) {
    return typeof cb === 'function' || (cb !== null && typeof cb === 'object' && typeof cb.handleEvent === 'function');
  }

  function EventTargetFacade() {
    var inst = Object.create(EventTargetFacade.prototype);
    var listeners = {};

    defineHidden(inst, 'addEventListener', function addEventListener(type, cb, opts) {
      if (!isValidListener(cb)) return;
      var key = String(type);
      if (!listeners[key]) listeners[key] = [];
      var list = listeners[key];
      for (var i = 0; i < list.length; i++) {
        if (list[i].cb === cb) return;
      }
      var once = !!(opts && typeof opts === 'object' && opts.once);
      list.push({ cb: cb, once: once });
    });

    defineHidden(inst, 'removeEventListener', function removeEventListener(type, cb) {
      var list = listeners[String(type)];
      if (!list) return;
      for (var i = 0; i < list.length; i++) {
        if (list[i].cb === cb) {
          list.splice(i, 1);
          return;
        }
      }
    });

    defineHidden(inst, 'dispatchEvent', function dispatchEvent(event) {
      var type = event && event.type;
      var list = type ? listeners[String(type)] : null;
      if (list && list.length) {
        var snap = list.slice();
        for (var i = 0; i < snap.length; i++) {
          var entry = snap[i];
          if (entry.once) {
            var idx = list.indexOf(entry);
            if (idx !== -1) list.splice(idx, 1);
          }
          try {
            if (typeof entry.cb === 'function') {
              entry.cb.call(inst, event);
            } else if (entry.cb && typeof entry.cb.handleEvent === 'function') {
              entry.cb.handleEvent(event);
            }
          } catch (err) {
            console.error(err);
          }
        }
      }
      return !(event && event.defaultPrevented);
    });

    return inst;
  }

  if (NativeEventTarget && NativeEventTarget.prototype) {
    EventTargetFacade.prototype = NativeEventTarget.prototype;
  }
  try {
    window.EventTarget = EventTargetFacade;
  } catch (_assignErr) {
    try {
      Object.defineProperty(window, 'EventTarget', {
        value: EventTargetFacade,
        writable: true,
        configurable: true,
        enumerable: false
      });
    } catch (_defErr) {}
  }
}());

// -----------------------------------------------------------------------------
// AbortController / AbortSignal
// Covers full polyfill on Chrome 47-65 AND patches missing static/prototype
// methods (AbortSignal.any, abort, timeout, throwIfAborted) on Chrome 66-115.
// -----------------------------------------------------------------------------
(function () {
  function createAbortError(message, name) {
    try {
      if (typeof window.DOMException === 'function') {
        return new window.DOMException(message, name);
      }
    } catch (_e) {}
    var err = new Error(message);
    err.name = name;
    return err;
  }

  function resolveAbortReason(reason) {
    return reason !== undefined ? reason : createAbortError('The operation was aborted.', 'AbortError');
  }

  function resolveTimeoutReason() {
    return createAbortError('The operation timed out.', 'TimeoutError');
  }

  function isValidListener(cb) {
    return typeof cb === 'function' || (cb !== null && typeof cb === 'object' && typeof cb.handleEvent === 'function');
  }

  function toArray(iterable) {
    if (iterable === null || iterable === undefined) {
      throw new TypeError('AbortSignal.any requires an iterable');
    }
    if (Array.isArray(iterable)) return iterable.slice();
    var out = [];
    if (typeof Symbol !== 'undefined' && iterable[Symbol.iterator]) {
      var it = iterable[Symbol.iterator]();
      var step = it.next();
      while (!step.done) {
        out.push(step.value);
        step = it.next();
      }
      return out;
    }
    var len = Object(iterable).length >>> 0;
    for (var i = 0; i < len; i++) out.push(iterable[i]);
    return out;
  }

  function abortControllerWithReason(ctrl, reason) {
    var r = resolveAbortReason(reason);
    try {
      ctrl.abort(r);
    } catch (_e) {
      ctrl.abort();
    }
    if (ctrl.signal && ctrl.signal.reason === undefined) {
      try {
        Object.defineProperty(ctrl.signal, 'reason', {
          value: r,
          writable: false,
          configurable: true,
          enumerable: false
        });
      } catch (_e2) {}
    }
  }

  var abortControllerPolyfilled = false;
  if (typeof window.AbortController === 'undefined') {
    abortControllerPolyfilled = true;
    function AbortSignalPolyfill() {
      this.aborted = false;
      this.reason = undefined;
      this.onabort = null;
      this._cbs = [];
    }

    defineHidden(AbortSignalPolyfill.prototype, 'addEventListener', function addEventListener(type, cb, opts) {
      if (type !== 'abort' || !isValidListener(cb)) return;
      for (var i = 0; i < this._cbs.length; i++) {
        if (this._cbs[i].cb === cb) return;
      }
      var once = !!(opts && typeof opts === 'object' && opts.once);
      this._cbs.push({ cb: cb, once: once });
    });

    defineHidden(AbortSignalPolyfill.prototype, 'removeEventListener', function removeEventListener(type, cb) {
      if (type !== 'abort') return;
      for (var i = 0; i < this._cbs.length; i++) {
        if (this._cbs[i].cb === cb) {
          this._cbs.splice(i, 1);
          return;
        }
      }
    });

    defineHidden(AbortSignalPolyfill.prototype, 'dispatchEvent', function dispatchEvent(evt) {
      if (!evt || evt.type !== 'abort') return !(evt && evt.defaultPrevented);
      try { evt.target = this; } catch (_e) {}
      try { evt.currentTarget = this; } catch (_e2) {}
      if (typeof this.onabort === 'function') {
        try { this.onabort.call(this, evt); } catch (err) { console.error(err); }
      }
      var snap = this._cbs.slice();
      for (var i = 0; i < snap.length; i++) {
        var entry = snap[i];
        if (entry.once) {
          var idx = this._cbs.indexOf(entry);
          if (idx !== -1) this._cbs.splice(idx, 1);
        }
        try {
          if (typeof entry.cb === 'function') {
            entry.cb.call(this, evt);
          } else if (entry.cb && typeof entry.cb.handleEvent === 'function') {
            entry.cb.handleEvent(evt);
          }
        } catch (err2) {
          console.error(err2);
        }
      }
      return !(evt && evt.defaultPrevented);
    });

    defineHidden(AbortSignalPolyfill.prototype, 'throwIfAborted', function throwIfAborted() {
      if (this.aborted) {
        throw (this.reason !== undefined ? this.reason : resolveAbortReason(undefined));
      }
    });

    function AbortControllerPolyfill() {
      this.signal = new AbortSignalPolyfill();
    }

    defineHidden(AbortControllerPolyfill.prototype, 'abort', function abort(reason) {
      if (this.signal.aborted) return;
      this.signal.aborted = true;
      this.signal.reason = resolveAbortReason(reason);
      this.signal.dispatchEvent({
        type: 'abort',
        bubbles: false,
        cancelable: false,
        defaultPrevented: false,
        target: this.signal,
        currentTarget: this.signal
      });
    });

    if (typeof window.AbortSignal === 'undefined') {
      window.AbortSignal = AbortSignalPolyfill;
    }
    window.AbortController = AbortControllerPolyfill;
  }

  // Patch missing modern AbortSignal methods onto both polyfilled and native
  // AbortSignal (Chrome 66-115 lack AbortSignal.any, abort, timeout, throwIfAborted).
  var AS = window.AbortSignal;
  var AC = window.AbortController;
  if (AS && AS.prototype && typeof AC === 'function') {
    if (typeof AS.prototype.throwIfAborted !== 'function') {
      defineHidden(AS.prototype, 'throwIfAborted', function throwIfAborted() {
        if (this.aborted) {
          throw (this.reason !== undefined ? this.reason : resolveAbortReason(undefined));
        }
      });
    }

    if (typeof AS.abort !== 'function') {
      defineHidden(AS, 'abort', function abortStatic(reason) {
        var ctrl = new AC();
        abortControllerWithReason(ctrl, reason);
        return ctrl.signal;
      });
    }

    if (typeof AS.timeout !== 'function') {
      defineHidden(AS, 'timeout', function timeoutStatic(ms) {
        var ctrl = new AC();
        var delay = Number(ms);
        if (!isFinite(delay) || delay < 0) delay = 0;
        setTimeout(function () {
          abortControllerWithReason(ctrl, resolveTimeoutReason());
        }, delay);
        return ctrl.signal;
      });
    }

    if (typeof AS.any !== 'function') {
      defineHidden(AS, 'any', function anyStatic(signals) {
        var list = toArray(signals);
        var ctrl = new AC();
        var i;
        for (i = 0; i < list.length; i++) {
          var sig = list[i];
          if (sig && sig.aborted) {
            abortControllerWithReason(ctrl, sig.reason);
            return ctrl.signal;
          }
        }
        var bound = [];
        function cleanup() {
          for (var j = 0; j < bound.length; j++) {
            try {
              bound[j].signal.removeEventListener('abort', bound[j].fn);
            } catch (_e) {}
          }
          bound.length = 0;
        }
        for (i = 0; i < list.length; i++) {
          (function (s) {
            if (!s || typeof s.addEventListener !== 'function') return;
            var onAbort = function () {
              cleanup();
              abortControllerWithReason(ctrl, s.reason);
            };
            bound.push({ signal: s, fn: onAbort });
            s.addEventListener('abort', onAbort, { once: true });
          }(list[i]));
        }
        return ctrl.signal;
      });
    }
  }

  // Wrap native fetch() and Request on Chrome < 66 where AbortController was
  // polyfilled, so AbortSignal aborts reject immediately and pre-aborted
  // signals never fire a network request.
  if (abortControllerPolyfilled && typeof window.fetch === 'function' && !window.fetch.__axotubeAbortFetchWrapped) {
    var origFetch = window.fetch;
    var wrappedFetch = function fetchWithAbortSignal(input, init) {
      var signal = (init && init.signal) || (input && typeof input === 'object' && input.signal) || null;
      if (!signal) {
        return origFetch.apply(this, arguments);
      }
      if (signal.aborted) {
        return Promise.reject(resolveAbortReason(signal.reason));
      }
      var args = Array.prototype.slice.call(arguments);
      var self = this;
      return new Promise(function (resolve, reject) {
        var settled = false;
        function cleanup() {
          if (typeof signal.removeEventListener === 'function') {
            try {
              signal.removeEventListener('abort', onAbort);
            } catch (_e) {}
          }
        }
        function onAbort() {
          if (settled) return;
          settled = true;
          cleanup();
          reject(resolveAbortReason(signal.reason));
        }
        if (typeof signal.addEventListener === 'function') {
          try {
            signal.addEventListener('abort', onAbort, { once: true });
          } catch (_e2) {}
        }
        var reqPromise;
        try {
          reqPromise = origFetch.apply(self, args);
        } catch (syncErr) {
          if (!settled) {
            settled = true;
            cleanup();
            reject(syncErr);
          }
          return;
        }
        Promise.resolve(reqPromise).then(
          function (res) {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(res);
          },
          function (err) {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
          }
        );
      });
    };
    defineHidden(wrappedFetch, '__axotubeAbortFetchWrapped', true);
    window.fetch = wrappedFetch;
  }

  if (abortControllerPolyfilled && typeof window.Request === 'function' && !window.Request.__axotubeAbortRequestWrapped) {
    var OrigRequest = window.Request;
    var WrappedRequest = function RequestWithAbortSignal(input, init) {
      var req = arguments.length > 1 ? new OrigRequest(input, init) : new OrigRequest(input);
      var sig = (init && init.signal) || (input && typeof input === 'object' && input.signal) || null;
      if (sig && req && req.signal !== sig) {
        try {
          Object.defineProperty(req, 'signal', {
            value: sig,
            writable: false,
            configurable: true,
            enumerable: false
          });
        } catch (_e) {}
      }
      return req;
    };
    if (OrigRequest.prototype) {
      WrappedRequest.prototype = OrigRequest.prototype;
    }
    defineHidden(WrappedRequest, '__axotubeAbortRequestWrapped', true);
    window.Request = WrappedRequest;
  }
}());

// -----------------------------------------------------------------------------
// CustomEvent - constructable polyfill
// config.js:  new CustomEvent('configChange', { detail: { key, value } })
// -----------------------------------------------------------------------------
(function () {
  if (typeof CustomEvent === 'function') return;

  function CustomEventPolyfill(type, params) {
    params = params || {};
    var bubbles    = !!params.bubbles;
    var cancelable = !!params.cancelable;
    var detail     = params.detail !== undefined ? params.detail : null;
    var evt;
    try {
      evt = document.createEvent('CustomEvent');
      evt.initCustomEvent(type, bubbles, cancelable, detail);
    } catch (_e) {
      evt = document.createEvent('Event');
      evt.initEvent(type, bubbles, cancelable);
      evt.detail = detail;
    }
    return evt;
  }

  if (window.Event && window.Event.prototype) {
    CustomEventPolyfill.prototype = window.Event.prototype;
  }
  window.CustomEvent = CustomEventPolyfill;
}());

// -----------------------------------------------------------------------------
// Promise.prototype.finally
// adblock.js:  fetch(url, ...).finally(() => clearTimeout(id))
// -----------------------------------------------------------------------------
(function () {
  if (typeof Promise.prototype['finally'] === 'function') return;

  defineHidden(Promise.prototype, 'finally', function finallyPolyfill(onFinally) {
    if (typeof onFinally !== 'function') {
      return this.then(onFinally, onFinally);
    }
    var C = (this && this.constructor && typeof this.constructor.resolve === 'function')
      ? this.constructor
      : Promise;
    return this.then(
      function (value) {
        return C.resolve(onFinally()).then(function () { return value; });
      },
      function (reason) {
        return C.resolve(onFinally()).then(function () { throw reason; });
      }
    );
  });
}());

// -----------------------------------------------------------------------------
// Promise.allSettled
// -----------------------------------------------------------------------------
(function () {
  if (typeof Promise.allSettled === 'function') return;

  defineHidden(Promise, 'allSettled', function allSettledPolyfill(promises) {
    return Promise.all(
      Array.from(promises).map(function (p) {
        return Promise.resolve(p).then(
          function (v) { return { status: 'fulfilled', value: v }; },
          function (r) { return { status: 'rejected',  reason: r }; }
        );
      })
    );
  });
}());

// -----------------------------------------------------------------------------
// Array.prototype.flat
// moreSubtitles.js uses .flat() indirectly via spread / missingLanguages
// -----------------------------------------------------------------------------
(function () {
  if (typeof Array.prototype.flat === 'function') return;

  function flatDeep(arr, depth, result) {
    for (var i = 0; i < arr.length; i++) {
      if (!(i in arr)) continue;
      if (depth > 0 && Array.isArray(arr[i])) {
        flatDeep(arr[i], depth - 1, result);
      } else {
        result.push(arr[i]);
      }
    }
    return result;
  }

  defineHidden(Array.prototype, 'flat', function flatPolyfill(depth) {
    depth = (depth === undefined) ? 1 : Math.floor(depth);
    return flatDeep(this, depth < 0 ? 0 : depth, []);
  });
}());

// -----------------------------------------------------------------------------
// Array.prototype.flatMap
// -----------------------------------------------------------------------------
(function () {
  if (typeof Array.prototype.flatMap === 'function') return;

  defineHidden(Array.prototype, 'flatMap', function flatMapPolyfill(cb, thisArg) {
    return Array.prototype.map.call(this, cb, thisArg).flat(1);
  });
}());

// -----------------------------------------------------------------------------
// String.prototype.replaceAll
// -----------------------------------------------------------------------------
(function () {
  if (typeof String.prototype.replaceAll === 'function') return;

  // A global RegExp goes straight to replace. A string is escaped into a global pattern, so the
  // engine applies the spec's replacer arguments (match, position, string) and $-substitutions.
  defineHidden(String.prototype, 'replaceAll', function replaceAllPolyfill(search, replace) {
    if (this === null || this === undefined) {
      throw new TypeError('String.prototype.replaceAll called on null or undefined');
    }
    if (Object.prototype.toString.call(search) === '[object RegExp]') {
      if (!search.global) throw new TypeError('replaceAll must be called with a global RegExp');
      return String(this).replace(search, replace);
    }
    var escaped = String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return String(this).replace(new RegExp(escaped, 'g'), replace);
  });
}());

// -----------------------------------------------------------------------------
// Object.entries / Object.values
// Chrome 47 (Tizen 4) lacks these; shipped natively in Chrome 54.
// -----------------------------------------------------------------------------
(function () {
  if (typeof Object.values !== 'function') {
    defineHidden(Object, 'values', function valuesPolyfill(obj) {
      var keys = Object.keys(obj);
      var out = [];
      for (var i = 0; i < keys.length; i++) out.push(obj[keys[i]]);
      return out;
    });
  }

  if (typeof Object.entries !== 'function') {
    defineHidden(Object, 'entries', function entriesPolyfill(obj) {
      var keys = Object.keys(obj);
      var out = [];
      for (var i = 0; i < keys.length; i++) out.push([keys[i], obj[keys[i]]]);
      return out;
    });
  }
}());

// -----------------------------------------------------------------------------
// Object.fromEntries
// settings.js uses Object.fromEntries(...)
// -----------------------------------------------------------------------------
(function () {
  if (typeof Object.fromEntries === 'function') return;

  // Consumes any iterable of [key, value] pairs (arrays, Maps, generators), as the spec does.
  defineHidden(Object, 'fromEntries', function fromEntriesPolyfill(iterable) {
    if (iterable === null || iterable === undefined) throw new TypeError('Object.fromEntries requires an iterable');
    var obj = {};
    function assignPair(pair) {
      if (pair === null || (typeof pair !== 'object' && typeof pair !== 'function')) {
        throw new TypeError('Iterator value is not an entry object');
      }
      Object.defineProperty(obj, pair[0], {
        value: pair[1],
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
    var hasSymbolIter = typeof Symbol === 'function' && !!Symbol.iterator;
    if (hasSymbolIter) {
      var iterFn = iterable[Symbol.iterator];
      if (typeof iterFn !== 'function') {
        throw new TypeError('Object.fromEntries argument is not iterable');
      }
      var iterator = iterFn.call(iterable);
      var step = iterator.next();
      while (!step.done) {
        assignPair(step.value);
        step = iterator.next();
      }
    } else if (Array.isArray(iterable)) {
      for (var i = 0; i < iterable.length; i++) {
        assignPair(iterable[i]);
      }
    } else {
      throw new TypeError('Object.fromEntries argument is not iterable');
    }
    return obj;
  });
}());

// -----------------------------------------------------------------------------
// queueMicrotask
// -----------------------------------------------------------------------------
(function () {
  if (typeof queueMicrotask === 'function') return;
  defineHidden(window, 'queueMicrotask', function queueMicrotaskPolyfill(cb) {
    Promise.resolve()
      .then(cb)
      .catch(function (err) { setTimeout(function () { throw err; }, 0); });
  });
}());

// -----------------------------------------------------------------------------
// performance.timeOrigin (Chrome 47-61)
// -----------------------------------------------------------------------------
(function () {
  if (typeof window.performance === 'undefined' || !window.performance) return;
  if (typeof window.performance.timeOrigin === 'number') return;
  var origin = (window.performance.timing &&
    typeof window.performance.timing.navigationStart === 'number' &&
    window.performance.timing.navigationStart > 0)
    ? window.performance.timing.navigationStart
    : (Date.now() - (typeof window.performance.now === 'function' ? window.performance.now() : 0));
  try {
    Object.defineProperty(window.performance, 'timeOrigin', {
      value: origin,
      writable: false,
      configurable: true,
      enumerable: false
    });
  } catch (_e) {
    try { window.performance.timeOrigin = origin; } catch (_e2) {}
  }
}());

// -----------------------------------------------------------------------------
// ClientRect.prototype.x / y getters (Chrome 47-60)
// -----------------------------------------------------------------------------
(function () {
  if (!window.ClientRect || !window.ClientRect.prototype) return;
  var proto = window.ClientRect.prototype;
  if (!('x' in proto)) {
    try {
      Object.defineProperty(proto, 'x', {
        get: function () { return this.left; },
        configurable: true,
        enumerable: false
      });
    } catch (_e) {}
  }
  if (!('y' in proto)) {
    try {
      Object.defineProperty(proto, 'y', {
        get: function () { return this.top; },
        configurable: true,
        enumerable: false
      });
    } catch (_e2) {}
  }
}());

// -----------------------------------------------------------------------------
// Node.prototype.isConnected getter (Chrome 47-50)
// -----------------------------------------------------------------------------
(function () {
  if (!window.Node || !window.Node.prototype) return;
  if ('isConnected' in window.Node.prototype) return;
  try {
    Object.defineProperty(window.Node.prototype, 'isConnected', {
      get: function () {
        var node = this;
        while (node && node.parentNode) {
          node = node.parentNode;
        }
        var doc = this.ownerDocument || (typeof document !== 'undefined' ? document : null);
        return !!(node && (node === doc || node.nodeType === 9));
      },
      configurable: true,
      enumerable: false
    });
  } catch (_e) {}
}());

// -----------------------------------------------------------------------------
// PointerEvent fallback (Chrome 47-54)
// Prevents ReferenceError in m=main.js SwipeRecognizer on Tizen 4.
// -----------------------------------------------------------------------------
(function () {
  if (typeof window.PointerEvent !== 'undefined') return;
  if (typeof window.MouseEvent !== 'function') return;

  function PointerEventPolyfill(type, params) {
    params = params || {};
    var evt;
    try {
      evt = new window.MouseEvent(type, params);
    } catch (_e) {
      evt = document.createEvent('MouseEvents');
      evt.initMouseEvent(
        type,
        !!params.bubbles,
        !!params.cancelable,
        window,
        params.detail || 0,
        params.screenX || 0,
        params.screenY || 0,
        params.clientX || 0,
        params.clientY || 0,
        !!params.ctrlKey,
        !!params.altKey,
        !!params.shiftKey,
        !!params.metaKey,
        params.button || 0,
        params.relatedTarget || null
      );
    }
    try {
      if (evt.pointerId === undefined) evt.pointerId = params.pointerId !== undefined ? params.pointerId : 0;
      if (evt.pointerType === undefined) evt.pointerType = params.pointerType !== undefined ? String(params.pointerType) : '';
      if (evt.isPrimary === undefined) evt.isPrimary = !!params.isPrimary;
    } catch (_e2) {}
    return evt;
  }

  if (window.MouseEvent.prototype) {
    PointerEventPolyfill.prototype = window.MouseEvent.prototype;
  }
  defineHidden(window, 'PointerEvent', PointerEventPolyfill);
}());

// -----------------------------------------------------------------------------
// Element.prototype.closest  (used by hqThumbnailsFocusObserver.js)
// -----------------------------------------------------------------------------
(function () {
  if (!window.Element) return;
  if (typeof Element.prototype.closest === 'function') return;

  defineHidden(Element.prototype, 'closest', function closestPolyfill(selector) {
    var el = this;
    while (el && el.nodeType === 1) {
      if (el.matches ? el.matches(selector) :
          el.msMatchesSelector ? el.msMatchesSelector(selector) :
          el.webkitMatchesSelector ? el.webkitMatchesSelector(selector) : false) {
        return el;
      }
      el = el.parentElement || el.parentNode;
    }
    return null;
  });
}());

// -----------------------------------------------------------------------------
// Element.prototype.matches  (dependency of closest above)
// -----------------------------------------------------------------------------
(function () {
  if (!window.Element) return;
  var proto = Element.prototype;
  if (typeof proto.matches === 'function') return;
  defineHidden(proto, 'matches', proto.msMatchesSelector ||
                proto.webkitMatchesSelector ||
                function matchesPolyfill(selector) {
                  var matches = (this.document || this.ownerDocument).querySelectorAll(selector);
                  var i = matches.length;
                  while (--i >= 0 && matches.item(i) !== this) { /* empty */ }
                  return i > -1;
                });
}());

// -----------------------------------------------------------------------------
// Intl.Locale - minimal polyfill (Chrome 57 lacks it; ships natively Chrome 74+)
// moreSubtitles.js only ever does: new Intl.Locale('und', { region }).maximize().language
// This is NOT a spec-compliant Intl.Locale; it only supports that one call shape.
// -----------------------------------------------------------------------------
(function () {
  if (typeof Intl === 'undefined') return;
  if (typeof Intl.Locale === 'function') return; // native support present

  var REGION_TO_LANG = {
    US: 'en', GB: 'en', AU: 'en', CA: 'en', IN: 'hi', IE: 'en', NZ: 'en',
    FR: 'fr', DE: 'de', ES: 'es', IT: 'it', PT: 'pt', BR: 'pt', MX: 'es',
    AR: 'es', CO: 'es', CL: 'es', RU: 'ru', UA: 'uk', PL: 'pl', NL: 'nl',
    BE: 'nl', SE: 'sv', NO: 'no', DK: 'da', FI: 'fi', TR: 'tr', GR: 'el',
    CZ: 'cs', SK: 'sk', HU: 'hu', RO: 'ro', BG: 'bg', HR: 'hr', RS: 'sr',
    JP: 'ja', KR: 'ko', VN: 'vi', TH: 'th', ID: 'id', MY: 'ms', PH: 'tl',
    SA: 'ar', AE: 'ar', EG: 'ar', IL: 'he', IR: 'fa', PK: 'ur', BD: 'bn', LK: 'si'
  };

  function IntlLocalePolyfill(tag, opts) {
    opts = opts || {};
    this.language = REGION_TO_LANG[opts.region] || 'en';
  }
  defineHidden(IntlLocalePolyfill.prototype, 'maximize', function maximize() { return this; });
  defineHidden(Intl, 'Locale', IntlLocalePolyfill);
}());

// -----------------------------------------------------------------------------
// ES2015-ES2017 built-ins the app bundle calls directly (Array.prototype.includes,
// find, findIndex; Array.from; Object.assign; String includes and startsWith;
// Number.isFinite, isSafeInteger and the safe-integer constants). Chromium 47 has all
// of these natively, so each is a no-op there. The shims cover engines that lack them.
// -----------------------------------------------------------------------------
(function () {
  var MAX_SAFE = 9007199254740991;

  // Installs a built-in only when the engine has none.
  function defineIfMissing(target, name, value) {
    if (target[name] !== undefined) return;
    defineHidden(target, name, value);
  }

  function sameValueZero(a, b) {
    return a === b || (a !== a && b !== b);
  }

  function rejectRegExp(value, method) {
    if (Object.prototype.toString.call(value) === '[object RegExp]') {
      throw new TypeError('First argument to String.prototype.' + method + ' must not be a regular expression');
    }
  }

  function requireThis(value, method) {
    if (value === null || value === undefined) {
      throw new TypeError('String.prototype.' + method + ' called on null or undefined');
    }
  }

  defineIfMissing(Array.prototype, 'includes', function includesPolyfill(search, fromIndex) {
    var o = Object(this);
    var len = o.length >>> 0;
    var n = Number(fromIndex) || 0;
    var k = n >= 0 ? Math.floor(n) : Math.max(len + Math.ceil(n), 0);
    for (; k < len; k++) {
      if (sameValueZero(o[k], search)) return true;
    }
    return false;
  });

  defineIfMissing(Array.prototype, 'findIndex', function findIndexPolyfill(predicate, thisArg) {
    if (typeof predicate !== 'function') throw new TypeError('predicate must be a function');
    var o = Object(this);
    var len = o.length >>> 0;
    for (var i = 0; i < len; i++) {
      if (predicate.call(thisArg, o[i], i, o)) return i;
    }
    return -1;
  });

  defineIfMissing(Array.prototype, 'find', function findPolyfill(predicate, thisArg) {
    if (typeof predicate !== 'function') throw new TypeError('predicate must be a function');
    var o = Object(this);
    var len = o.length >>> 0;
    for (var i = 0; i < len; i++) {
      if (predicate.call(thisArg, o[i], i, o)) return o[i];
    }
    return undefined;
  });

  // Accepts iterables (Map and Set iterators, strings) and array-like objects.
  defineIfMissing(Array, 'from', function fromPolyfill(items, mapFn, thisArg) {
    if (items === null || items === undefined) {
      throw new TypeError('Array.from requires an array-like or iterable object');
    }
    if (mapFn !== undefined && typeof mapFn !== 'function') {
      throw new TypeError('Array.from: mapFn must be a function');
    }
    var out = [];
    var iterFn = (typeof Symbol === 'function' && Symbol.iterator) ? items[Symbol.iterator] : null;
    if (typeof iterFn === 'function') {
      var it = iterFn.call(items);
      var step = it.next();
      while (!step.done) {
        out.push(step.value);
        step = it.next();
      }
    } else {
      var len = Object(items).length >>> 0;
      for (var i = 0; i < len; i++) out.push(items[i]);
    }
    if (mapFn) {
      for (var j = 0; j < out.length; j++) out[j] = mapFn.call(thisArg, out[j], j);
    }
    return out;
  });

  defineIfMissing(Object, 'assign', function assignPolyfill(target) {
    if (target === null || target === undefined) {
      throw new TypeError('Cannot convert undefined or null to object');
    }
    var to = Object(target);
    for (var i = 1; i < arguments.length; i++) {
      var source = arguments[i];
      if (source === null || source === undefined) continue;
      var from = Object(source);
      var keys = Object.keys(from);
      for (var k = 0; k < keys.length; k++) to[keys[k]] = from[keys[k]];
    }
    return to;
  });

  defineIfMissing(String.prototype, 'includes', function includesStringPolyfill(search, position) {
    requireThis(this, 'includes');
    rejectRegExp(search, 'includes');
    var text = String(this);
    var start = Number(position) || 0;
    if (start < 0) start = 0;
    return text.indexOf(String(search), start) !== -1;
  });

  defineIfMissing(String.prototype, 'startsWith', function startsWithPolyfill(search, position) {
    requireThis(this, 'startsWith');
    rejectRegExp(search, 'startsWith');
    var text = String(this);
    var needle = String(search);
    var start = Number(position) || 0;
    if (start < 0) start = 0;
    if (start > text.length) start = text.length;
    return text.substring(start, start + needle.length) === needle;
  });

  defineIfMissing(Number, 'isFinite', function isFinitePolyfill(value) {
    return typeof value === 'number' && isFinite(value);
  });

  defineIfMissing(Number, 'isSafeInteger', function isSafeIntegerPolyfill(value) {
    return typeof value === 'number' && isFinite(value) &&
      Math.floor(value) === value && Math.abs(value) <= MAX_SAFE;
  });

  // RegExp.prototype.flags (missing in Chromium 47; needed by String.prototype.split(regex) in V8)
  if (typeof RegExp !== 'undefined' && RegExp.prototype && !('flags' in RegExp.prototype)) {
    try {
      Object.defineProperty(RegExp.prototype, 'flags', {
        configurable: true,
        enumerable: false,
        get: function getRegExpFlags() {
          if (this == null || (typeof this !== 'object' && typeof this !== 'function')) {
            throw new TypeError('RegExp.prototype.flags getter called on non-object');
          }
          var out = '';
          if (this.global) out += 'g';
          if (this.ignoreCase) out += 'i';
          if (this.multiline) out += 'm';
          if (this.dotAll) out += 's';
          if (this.unicode) out += 'u';
          if (this.sticky) out += 'y';
          return out;
        }
      });
    } catch (_e) {}
  }

  defineIfMissing(Number, 'MAX_SAFE_INTEGER', MAX_SAFE);
  defineIfMissing(Number, 'MIN_SAFE_INTEGER', -MAX_SAFE);
}());

// -----------------------------------------------------------------------------
// Expandable legacy polyfills registry (mods/shared/legacyPolyfills.js)
// Loaded via CommonJS require so Rollup bundles it automatically while this
// file stays a classic ES5 script for direct VM / Chromium 47 test loading.
// -----------------------------------------------------------------------------
(function () {
  if (typeof require === 'function') {
    try {
      var legacy = require('./shared/legacyPolyfills.js');
      if (legacy && typeof legacy.installLegacyPolyfills === 'function') {
        legacy.installLegacyPolyfills(typeof window !== 'undefined' ? window : globalThis);
      }
    } catch (_e) {}
  }
}());
