// The last N lines a child process wrote, with the time each arrived, served
// in the same shape as `docker logs` (optionally `--timestamps`, `--since`,
// `--tail`) so log consumers can't tell the hosts apart.

export type LogQuery = {
  lines?: number;
  sinceUnixSec?: number;
  timestamps?: boolean;
};

type Line = { at: number; text: string };

export class LogBuffer {
  private readonly lines: Line[] = [];
  private head = 0;
  private chars = 0;
  private partial = "";

  constructor(private readonly capacity = 5_000) {}

  clear(): void {
    this.lines.length = this.head = this.chars = 0;
    this.partial = "";
  }

  /** Append a chunk of output; a trailing partial line waits for its end. */
  write(chunk: string, now = Date.now()): void {
    const text = this.partial + chunk.replace(/\r\n?/g, "\n");
    const parts = text.split("\n");
    this.partial = (parts.pop() ?? "").slice(-16_384);
    for (const part of parts) this.push({ at: now, text: part });
  }

  /** A note of our own (start, exit), on its own line. */
  note(text: string, now = Date.now()): void {
    this.flush(now);
    this.push({ at: now, text });
  }

  /** End of output: keep a trailing partial line. */
  flush(now = Date.now()): void {
    if (!this.partial) return;
    this.push({ at: now, text: this.partial });
    this.partial = "";
  }

  read(query: LogQuery = {}): string {
    if (query.lines === 0) return "";
    let picked = this.lines.slice(this.head);
    if (query.sinceUnixSec !== undefined) {
      const sinceMs = query.sinceUnixSec * 1_000;
      picked = picked.filter((line) => line.at >= sinceMs);
    }
    if (query.lines !== undefined) picked = picked.slice(-query.lines);
    return picked
      .map((line) =>
        query.timestamps ? `${new Date(line.at).toISOString()} ${line.text}\n` : `${line.text}\n`,
      )
      .join("");
  }

  private push(line: Line): void {
    // Bound memory even for huge stack traces or unterminated output.
    // Advance a cursor and compact in batches instead of shifting every line.
    line.text = line.text.slice(-16_384);
    this.lines.push(line);
    this.chars += line.text.length;
    while (this.lines.length - this.head > this.capacity || this.chars > 1_048_576) {
      this.chars -= this.lines[this.head++]!.text.length;
    }
    if (this.head >= 256) {
      this.lines.splice(0, this.head);
      this.head = 0;
    }
  }
}
