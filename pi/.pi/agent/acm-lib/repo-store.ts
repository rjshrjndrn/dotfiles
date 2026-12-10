// RepoStore: repo-scoped, worktree-shared knowledge store backed by node:sqlite.
//
// Replaces the LadybugDB (Kuzu fork) engine, whose WAL corrupts on abrupt exit
// and gets wiped on next start. SQLite in WAL mode self-recovers after a crash,
// so no data-loss / "delete corrupt db" class exists here.
//
// All worktrees of a repo resolve to one db (see git-root.ts detectRepoRoot),
// giving a single shared, queryable knowledge base across sessions.

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface RepoEvent {
  id: string;
  toolName: string;
  keyTerms: string;
  eventType: string;
  files: string[];
  sessionId: string;
  timestamp: number;
  summary?: string;
  worktree?: string;
  expiresAt?: number;
}

export interface RepoSession {
  id: string;
  startTime: number;
  cwd: string;
  gitRoot: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS nodes (
  id          TEXT PRIMARY KEY,
  type        TEXT NOT NULL,          -- fact | file | concept | discussion | tool_result | session
  label       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  event_type  TEXT,                   -- tool_result events only
  summary     TEXT,
  session     TEXT,
  worktree    TEXT,
  ts          INTEGER NOT NULL,
  expires_at  INTEGER                 -- explicit TTL for facts; null = never
);

CREATE TABLE IF NOT EXISTS edges (
  src       TEXT NOT NULL,
  dst       TEXT NOT NULL,
  rel       TEXT NOT NULL,          -- references | follows | relates_to | derived_from
  session   TEXT,
  ts        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_edges_src ON edges(src, rel);
CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst, rel);

CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
  id UNINDEXED, label, body, tokenize='porter'
);
`;

export class RepoStore {
  private dbPath: string;
  private db: DatabaseSync | null = null;
  private lastPerSession: Map<string, string> = new Map();

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  private conn(): DatabaseSync {
    if (!this.db) throw new Error("RepoStore not initialized");
    return this.db;
  }

  private upsertFts(id: string, label: string, body: string): void {
    const db = this.conn();
    db.prepare("DELETE FROM nodes_fts WHERE id = ?").run(id);
    db.prepare("INSERT INTO nodes_fts(id, label, body) VALUES(?, ?, ?)").run(id, label, body);
  }

  private fileNodeId(path: string): string {
    return "file::" + path;
  }

  // Build an FTS5 OR query from free text: each whitespace-delimited term is
  // quoted (so punctuation can't break MATCH) and combined with OR, matching
  // the legacy "any word" search contract.
  private ftsQuery(text: string): string {
    return text
      .trim()
      .split(/\s+/)
      .filter((t) => t.length > 0)
      .map((t) => `"${t.replace(/"/g, '""')}"`)
      .join(" OR ");
  }

  registerSession(info: RepoSession): void {
    const db = this.conn();
    db.prepare(
      `INSERT INTO nodes(id, type, label, body, ts) VALUES(?, 'session', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET label = excluded.label, body = excluded.body, ts = excluded.ts`,
    ).run(info.id, info.cwd, info.gitRoot, info.startTime);
  }

  writeEvent(event: RepoEvent): void {
    const db = this.conn();
    // A re-write of a known event (slides re-insert old results) must not
    // touch the follows chain: it added duplicate and backward edges.
    const isNew = !db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(event.id);
    const prevId = isNew ? this.lastPerSession.get(event.sessionId) : undefined;
    if (isNew) this.lastPerSession.set(event.sessionId, event.id);

    // Upsert the tool_result node.
    db.prepare(
      `INSERT INTO nodes(id, type, label, body, event_type, summary, session, worktree, ts, expires_at)
       VALUES(?, 'tool_result', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         label = excluded.label, body = excluded.body, event_type = excluded.event_type,
         summary = excluded.summary, session = excluded.session,
         worktree = excluded.worktree, ts = excluded.ts, expires_at = excluded.expires_at`,
    ).run(
      event.id,
      event.toolName,
      event.keyTerms,
      event.eventType,
      event.summary ?? "",
      event.sessionId,
      event.worktree ?? null,
      event.timestamp,
      event.expiresAt ?? null,
    );
    this.upsertFts(event.id, event.toolName, event.keyTerms);

    // Rebuild file/session edges for this event (idempotent on re-write).
    db.prepare("DELETE FROM edges WHERE src = ? AND rel IN ('references', 'belongs_to')").run(event.id);
    for (const fp of event.files) {
      const fid = this.fileNodeId(fp);
      db.prepare(
        "INSERT INTO nodes(id, type, label, ts) VALUES(?, 'file', ?, ?) ON CONFLICT(id) DO NOTHING",
      ).run(fid, fp, event.timestamp);
      db.prepare(
        "INSERT INTO edges(src, dst, rel, session, ts) VALUES(?, ?, 'references', ?, ?)",
      ).run(event.id, fid, event.sessionId, event.timestamp);
    }
    // Session-scoped events link to their session; the session graph passes an
    // empty sessionId (single global chain) and has no session node to link.
    if (event.sessionId) {
      db.prepare(
        "INSERT INTO edges(src, dst, rel, session, ts) VALUES(?, ?, 'belongs_to', ?, ?)",
      ).run(event.id, event.sessionId, event.sessionId, event.timestamp);
    }

    // Chain within the same session only.
    if (prevId) {
      db.prepare(
        "INSERT INTO edges(src, dst, rel, session, ts) VALUES(?, ?, 'follows', ?, ?)",
      ).run(prevId, event.id, event.sessionId, event.timestamp);
    }
  }

  // Writes are immediate and durable under WAL; nothing to flush.
  flushWrites(): void {}

  private filesFor(id: string): string[] {
    return (
      this.conn()
        .prepare(
          `SELECT n.label AS label FROM edges e JOIN nodes n ON n.id = e.dst
           WHERE e.src = ? AND e.rel = 'references' ORDER BY n.label`,
        )
        .all(id) as any[]
    ).map((r) => r.label);
  }

  private toEvent(row: any): RepoEvent {
    return {
      id: row.id,
      toolName: row.label,
      keyTerms: row.body,
      eventType: row.event_type,
      files: this.filesFor(row.id),
      sessionId: row.session,
      timestamp: row.ts,
      summary: row.summary ?? "",
    };
  }

  queryByFile(filePath: string): RepoEvent[] {
    const rows = this.conn()
      .prepare(
        `SELECT n.* FROM nodes n JOIN edges e ON e.src = n.id
         WHERE e.rel = 'references' AND e.dst = ? AND n.type = 'tool_result'
         ORDER BY n.ts DESC`,
      )
      .all(this.fileNodeId(filePath)) as any[];
    return rows.map((r) => this.toEvent(r));
  }

  queryByKeyword(keyword: string): RepoEvent[] {
    const words = keyword.toLowerCase().split(/\s+/).filter((w) => w.length > 0);
    if (words.length === 0) return [];
    const clause = words.map(() => "(lower(body) LIKE ? OR lower(summary) LIKE ?)").join(" OR ");
    const args: string[] = [];
    for (const w of words) args.push(`%${w}%`, `%${w}%`);
    const rows = this.conn()
      .prepare(`SELECT * FROM nodes WHERE type = 'tool_result' AND (${clause}) ORDER BY ts DESC`)
      .all(...args) as any[];
    return rows.map((r) => this.toEvent(r));
  }

  getRelated(id: string): RepoEvent[] {
    const rows = this.conn()
      .prepare(
        `SELECT DISTINCT n.* FROM nodes n JOIN edges e ON e.src = n.id
         WHERE e.rel = 'references' AND n.type = 'tool_result' AND n.id <> ?
           AND e.dst IN (SELECT dst FROM edges WHERE src = ? AND rel = 'references')
         ORDER BY n.ts DESC`,
      )
      .all(id, id) as any[];
    return rows.map((r) => this.toEvent(r));
  }

  getSequence(
    id: string,
    direction: "forward" | "backward" = "forward",
    maxDepth = 1,
  ): RepoEvent[] {
    // Walk the follows chain up to maxDepth hops (cycle-safe via UNION).
    const seed =
      direction === "forward"
        ? "SELECT dst AS id, 1 AS depth FROM edges WHERE src = ? AND rel = 'follows'"
        : "SELECT src AS id, 1 AS depth FROM edges WHERE dst = ? AND rel = 'follows'";
    const step =
      direction === "forward"
        ? "SELECT e.dst, s.depth + 1 FROM edges e JOIN seq s ON e.src = s.id WHERE e.rel = 'follows' AND s.depth < ?"
        : "SELECT e.src, s.depth + 1 FROM edges e JOIN seq s ON e.dst = s.id WHERE e.rel = 'follows' AND s.depth < ?";
    const order = direction === "forward" ? "ASC" : "DESC";
    const sql =
      `WITH RECURSIVE seq(id, depth) AS (${seed} UNION ${step})
       SELECT DISTINCT n.* FROM seq JOIN nodes n ON n.id = seq.id
       ORDER BY n.ts ${order}`;
    const rows = this.conn().prepare(sql).all(id, maxDepth) as any[];
    return rows.map((r) => this.toEvent(r));
  }

  getSessions(): RepoSession[] {
    return (
      this.conn().prepare("SELECT * FROM nodes WHERE type = 'session' ORDER BY ts DESC").all() as any[]
    ).map((r) => ({ id: r.id, startTime: r.ts, cwd: r.label, gitRoot: r.body }));
  }

  getSessionEvents(sessionId: string): RepoEvent[] {
    const rows = this.conn()
      .prepare("SELECT * FROM nodes WHERE type = 'tool_result' AND session = ? ORDER BY ts ASC")
      .all(sessionId) as any[];
    return rows.map((r) => this.toEvent(r));
  }

  queryByEventType(eventType: string, limit = 20): RepoEvent[] {
    const rows = this.conn()
      .prepare(
        "SELECT * FROM nodes WHERE type = 'tool_result' AND event_type = ? ORDER BY ts DESC LIMIT ?",
      )
      .all(eventType, limit) as any[];
    return rows.map((r) => this.toEvent(r));
  }

  precheckFile(filePath: string): {
    eventCount: number;
    lastTouched: number;
    sessions: string[];
    recentKeyTerms: string[];
  } {
    const events = this.queryByFile(filePath);
    if (events.length === 0) return { eventCount: 0, lastTouched: 0, sessions: [], recentKeyTerms: [] };
    return {
      eventCount: events.length,
      lastTouched: Math.max(...events.map((e) => e.timestamp)),
      sessions: [...new Set(events.map((e) => e.sessionId))],
      recentKeyTerms: events
        .slice(0, 5)
        .flatMap((e) => e.keyTerms.split(/\s+/))
        .filter((w, i, arr) => w.length > 0 && arr.indexOf(w) === i)
        .slice(0, 10),
    };
  }

  getStats(): { events: number; files: number; sessions: number } {
    const c = (t: string) =>
      (this.conn().prepare("SELECT count(*) AS c FROM nodes WHERE type = ?").get(t) as any).c as number;
    return { events: c("tool_result"), files: c("file"), sessions: c("session") };
  }

  getHotFiles(limit = 10): { path: string; refCount: number }[] {
    return (
      this.conn()
        .prepare(
          `SELECT n.label AS path, count(*) AS refCount
           FROM edges e JOIN nodes n ON n.id = e.dst
           WHERE e.rel = 'references' GROUP BY e.dst
           ORDER BY refCount DESC LIMIT ?`,
        )
        .all(limit) as any[]
    ).map((r) => ({ path: r.path, refCount: r.refCount }));
  }

  deleteEvents(ids: string[]): number {
    if (ids.length === 0) return 0;
    const db = this.conn();
    let deleted = 0;
    for (const id of ids) {
      db.prepare("DELETE FROM edges WHERE src = ? OR dst = ?").run(id, id);
      db.prepare("DELETE FROM nodes_fts WHERE id = ?").run(id);
      const res = db.prepare("DELETE FROM nodes WHERE id = ? AND type = 'tool_result'").run(id);
      if (Number(res.changes) > 0) {
        deleted++;
        this.lastPerSession.forEach((v, k) => {
          if (v === id) this.lastPerSession.delete(k);
        });
      }
    }
    // Orphan-clean file nodes no longer referenced by any event.
    db.prepare(
      `DELETE FROM nodes WHERE type = 'file'
       AND id NOT IN (SELECT dst FROM edges WHERE rel = 'references')`,
    ).run();
    return deleted;
  }

  // ---- Garbage collection ----

  // A: delete tool_result events older than cutoffMs. Facts are never touched
  // here; their obsolescence is governed solely by explicit TTL (see
  // collectGarbageExpired).
  collectGarbageByAge(cutoffMs: number, dryRun = false): number {
    // user_note events are curated saved memory; they are durable and never
    // age out. Their lifetime is governed only by explicit TTL.
    const ids = (
      this.conn()
        .prepare(
          "SELECT id FROM nodes WHERE type = 'tool_result' AND event_type != 'user_note' AND ts < ?",
        )
        .all(cutoffMs) as any[]
    ).map((r) => r.id);
    if (dryRun) return ids.length;
    return this.deleteEvents(ids);
  }

  // B: delete file nodes whose (worktree-relative) path no longer exists. The
  // caller supplies fileExists, which must resolve the path against the SHARED
  // main repo root -- so deleting a worktree never orphans a file still present
  // in the canonical checkout. Events survive; only the dangling file node and
  // its reference edges are removed.
  collectGarbageOrphans(fileExists: (relPath: string) => boolean, dryRun = false): number {
    const db = this.conn();
    const files = db.prepare("SELECT id, label FROM nodes WHERE type = 'file'").all() as any[];
    const dead = files.filter((f) => !fileExists(f.label));
    if (dryRun) return dead.length;
    for (const f of dead) {
      db.prepare("DELETE FROM edges WHERE dst = ? AND rel = 'references'").run(f.id);
      db.prepare("DELETE FROM nodes WHERE id = ?").run(f.id);
    }
    return dead.length;
  }

  // D: delete sessions whose worktree directory (session.cwd) is gone, along
  // with their events. worktreeAlive is injected so the fs check stays out of
  // the store. Events are removed via deleteEvents (cascading edges/files);
  // the session node itself is then dropped.
  collectGarbageStale(worktreeAlive: (cwd: string) => boolean, dryRun = false): number {
    const db = this.conn();
    const sessions = db.prepare("SELECT id, label FROM nodes WHERE type = 'session'").all() as any[];
    const dead = sessions.filter((s) => !worktreeAlive(s.label));
    if (dryRun) return dead.length;
    for (const s of dead) {
      const eventIds = (
        db
          .prepare("SELECT src FROM edges WHERE dst = ? AND rel = 'belongs_to'")
          .all(s.id) as any[]
      ).map((r) => r.src);
      this.deleteEvents(eventIds);
      db.prepare("DELETE FROM edges WHERE src = ? OR dst = ?").run(s.id, s.id);
      db.prepare("DELETE FROM nodes WHERE id = ?").run(s.id);
    }
    return dead.length;
  }

  // E: collapse identical tool_result events, keeping the newest by timestamp.
  // Identity = (toolName, keyTerms, event_type, sorted file list). The follows
  // chain may fragment when a middle event is removed; that is accepted for
  // simplicity.
  collectGarbageDedup(dryRun = false): number {
    const db = this.conn();
    const events = db
      .prepare("SELECT id, label, body, event_type, ts FROM nodes WHERE type = 'tool_result'")
      .all() as any[];
    const groups = new Map<string, { id: string; ts: number }[]>();
    for (const e of events) {
      const files = this.filesFor(e.id).slice().sort().join("|");
      const key = JSON.stringify([e.label, e.body, e.event_type, files]);
      const arr = groups.get(key) ?? [];
      arr.push({ id: e.id, ts: e.ts });
      groups.set(key, arr);
    }
    const toDelete: string[] = [];
    for (const arr of groups.values()) {
      if (arr.length < 2) continue;
      arr.sort((a, b) => b.ts - a.ts); // newest first
      toDelete.push(...arr.slice(1).map((x) => x.id)); // drop all but newest
    }
    if (dryRun) return toDelete.length;
    return this.deleteEvents(toDelete);
  }

  // TTL: delete any node whose explicit expiry has passed -- facts set via
  // acm_save_memory and ttl'd user_note events alike. A null expires_at means
  // permanent, so notes the user did not opt to expire are never removed,
  // preserving the durable save-memory contract. Cleans node, edges, and FTS.
  collectGarbageExpired(now: number, dryRun = false): number {
    const db = this.conn();
    const ids = (
      db
        .prepare("SELECT id FROM nodes WHERE expires_at IS NOT NULL AND expires_at < ?")
        .all(now) as any[]
    ).map((r) => r.id);
    if (dryRun) return ids.length;
    for (const id of ids) {
      db.prepare("DELETE FROM edges WHERE src = ? OR dst = ?").run(id, id);
      db.prepare("DELETE FROM nodes_fts WHERE id = ?").run(id);
      db.prepare("DELETE FROM nodes WHERE id = ?").run(id);
    }
    return ids.length;
  }

  // Number of free pages sitting in the db file (grows as rows are deleted).
  freelistCount(): number {
    return (this.conn().prepare("PRAGMA freelist_count").get() as any).freelist_count as number;
  }

  // F: fold the WAL back in and physically shrink the file, reclaiming pages
  // freed by prior deletes. VACUUM cannot run inside a transaction; the store
  // never holds an explicit one, so this is safe.
  vacuum(): void {
    const db = this.conn();
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.exec("VACUUM");
  }

  // Orchestrate all GC categories and report per-category counts. Categories
  // whose predicate is omitted are skipped (count 0). Order: stale (drops whole
  // dead sessions first) -> age -> dedup -> expired -> orphan (cleans file
  // nodes whose path is gone) -> vacuum (reclaim space). dryRun counts
  // candidates and mutates nothing.
  collectGarbage(opts: {
    now?: number;
    maxAgeDays?: number;
    worktreeAlive?: (cwd: string) => boolean;
    fileExists?: (relPath: string) => boolean;
    dedup?: boolean;
    vacuum?: boolean;
    dryRun?: boolean;
  }): { stale: number; age: number; dedup: number; expired: number; orphan: number } {
    const now = opts.now ?? Date.now();
    const dry = opts.dryRun ?? false;

    // Run every category with real deletes so cascades resolve, giving accurate
    // per-category attribution. For a dry-run we do this inside a transaction
    // and roll it back, so the reported counts are exactly what an apply would
    // produce, while nothing is actually mutated. lastPerSession is snapshotted
    // since ROLLBACK reverts the db but not that in-memory chain map.
    const run = (): GcReport => {
      const stale = opts.worktreeAlive ? this.collectGarbageStale(opts.worktreeAlive) : 0;
      const age =
        opts.maxAgeDays !== undefined
          ? this.collectGarbageByAge(now - opts.maxAgeDays * 86_400_000)
          : 0;
      const dedup = opts.dedup === false ? 0 : this.collectGarbageDedup();
      const expired = this.collectGarbageExpired(now);
      const orphan = opts.fileExists ? this.collectGarbageOrphans(opts.fileExists) : 0;
      return { stale, age, dedup, expired, orphan };
    };

    if (dry) {
      const db = this.conn();
      const snapshot = new Map(this.lastPerSession);
      db.exec("BEGIN");
      try {
        return run();
      } finally {
        db.exec("ROLLBACK");
        this.lastPerSession = snapshot;
      }
    }

    const report = run();
    if (opts.vacuum !== false) this.vacuum();
    return report;
  }

  // ---- Knowledge-graph layer: facts, relations, discovery ----

  addNode(node: {
    id: string;
    type: string;
    label: string;
    body?: string;
    session?: string;
    worktree?: string;
    timestamp?: number;
    expiresAt?: number;
  }): void {
    const db = this.conn();
    const body = node.body ?? "";
    const ts = node.timestamp ?? Date.now();
    db.prepare(
      `INSERT INTO nodes(id, type, label, body, session, worktree, ts, expires_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         type = excluded.type, label = excluded.label, body = excluded.body,
         session = excluded.session, worktree = excluded.worktree, ts = excluded.ts,
         expires_at = excluded.expires_at`,
    ).run(
      node.id,
      node.type,
      node.label,
      body,
      node.session ?? null,
      node.worktree ?? null,
      ts,
      node.expiresAt ?? null,
    );
    this.upsertFts(node.id, node.label, body);
  }

  addRelation(src: string, dst: string, rel: string, opts: { session?: string; timestamp?: number } = {}): void {
    this.conn()
      .prepare("INSERT INTO edges(src, dst, rel, session, ts) VALUES(?, ?, ?, ?, ?)")
      .run(src, dst, rel, opts.session ?? null, opts.timestamp ?? Date.now());
  }

  search(query: string, opts: { types?: string[]; limit?: number } = {}): {
    id: string;
    type: string;
    label: string;
    body: string;
  }[] {
    const q = this.ftsQuery(query);
    if (!q) return [];
    const limit = opts.limit ?? 20;
    let sql =
      `SELECT n.id, n.type, n.label, n.body FROM nodes_fts f
       JOIN nodes n ON n.id = f.id
       WHERE nodes_fts MATCH ?`;
    const args: any[] = [q];
    if (opts.types && opts.types.length > 0) {
      sql += ` AND n.type IN (${opts.types.map(() => "?").join(",")})`;
      args.push(...opts.types);
    }
    sql += " ORDER BY bm25(nodes_fts) LIMIT ?";
    args.push(limit);
    return this.conn().prepare(sql).all(...args) as any[];
  }

  neighbors(id: string, opts: { rel?: string; direction?: "out" | "in" } = {}): {
    id: string;
    type: string;
    label: string;
    rel: string;
  }[] {
    const dir = opts.direction ?? "out";
    const joinCol = dir === "out" ? "e.dst" : "e.src";
    const matchCol = dir === "out" ? "e.src" : "e.dst";
    let sql =
      `SELECT n.id, n.type, n.label, e.rel FROM edges e JOIN nodes n ON n.id = ${joinCol}
       WHERE ${matchCol} = ?`;
    const args: any[] = [id];
    if (opts.rel) {
      sql += " AND e.rel = ?";
      args.push(opts.rel);
    }
    sql += " ORDER BY e.rel, n.id";
    return this.conn().prepare(sql).all(...args) as any[];
  }

  traverse(id: string, opts: { maxDepth?: number; rel?: string } = {}): {
    id: string;
    type: string;
    label: string;
    depth: number;
  }[] {
    const maxDepth = opts.maxDepth ?? 3;
    const relFilter = opts.rel ? "AND e.rel = ?" : "";
    const sql =
      `WITH RECURSIVE reach(id, depth) AS (
         SELECT ?, 0
         UNION
         SELECT e.dst, r.depth + 1 FROM edges e JOIN reach r ON e.src = r.id
         WHERE r.depth < ? ${relFilter}
       )
       SELECT n.id, n.type, n.label, min(reach.depth) AS depth
       FROM reach JOIN nodes n ON n.id = reach.id
       WHERE reach.id <> ?
       GROUP BY n.id ORDER BY depth, n.id`;
    const args: any[] = opts.rel ? [id, maxDepth, opts.rel, id] : [id, maxDepth, id];
    return this.conn().prepare(sql).all(...args) as any[];
  }

  // All distinct file paths, sorted — used by the session graph summary.
  fileList(): string[] {
    return (
      this.conn().prepare("SELECT label FROM nodes WHERE type = 'file' ORDER BY label").all() as any[]
    ).map((r) => r.label);
  }

  // FTS over tool_result events, returning the reconstructed event plus its
  // bm25 rank (lower is a better match).
  ftsSearchEvents(query: string, limit = 20): { event: RepoEvent; score: number }[] {
    const q = this.ftsQuery(query);
    if (!q) return [];
    // bm25 returns more-negative for better matches; negate so callers get a
    // positive relevance score where higher = better, sorted descending.
    const rows = this.conn()
      .prepare(
        `SELECT n.*, -bm25(nodes_fts) AS score FROM nodes_fts f
         JOIN nodes n ON n.id = f.id
         WHERE nodes_fts MATCH ? AND n.type = 'tool_result'
         ORDER BY score DESC LIMIT ?`,
      )
      .all(q, limit) as any[];
    return rows.map((r) => ({ event: this.toEvent(r), score: r.score }));
  }

  // Wipe all data (session graph reset between runs/tests).
  clear(): void {
    const db = this.conn();
    db.exec("DELETE FROM edges; DELETE FROM nodes; DELETE FROM nodes_fts;");
    this.lastPerSession.clear();
  }

  cooccur(id: string, rel: string): { id: string; type: string; label: string }[] {
    return this.conn()
      .prepare(
        `SELECT DISTINCT n.id, n.type, n.label
         FROM edges e1 JOIN edges e2 ON e1.dst = e2.dst
         JOIN nodes n ON n.id = e2.src
         WHERE e1.src = ? AND e2.src <> ? AND e1.rel = ? AND e2.rel = ?
         ORDER BY n.id`,
      )
      .all(id, id, rel, rel) as any[];
  }

  init(): void {
    if (this.db) return; // idempotent
    mkdirSync(dirname(this.dbPath), { recursive: true });
    const db = new DatabaseSync(this.dbPath);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 5000");
    // Shrink the WAL back to 4 MB after each checkpoint. Without a limit
    // SQLite reuses but never truncates it, and -wal files passed 100 MB.
    db.exec("PRAGMA journal_size_limit = 4194304");
    db.exec(SCHEMA);
    this.migrate(db);
    this.db = db;
  }

  // Idempotent, additive schema migrations for dbs created by older versions.
  private migrate(db: DatabaseSync): void {
    const cols = (db.prepare("PRAGMA table_info(nodes)").all() as any[]).map((r) => r.name);
    if (!cols.includes("expires_at")) {
      db.exec("ALTER TABLE nodes ADD COLUMN expires_at INTEGER");
    }
  }

  isReady(): boolean {
    return this.db !== null;
  }

  close(): void {
    if (!this.db) return;
    // Checkpoint so the WAL folds back into the main db and no -wal/-shm linger.
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      // best-effort
    }
    this.db.close();
    this.db = null;
  }
}
