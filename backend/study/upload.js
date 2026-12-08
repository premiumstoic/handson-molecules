// Upload queue for study results, the browser twin of handson/remote.py Uploader.
// Every record is stored in localStorage first, so a closed tab or a dropped network loses
// nothing: what is not sent yet is retried every 30 s and the next time the page opens.
// No key is needed (the backend takes browser results while the study is open); a key from the
// link is sent if there is one. Storage and fetch are passed in, so tests/upload.test.mjs runs it with fakes.

export const RETRY_EVERY_MS = 30_000;
const PREFIX = "handson.outbox.";

export class Outbox {
  /**
   * @param {{storage: Storage, fetch: Function, getKey?: () => string, url?: string, onChange?: Function}} options
   *   getKey is read at send time; an empty key sends without an Authorization header.
   */
  constructor({ storage, fetch, getKey = () => "", url = "/api/sessions", onChange = () => {} }) {
    this.storage = storage;
    this.fetch = fetch;
    this.getKey = getKey;
    this.url = url;
    this.onChange = onChange;
    this.lastError = "";
    this.closed = false;   // the backend said 403 (study closed): keep records, stop until the next page load
    this._sending = null;
    this._again = false;
    this._timer = null;
  }

  /** Name of a record in storage: the same session is replaced, as the backend overwrites it too. */
  static nameOf(record) {
    return `${PREFIX}${record.participant}-${record.condition}-${record.session_id}`;
  }

  /** Queue a record (replacing an older version of the same session) and try to send. */
  submit(record) {
    this.storage.setItem(Outbox.nameOf(record), JSON.stringify(record));
    this.onChange(this);
    return this.sendPending();
  }

  /** Names of the records still waiting, oldest name first. */
  pending() {
    const names = [];
    for (let i = 0; i < this.storage.length; i++) {
      const name = this.storage.key(i);
      if (name && name.startsWith(PREFIX)) names.push(name);
    }
    return names.sort();
  }

  /**
   * Send everything waiting; resolves to how many were sent. A record is removed only after
   * a 2xx answer. The first failure stops the round (like the Python app), the rest waits for
   * the next retry; a 403 (study closed) stops retrying for this page load. A 401 (wrong key
   * in the link) keeps everything too. Calls during a round are folded into one more round afterwards.
   */
  sendPending() {
    if (this._sending) {
      this._again = true;
      return this._sending;
    }
    this._sending = (async () => {
      let sent = 0;
      do {
        this._again = false;
        sent += await this._round();
      } while (this._again);
      return sent;
    })().finally(() => {
      this._sending = null;
      this.onChange(this);
    });
    return this._sending;
  }

  async _round() {
    if (this.closed) return 0;
    const key = this.getKey();
    const headers = { "Content-Type": "application/json" };
    if (key) headers.Authorization = `Bearer ${key}`;
    let sent = 0;
    for (const name of this.pending()) {
      const text = this.storage.getItem(name);
      if (text === null) continue;
      let ok = false;
      try {
        const res = await this.fetch(this.url, {
          method: "POST",
          headers,
          body: text,
        });
        ok = res.ok;
        if (res.status === 403) {
          this.closed = true;
          this.lastError = "the study is closed";
        } else if (!ok) {
          this.lastError = `${res.status} from the study backend`;
        }
      } catch (err) {
        this.lastError = `Offline (${err?.message || err})`;
      }
      if (!ok) break;
      // Only remove it if it was not replaced by a newer version while it was being sent.
      if (this.storage.getItem(name) === text) this.storage.removeItem(name);
      else this._again = true;
      sent += 1;
      this.lastError = "";
    }
    return sent;
  }

  /** Send now (page load) and then every RETRY_EVERY_MS. */
  start(timers = globalThis) {
    this.stop(timers);
    this._timer = timers.setInterval(() => this.sendPending(), RETRY_EVERY_MS);
    return this.sendPending();
  }

  stop(timers = globalThis) {
    if (this._timer !== null) timers.clearInterval(this._timer);
    this._timer = null;
  }
}

/** Local time with its UTC offset, to the second, like Python's isoformat(timespec="seconds"). */
export function isoWithOffset(date = new Date()) {
  const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `${sign}${pad(offset / 60)}:${pad(offset % 60)}`;
}

/** Random session id: 16 hex characters, like the Python app's uuid4().hex[:16]. */
export function sessionId(random = (bytes) => crypto.getRandomValues(bytes)) {
  return Array.from(random(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Browser and OS in a few words (at most 60 characters), e.g. "Chrome 131 / macOS".
 * Deliberately not the full user-agent string: enough to compare results, nothing more.
 */
export function describeBrowser(userAgentData, userAgent = "") {
  let browser = "";
  let os = "";
  const brands = userAgentData?.brands;
  if (Array.isArray(brands) && brands.length) {
    const real = brands.filter((b) => !/not.?a.?brand/i.test(b.brand));
    const pick = real.find((b) => b.brand !== "Chromium") || real[0];
    if (pick) browser = `${pick.brand.replace(/^Google /, "")} ${pick.version}`;
    os = userAgentData.platform || "";
  }
  if (!browser) {
    const ua = String(userAgent);
    const found = [
      [/Edg\/(\d+)/, "Edge"], [/OPR\/(\d+)/, "Opera"], [/Firefox\/(\d+)/, "Firefox"],
      [/Chrome\/(\d+)/, "Chrome"], [/Version\/(\d+)[\d.]* .*Safari/, "Safari"],
    ].find(([re]) => re.test(ua));
    browser = found ? `${found[1]} ${ua.match(found[0])[1]}` : "Unknown browser";
  }
  if (!os) {
    const ua = String(userAgent);
    os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X|Macintosh/.test(ua) ? "macOS"
      : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  }
  return (os ? `${browser} / ${os}` : browser).slice(0, 60);
}
