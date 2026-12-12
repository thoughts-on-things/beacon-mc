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
  private partial = "";

  constructor(private readonly capacity = 5_000) {}

  /** Append a chunk of output; a trailing partial line waits for its end. */
  write(chunk: string, now = Date.now()): void {
    const text = this.partial + chunk.replace(/\r\n?/g, "\n");
    const parts = text.split("\n");
    this.partial = parts.pop() ?? "";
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
    let picked = this.lines;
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
    this.lines.push(line);
    if (this.lines.length > this.capacity) {
      this.lines.splice(0, this.lines.length - this.capacity);
    }
  }
}
