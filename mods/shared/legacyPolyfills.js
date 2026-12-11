/**
 * legacyPolyfills.js - Expandable ES5 legacy polyfill registry for Chromium 38-56 / Tizen 4.
 *
 * Strictly ES5 (no let/const, arrow functions, classes, template literals, optional chaining).
 * Every polyfill is guarded and defined non-enumerably; native implementations are never overwritten.
 * Installed vs. native status is recorded on window.__axotubePolyfills.
 */

/* eslint-disable no-var, prefer-arrow-callback, no-prototype-builtins */
'use strict';

function defineHidden(target, name, value) {
  Object.defineProperty(target, name, {
    value: value,
    writable: true,
    configurable: true,
    enumerable: false
  });
}

function toIntegerOrInfinity(value) {
  var n = Number(value);
  if (n !== n || n === 0) return 0;
  if (!isFinite(n)) return n;
  return n > 0 ? Math.floor(n) : Math.ceil(n);
}

function iterableToArray(iterable) {
  if (iterable === null || iterable === undefined) {
    throw new TypeError('Value is not iterable');
  }
  if (Array.isArray(iterable)) return iterable.slice();
  var out = [];
  if (typeof Symbol === 'function' && Symbol.iterator && typeof iterable[Symbol.iterator] === 'function') {
    var it = iterable[Symbol.iterator]();
    var step = it.next();
    while (!step.done) {
      out.push(step.value);
      step = it.next();
    }
    return out;
  }
  var len = Object(iterable).length >>> 0;
  for (var i = 0; i < len; i++) {
    out.push(iterable[i]);
  }
  return out;
}

function createDomError(win, message, name) {
  try {
    if (win && typeof win.DOMException === 'function') {
      return new win.DOMException(message, name);
    }
  } catch (_e) {}
  var err = new Error(message);
  err.name = name;
  return err;
}

function scheduleTimer(win, fn, delay) {
  if (win && typeof win.setTimeout === 'function') {
    return win.setTimeout(fn, delay);
  }
  return setTimeout(fn, delay);
}

function abortWithReason(ctrl, reason) {
  try {
    ctrl.abort(reason);
  } catch (_e) {
    ctrl.abort();
  }
  if (ctrl.signal && ctrl.signal.reason === undefined) {
    try {
      Object.defineProperty(ctrl.signal, 'reason', {
        value: reason,
        writable: false,
        configurable: true,
        enumerable: false
      });
    } catch (_e2) {}
  }
}

function cloneValueDeep(value, seenKeys, seenVals) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  var idx = seenKeys.indexOf(value);
  if (idx !== -1) {
    return seenVals[idx];
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (value instanceof RegExp) {
    var flags = '';
    if (value.global) flags += 'g';
    if (value.ignoreCase) flags += 'i';
    if (value.multiline) flags += 'm';
    if (value.unicode) flags += 'u';
    if (value.sticky) flags += 'y';
    var copyRe = new RegExp(value.source, flags);
    copyRe.lastIndex = value.lastIndex;
    return copyRe;
  }
  if (typeof ArrayBuffer === 'function' && value instanceof ArrayBuffer) {
    if (typeof value.slice === 'function') return value.slice(0);
    var srcBytes = new Uint8Array(value);
    var dstBuf = new ArrayBuffer(srcBytes.length);
    new Uint8Array(dstBuf).set(srcBytes);
    return dstBuf;
  }
  if (typeof ArrayBuffer === 'function' && typeof ArrayBuffer.isView === 'function' && ArrayBuffer.isView(value)) {
    var clonedBuf = cloneValueDeep(value.buffer, seenKeys, seenVals);
    if (typeof value.constructor === 'function') {
      return new value.constructor(clonedBuf, value.byteOffset, value.length !== undefined ? value.length : value.byteLength);
    }
  }
  if (Array.isArray(value)) {
    var arrCopy = new Array(value.length);
    seenKeys.push(value);
    seenVals.push(arrCopy);
    for (var i = 0; i < value.length; i++) {
      if (i in value) {
        arrCopy[i] = cloneValueDeep(value[i], seenKeys, seenVals);
      }
    }
    return arrCopy;
  }
  if (typeof Map === 'function' && value instanceof Map) {
    var mapCopy = new Map();
    seenKeys.push(value);
    seenVals.push(mapCopy);
    value.forEach(function (v, k) {
      mapCopy.set(cloneValueDeep(k, seenKeys, seenVals), cloneValueDeep(v, seenKeys, seenVals));
    });
    return mapCopy;
  }
  if (typeof Set === 'function' && value instanceof Set) {
    var setCopy = new Set();
    seenKeys.push(value);
    seenVals.push(setCopy);
    value.forEach(function (v) {
      setCopy.add(cloneValueDeep(v, seenKeys, seenVals));
    });
    return setCopy;
  }
  var objCopy = {};
  seenKeys.push(value);
  seenVals.push(objCopy);
  var keys = Object.keys(value);
  for (var k = 0; k < keys.length; k++) {
    var key = keys[k];
    objCopy[key] = cloneValueDeep(value[key], seenKeys, seenVals);
  }
  return objCopy;
}

