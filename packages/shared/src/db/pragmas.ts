// Connection PRAGMAs applied to every better-sqlite3 handle Beacon opens,
// from both `web` and `admin-rpc`. Kept in one place so the two processes
// that share `web-data/db.sqlite` agree on journal mode, durability, and the
// read-tuning knobs rather than drifting apart in two client files.
//
// Typed structurally (just `.pragma()`) so this module carries no
// better-sqlite3 import: it's pure configuration the owning caller applies to
// its own Database instance.
export interface PragmaTarget {
  pragma(source: string): unknown;
}

export function applySqlitePragmas(sqlite: PragmaTarget): void {
  // WAL lets `web` read concurrently while `admin-rpc` writes.
  sqlite.pragma("journal_mode = WAL");
  // NORMAL is the recommended companion to WAL: one fsync per checkpoint
  // instead of one per commit. Crash-safe (durability bounded to the last
  // checkpoint, not the last commit) and noticeably faster on the hot write
  // paths (chat/stats ingest, operations log, sessions).
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("foreign_keys = ON");
  // Wait out a competing writer's lock instead of erroring immediately, so the
  // two processes don't surface transient SQLITE_BUSY under concurrent access.
  sqlite.pragma("busy_timeout = 5000");
  // Read-tuning for the dashboard's read-heavy paths: a larger page cache and
  // memory-mapped I/O cut syscalls; temp tables/sorts stay in RAM. Values are
  // modest — this DB is small — and harmless when the file is smaller still.
  sqlite.pragma("cache_size = -16000"); // ~16 MiB (negative = KiB)
  sqlite.pragma("mmap_size = 134217728"); // 128 MiB
  sqlite.pragma("temp_store = MEMORY");
}
