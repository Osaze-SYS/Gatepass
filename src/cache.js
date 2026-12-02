// Two small tools that keep the server fast when many people ask for the same thing at once.

// coalesce: if the same work is already running, everyone asking for it waits for that one run
// instead of starting their own. Nothing is stored afterwards, so answers are never out of date:
// a request that arrives after the work has finished simply starts new work.
const running = new Map();
function coalesce(key, work) {
  if (running.has(key)) return running.get(key);
  const promise = Promise.resolve().then(work).finally(() => running.delete(key));
  running.set(key, promise);
  return promise;
}

// PictureCache: keeps recently used pictures in memory so they are not read from the database each time.
// Pictures never change once uploaded (a new picture gets a new id), so keeping them is safe.
// The total size is capped; the least recently used pictures are dropped first.
class PictureCache {
  constructor(maxBytes = 32 * 1024 * 1024) { this.maxBytes = maxBytes; this.bytes = 0; this.items = new Map(); }
  get(id) {
    const hit = this.items.get(id);
    if (!hit) return null;
    this.items.delete(id); this.items.set(id, hit);          // mark as recently used
    return hit;
  }
  set(id, mime, data) {
    if (data.length > this.maxBytes) return;                  // too big to keep
    this.delete(id);
    this.items.set(id, { mime, data });
    this.bytes += data.length;
    while (this.bytes > this.maxBytes) {
      const oldest = this.items.keys().next().value;
      this.delete(oldest);
    }
  }
  delete(id) {
    const hit = this.items.get(id);
    if (!hit) return;
    this.bytes -= hit.data.length;
    this.items.delete(id);
  }
}

module.exports = { coalesce, PictureCache };