function createResizeObserverPolyfill(win) {
  function readRect(el) {
    if (el && typeof el.getBoundingClientRect === 'function') {
      try {
        var r = el.getBoundingClientRect();
        if (r) {
          var left = typeof r.left === 'number' ? r.left : 0;
          var top = typeof r.top === 'number' ? r.top : 0;
          var width = typeof r.width === 'number' ? r.width : 0;
          var height = typeof r.height === 'number' ? r.height : 0;
          return {
            x: typeof r.x === 'number' ? r.x : left,
            y: typeof r.y === 'number' ? r.y : top,
            left: left,
            top: top,
            width: width,
            height: height,
            right: typeof r.right === 'number' ? r.right : left + width,
            bottom: typeof r.bottom === 'number' ? r.bottom : top + height
          };
        }
      } catch (_e) {}
    }
    return { x: 0, y: 0, left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  }

  function ResizeObserverPolyfill(callback) {
    if (typeof callback !== 'function') {
      throw new TypeError('ResizeObserver callback must be a function');
    }
    this._callback = callback;
    this._entries = [];
    this._connected = false;
    this._mo = null;
    this._scheduled = false;
    var self = this;
    this._onTrigger = function () {
      self._scheduleCheck();
    };
  }

  defineHidden(ResizeObserverPolyfill.prototype, '_attach', function _attach() {
    if (this._connected) return;
    this._connected = true;
    if (win && typeof win.addEventListener === 'function') {
      try {
        win.addEventListener('resize', this._onTrigger, false);
      } catch (_e) {}
    }
    var MO = win && typeof win.MutationObserver === 'function' ? win.MutationObserver : (typeof MutationObserver === 'function' ? MutationObserver : null);
    var doc = (win && win.document) || (typeof document !== 'undefined' ? document : null);
    var root = doc && (doc.documentElement || doc.body);
    if (MO && root) {
      try {
        this._mo = new MO(this._onTrigger);
        this._mo.observe(root, { attributes: true, childList: true, subtree: true });
      } catch (_e2) {
        this._mo = null;
      }
    }
  });

  defineHidden(ResizeObserverPolyfill.prototype, '_detach', function _detach() {
    if (!this._connected) return;
    this._connected = false;
    if (win && typeof win.removeEventListener === 'function') {
      try {
        win.removeEventListener('resize', this._onTrigger, false);
      } catch (_e) {}
    }
    if (this._mo) {
      try {
        this._mo.disconnect();
      } catch (_e2) {}
      this._mo = null;
    }
  });

  defineHidden(ResizeObserverPolyfill.prototype, '_scheduleCheck', function _scheduleCheck() {
    if (this._scheduled || !this._entries.length) return;
    this._scheduled = true;
    var self = this;
    scheduleTimer(win, function () {
      self._scheduled = false;
      self._check();
    }, 0);
  });

  defineHidden(ResizeObserverPolyfill.prototype, '_check', function _check() {
    if (!this._entries.length) return;
    var changed = [];
    for (var i = 0; i < this._entries.length; i++) {
      var rec = this._entries[i];
      var rect = readRect(rec.target);
      if (rec.first || rect.width !== rec.width || rect.height !== rec.height) {
        rec.first = false;
        rec.width = rect.width;
        rec.height = rect.height;
        changed.push({
          target: rec.target,
          contentRect: rect,
          borderBoxSize: [{ inlineSize: rect.width, blockSize: rect.height }],
          contentBoxSize: [{ inlineSize: rect.width, blockSize: rect.height }]
        });
      }
    }
    if (changed.length > 0) {
      try {
        this._callback(changed, this);
      } catch (_e) {}
    }
  });

  defineHidden(ResizeObserverPolyfill.prototype, 'observe', function observe(target) {
    if (!target || typeof target !== 'object') return;
    for (var i = 0; i < this._entries.length; i++) {
      if (this._entries[i].target === target) return;
    }
    this._entries.push({ target: target, width: -1, height: -1, first: true });
    this._attach();
    this._scheduleCheck();
  });

  defineHidden(ResizeObserverPolyfill.prototype, 'unobserve', function unobserve(target) {
    for (var i = 0; i < this._entries.length; i++) {
      if (this._entries[i].target === target) {
        this._entries.splice(i, 1);
        break;
      }
    }
    if (this._entries.length === 0) {
      this._detach();
    }
  });

  defineHidden(ResizeObserverPolyfill.prototype, 'disconnect', function disconnect() {
    this._entries.length = 0;
    this._detach();
  });

  return ResizeObserverPolyfill;
}

var POLYFILL_SPECS = [
  {
    name: 'queueMicrotask',
    hasNative: function (win) {
      return typeof win.queueMicrotask === 'function';
    },
    install: function (win) {
      defineHidden(win, 'queueMicrotask', function queueMicrotaskPolyfill(cb) {
        if (typeof cb !== 'function') {
          throw new TypeError('queueMicrotask requires a function');
        }
        if (typeof Promise === 'function') {
          Promise.resolve().then(cb).catch(function (err) {
            scheduleTimer(win, function () { throw err; }, 0);
          });
        } else {
          scheduleTimer(win, cb, 0);
        }
      });
      return true;
    }
  },
  {
    name: 'AbortController',
    hasNative: function (win) {
      return typeof win.AbortController === 'function' && typeof win.AbortSignal === 'function';
    },
    install: function (win) {
      function AbortSignalFallback() {
        this.aborted = false;
        this.reason = undefined;
        this.onabort = null;
        this._cbs = [];
      }
      defineHidden(AbortSignalFallback.prototype, 'addEventListener', function addEventListener(type, cb, opts) {
        if (type !== 'abort' || typeof cb !== 'function') return;
        for (var i = 0; i < this._cbs.length; i++) {
          if (this._cbs[i].cb === cb) return;
        }
        this._cbs.push({ cb: cb, once: !!(opts && typeof opts === 'object' && opts.once) });
      });
      defineHidden(AbortSignalFallback.prototype, 'removeEventListener', function removeEventListener(type, cb) {
        if (type !== 'abort') return;
        for (var i = 0; i < this._cbs.length; i++) {
          if (this._cbs[i].cb === cb) {
            this._cbs.splice(i, 1);
            return;
          }
        }
      });
      defineHidden(AbortSignalFallback.prototype, 'dispatchEvent', function dispatchEvent(evt) {
        if (!evt || evt.type !== 'abort') return true;
        if (typeof this.onabort === 'function') {
          try { this.onabort.call(this, evt); } catch (_e) {}
        }
        var snap = this._cbs.slice();
        for (var i = 0; i < snap.length; i++) {
          if (snap[i].once) {
            var idx = this._cbs.indexOf(snap[i]);
            if (idx !== -1) this._cbs.splice(idx, 1);
          }
          try { snap[i].cb.call(this, evt); } catch (_e2) {}
        }
        return !evt.defaultPrevented;
      });
      function AbortControllerFallback() {
        this.signal = new AbortSignalFallback();
      }
      defineHidden(AbortControllerFallback.prototype, 'abort', function abort(reason) {
        if (this.signal.aborted) return;
        this.signal.aborted = true;
        this.signal.reason = reason !== undefined ? reason : createDomError(win, 'The operation was aborted.', 'AbortError');
        this.signal.dispatchEvent({ type: 'abort', target: this.signal, currentTarget: this.signal, defaultPrevented: false });
      });
      if (typeof win.AbortSignal !== 'function') defineHidden(win, 'AbortSignal', AbortSignalFallback);
      if (typeof win.AbortController !== 'function') defineHidden(win, 'AbortController', AbortControllerFallback);
      return true;
    }
  },
  {
    name: 'AbortSignal.prototype.throwIfAborted',
    hasNative: function (win) {
      return !!(win.AbortSignal && win.AbortSignal.prototype && typeof win.AbortSignal.prototype.throwIfAborted === 'function');
    },
    install: function (win) {
      if (!win.AbortSignal || !win.AbortSignal.prototype) return false;
      defineHidden(win.AbortSignal.prototype, 'throwIfAborted', function throwIfAborted() {
        if (this.aborted) {
          throw (this.reason !== undefined ? this.reason : createDomError(win, 'The operation was aborted.', 'AbortError'));
        }
      });
      return true;
    }
  },
  {
    name: 'AbortSignal.abort',
    hasNative: function (win) {
      return !!(win.AbortSignal && typeof win.AbortSignal.abort === 'function');
    },
    install: function (win) {
      if (!win.AbortSignal || typeof win.AbortController !== 'function') return false;
      defineHidden(win.AbortSignal, 'abort', function abortStatic(reason) {
        var ctrl = new win.AbortController();
        var r = reason !== undefined ? reason : createDomError(win, 'The operation was aborted.', 'AbortError');
        abortWithReason(ctrl, r);
        return ctrl.signal;
      });
      return true;
    }
  },
  {
    name: 'AbortSignal.timeout',
    hasNative: function (win) {
      return !!(win.AbortSignal && typeof win.AbortSignal.timeout === 'function');
    },
    install: function (win) {
      if (!win.AbortSignal || typeof win.AbortController !== 'function') return false;
      defineHidden(win.AbortSignal, 'timeout', function timeoutStatic(ms) {
        var ctrl = new win.AbortController();
        var delay = Number(ms);
        if (!isFinite(delay) || delay < 0) delay = 0;
        scheduleTimer(win, function () {
          var r = createDomError(win, 'The operation timed out.', 'TimeoutError');
          abortWithReason(ctrl, r);
        }, delay);
        return ctrl.signal;
      });
      return true;
    }
  },
  {
    name: 'Object.hasOwn',
    hasNative: function () {
      return typeof Object.hasOwn === 'function';
    },
    install: function () {
      defineHidden(Object, 'hasOwn', function hasOwnPolyfill(obj, prop) {
        if (obj === null || obj === undefined) {
          throw new TypeError('Cannot convert undefined or null to object');
        }
        return Object.prototype.hasOwnProperty.call(Object(obj), prop);
      });
      return true;
    }
  },
  {
    name: 'Array.prototype.at',
    hasNative: function () {
      return typeof Array.prototype.at === 'function';
    },
    install: function () {
      defineHidden(Array.prototype, 'at', function arrayAtPolyfill(index) {
        var o = Object(this);
        var len = o.length >>> 0;
        var n = toIntegerOrInfinity(index);
        var k = n >= 0 ? n : len + n;
        if (k < 0 || k >= len) return undefined;
        return o[k];
      });
      return true;
    }
  },
  {
    name: 'String.prototype.at',
    hasNative: function () {
      return typeof String.prototype.at === 'function';
    },
    install: function () {
      defineHidden(String.prototype, 'at', function stringAtPolyfill(index) {
        if (this === null || this === undefined) {
          throw new TypeError('String.prototype.at called on null or undefined');
        }
        var s = String(this);
        var len = s.length;
        var n = toIntegerOrInfinity(index);
        var k = n >= 0 ? n : len + n;
        if (k < 0 || k >= len) return undefined;
        return s.charAt(k);
      });
      return true;
    }
  },
  {
    name: 'Array.prototype.findLast',
    hasNative: function () {
      return typeof Array.prototype.findLast === 'function';
    },
    install: function () {
      defineHidden(Array.prototype, 'findLast', function findLastPolyfill(predicate, thisArg) {
        if (typeof predicate !== 'function') {
          throw new TypeError('predicate must be a function');
        }
        var o = Object(this);
        var len = o.length >>> 0;
        for (var i = len - 1; i >= 0; i--) {
          var val = o[i];
          if (predicate.call(thisArg, val, i, o)) return val;
        }
        return undefined;
      });
      return true;
    }
  },
  {
    name: 'Array.prototype.findLastIndex',
    hasNative: function () {
      return typeof Array.prototype.findLastIndex === 'function';
    },
    install: function () {
      defineHidden(Array.prototype, 'findLastIndex', function findLastIndexPolyfill(predicate, thisArg) {
        if (typeof predicate !== 'function') {
          throw new TypeError('predicate must be a function');
        }
        var o = Object(this);
        var len = o.length >>> 0;
        for (var i = len - 1; i >= 0; i--) {
          if (predicate.call(thisArg, o[i], i, o)) return i;
        }
        return -1;
      });
      return true;
    }
  },
  {
    name: 'String.prototype.trimStart',
    hasNative: function () {
      return typeof String.prototype.trimStart === 'function';
    },
    install: function () {
      defineHidden(String.prototype, 'trimStart', typeof String.prototype.trimLeft === 'function'
        ? String.prototype.trimLeft
        : function trimStartPolyfill() {
            if (this === null || this === undefined) {
              throw new TypeError('String.prototype.trimStart called on null or undefined');
            }
            return String(this).replace(/^[\s\uFEFF\xA0]+/, '');
          });
      return true;
    }
  },
  {
    name: 'String.prototype.trimEnd',
    hasNative: function () {
      return typeof String.prototype.trimEnd === 'function';
    },
    install: function () {
      defineHidden(String.prototype, 'trimEnd', typeof String.prototype.trimRight === 'function'
        ? String.prototype.trimRight
        : function trimEndPolyfill() {
            if (this === null || this === undefined) {
              throw new TypeError('String.prototype.trimEnd called on null or undefined');
            }
            return String(this).replace(/[\s\uFEFF\xA0]+$/, '');
          });
      return true;
    }
  },
  {
    name: 'AggregateError',
    hasNative: function (win) {
      return typeof win.AggregateError === 'function';
    },
    install: function (win) {
      function AggregateErrorPolyfill(errors, message) {
        var err = new Error(message === undefined ? '' : String(message));
        err.name = 'AggregateError';
        err.errors = iterableToArray(errors);
        if (typeof Object.setPrototypeOf === 'function') {
          try {
            Object.setPrototypeOf(err, AggregateErrorPolyfill.prototype);
          } catch (_e) {}
        }
        return err;
      }
      AggregateErrorPolyfill.prototype = Object.create(Error.prototype);
      AggregateErrorPolyfill.prototype.constructor = AggregateErrorPolyfill;
      AggregateErrorPolyfill.prototype.name = 'AggregateError';
      defineHidden(win, 'AggregateError', AggregateErrorPolyfill);
      return true;
    }
  },
  {
    name: 'Promise.any',
    hasNative: function () {
      return typeof Promise === 'function' && typeof Promise.any === 'function';
    },
    install: function (win) {
      if (typeof Promise !== 'function') return false;
      defineHidden(Promise, 'any', function promiseAnyPolyfill(iterable) {
        return new Promise(function (resolve, reject) {
          var items;
          try {
            items = iterableToArray(iterable);
          } catch (iterErr) {
            reject(iterErr);
            return;
          }
          var AggErr = (win && typeof win.AggregateError === 'function') ? win.AggregateError : Error;
          if (items.length === 0) {
            reject(new AggErr([], 'All promises were rejected'));
            return;
          }
          var errors = new Array(items.length);
          var remaining = items.length;
          var settled = false;
          for (var i = 0; i < items.length; i++) {
            (function (idx) {
              Promise.resolve(items[idx]).then(
                function (value) {
                  if (settled) return;
                  settled = true;
                  resolve(value);
                },
                function (reason) {
                  if (settled) return;
                  errors[idx] = reason;
                  remaining -= 1;
                  if (remaining === 0) {
                    settled = true;
                    reject(new AggErr(errors, 'All promises were rejected'));
                  }
                }
              );
            }(i));
          }
        });
      });
      return true;
    }
  },
  {
    name: 'structuredClone',
    hasNative: function (win) {
      return typeof win.structuredClone === 'function';
    },
    install: function (win) {
      defineHidden(win, 'structuredClone', function structuredClonePolyfill(value) {
        return cloneValueDeep(value, [], []);
      });
      return true;
    }
  },
  {
    name: 'crypto.randomUUID',
    hasNative: function (win) {
      return !!(win.crypto && typeof win.crypto.randomUUID === 'function');
    },
    install: function (win) {
      if (!win.crypto || typeof win.crypto.getRandomValues !== 'function') return false;
      var cryptoObj = win.crypto;
      defineHidden(cryptoObj, 'randomUUID', function randomUUIDPolyfill() {
        var bytes = new Uint8Array(16);
        cryptoObj.getRandomValues(bytes);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        var hex = '';
        for (var i = 0; i < 16; i++) {
          var b = bytes[i].toString(16);
          if (b.length < 2) b = '0' + b;
          hex += b;
          if (i === 3 || i === 5 || i === 7 || i === 9) hex += '-';
        }
        return hex;
      });
      return true;
    }
  },
  {
    name: 'ResizeObserver',
    hasNative: function (win) {
      return typeof win.ResizeObserver === 'function';
    },
    install: function (win) {
      defineHidden(win, 'ResizeObserver', createResizeObserverPolyfill(win));
      return true;
    }
  }
];

function installLegacyPolyfills(targetWindow, extraSpecs) {
  var win = targetWindow || (typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
  if (!win) return {};
  var registry = (win.__axotubePolyfills && typeof win.__axotubePolyfills === 'object')
    ? win.__axotubePolyfills
    : {};
  win.__axotubePolyfills = registry;

  var list = Array.isArray(extraSpecs) && extraSpecs.length
    ? POLYFILL_SPECS.concat(extraSpecs)
    : POLYFILL_SPECS;

  for (var i = 0; i < list.length; i++) {
    var spec = list[i];
    if (!spec || !spec.name) continue;
    try {
      if (spec.hasNative(win)) {
        if (!registry[spec.name]) {
          registry[spec.name] = 'native';
        }
      } else {
        var ok = spec.install(win);
        registry[spec.name] = ok ? 'installed' : 'skipped';
      }
    } catch (_e) {
      registry[spec.name] = 'error';
    }
  }
  return registry;
}

function registerLegacyPolyfill(spec) {
  if (!spec || typeof spec.name !== 'string' || typeof spec.hasNative !== 'function' || typeof spec.install !== 'function') {
    return false;
  }
  POLYFILL_SPECS.push(spec);
  return true;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    installLegacyPolyfills: installLegacyPolyfills,
    registerLegacyPolyfill: registerLegacyPolyfill,
    POLYFILL_SPECS: POLYFILL_SPECS
  };
}
