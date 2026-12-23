const two = (n, width = 2) => String(n).padStart(width, "0");

function clock() {
  const d = new Date();
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${two(d.getMilliseconds(), 3)}`;
}

/** Everything said to and by the adapter, kept so a problem can be worked out afterwards. */
export class SessionLog {
  constructor(limit = 6000) {
    this.limit = limit;
    this.lines = [];
    this.version = 0;
    this.listeners = new Set();
    this.subscribe = this.subscribe.bind(this);
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _changed() {
    this.version++;
    this.listeners.forEach((fn) => fn());
  }

  _add(line) {
    this.lines.push(`${clock()} ${line}`);
    // Trimmed in batches: shifting a long array for every line adds up over a drive.
    if (this.lines.length > this.limit * 1.1) this.lines.splice(0, this.lines.length - this.limit);
    this._changed();
  }

  tx(s) {
    this._add(`> ${s}`);
  }

  rx(s) {
    this._add(`< ${s}`);
  }

  note(s) {
    this._add(`# ${s}`);
  }

  tail(n) {
    return this.lines.slice(-n);
  }

  text() {
    return this.lines.join("\n");
  }

  clear() {
    this.lines = [];
    this._changed();
  }
}
