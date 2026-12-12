// ES5-safe, zero-GC hot-path bounded LRU cache with optional per-cache and per-entry TTL.
// Uses a doubly-linked list + null-prototype dictionary so get()/set() perform O(1)
// pointer updates without allocating temporary arrays or closures, and prototype keys
// (e.g. "constructor", "__proto__") never collide.
// Strictly ES5 / Chromium 38-47 safe.

function defaultNow() {
  return Date.now ? Date.now() : new Date().getTime();
}

function createMap() {
  return Object.create ? Object.create(null) : {};
}

function hasKey(map, key) {
  return Object.prototype.hasOwnProperty.call(map, key);
}

export function createBoundedLru(maxSize, ttlMs, opts) {
  var cap = typeof maxSize === "number" && isFinite(maxSize) ? Math.floor(maxSize) : 0;
  if (cap < 0) cap = 0;

  var defaultTtl = typeof ttlMs === "number" && isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 0;
  var options = opts || {};
  var nowFn = typeof options.now === "function" ? options.now : defaultNow;

  var map = createMap();
  var head = null; // Most recently used
  var tail = null; // Least recently used
  var freeHead = null; // Recycled node freelist to avoid GC churn
  var freeCount = 0;
  var maxFree = cap > 0 ? (cap < 64 ? cap : 64) : 0;

  var count = 0;
  var hits = 0;
  var misses = 0;
  var evictions = 0;
  var expirations = 0;

  function allocNode(key, value, expiresAt) {
    var node = freeHead;
    if (node !== null) {
      freeHead = node.next;
      freeCount--;
      node.key = key;
      node.value = value;
      node.expiresAt = expiresAt;
      node.prev = null;
      node.next = null;
      return node;
    }
    return {
      key: key,
      value: value,
      expiresAt: expiresAt,
      prev: null,
      next: null,
    };
  }

  function releaseNode(node) {
    node.key = null;
    node.value = null;
    node.expiresAt = 0;
    node.prev = null;
    if (freeCount < maxFree) {
      node.next = freeHead;
      freeHead = node;
      freeCount++;
    } else {
      node.next = null;
    }
  }

  function linkHead(node) {
    node.prev = null;
    node.next = head;
    if (head !== null) {
      head.prev = node;
    } else {
      tail = node;
    }
    head = node;
  }

  function unlink(node) {
    var prev = node.prev;
    var next = node.next;
    if (prev !== null) {
      prev.next = next;
    } else {
      head = next;
    }
    if (next !== null) {
      next.prev = prev;
    } else {
      tail = prev;
    }
    node.prev = null;
    node.next = null;
  }

  function moveToHead(node) {
    if (node === head) return;
    unlink(node);
    linkHead(node);
  }

  function removeNode(node) {
    unlink(node);
    delete map[node.key];
    count--;
    releaseNode(node);
  }

  function isExpired(node, now) {
    return node.expiresAt > 0 && now >= node.expiresAt;
  }

  function toKey(key) {
    return String(key);
  }

  function get(key) {
    if (cap <= 0) {
      misses++;
      return undefined;
    }
    var k = toKey(key);
    if (!hasKey(map, k)) {
      misses++;
      return undefined;
    }
    var node = map[k];
    if (node.expiresAt > 0 && isExpired(node, nowFn())) {
      removeNode(node);
      expirations++;
      misses++;
      return undefined;
    }
    moveToHead(node);
    hits++;
    return node.value;
  }

  function set(key, value, entryTtlMs) {
    if (cap <= 0) return value;
    var k = toKey(key);
    var ttl =
      typeof entryTtlMs === "number" && isFinite(entryTtlMs)
        ? entryTtlMs > 0
          ? entryTtlMs
          : 0
        : defaultTtl;
    var expiresAt = ttl > 0 ? nowFn() + ttl : 0;

    if (hasKey(map, k)) {
      var existing = map[k];
      existing.value = value;
      existing.expiresAt = expiresAt;
      moveToHead(existing);
      return value;
    }

    if (count >= cap && tail !== null) {
      var victim = tail;
      removeNode(victim);
      evictions++;
    }

    var node = allocNode(k, value, expiresAt);
    map[k] = node;
    linkHead(node);
    count++;
    return value;
  }

  function has(key) {
    if (cap <= 0) return false;
    var k = toKey(key);
    if (!hasKey(map, k)) return false;
    var node = map[k];
    if (node.expiresAt > 0 && isExpired(node, nowFn())) {
      removeNode(node);
      expirations++;
      return false;
    }
    return true;
  }

  function del(key) {
    if (cap <= 0) return false;
    var k = toKey(key);
    if (!hasKey(map, k)) return false;
    removeNode(map[k]);
    return true;
  }

  function clear() {
    var cur = head;
    while (cur !== null) {
      var next = cur.next;
      releaseNode(cur);
      cur = next;
    }
    head = null;
    tail = null;
    map = createMap();
    count = 0;
  }

  function pruneExpired(nowOverride) {
    if (count === 0) return 0;
    var now = typeof nowOverride === "number" && isFinite(nowOverride) ? nowOverride : nowFn();
    var pruned = 0;
    var cur = tail;
    while (cur !== null) {
      var prev = cur.prev;
      if (isExpired(cur, now)) {
        removeNode(cur);
        expirations++;
        pruned++;
      }
      cur = prev;
    }
    return pruned;
  }

  function size() {
    return count;
  }

  function stats() {
    return {
      hits: hits,
      misses: misses,
      evictions: evictions,
      expirations: expirations,
      size: count,
      maxSize: cap,
      ttlMs: defaultTtl,
    };
  }

  return {
    get: get,
    set: set,
    has: has,
    delete: del,
    clear: clear,
    pruneExpired: pruneExpired,
    size: size,
    stats: stats,
  };
}
