import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, openSync, closeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
export class ControlRegistry {
  constructor(directory, create = false) {
    if (create) mkdirSync(directory, { mode: 0o700 });
    const dir = lstatSync(directory);
    if (!dir.isDirectory() || dir.uid !== process.getuid() || dir.mode & 0o077)
      throw Error('Select a private control directory owned by this user.');
    const path = join(directory, 'control.sqlite');
    if (create) closeSync(openSync(path, 'wx', 0o600));
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid() || file.mode & 0o077)
      throw Error('Unsafe control registry.');
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=1500');
    if (create)
      this.db.exec(`BEGIN IMMEDIATE;
   CREATE TABLE agent(id TEXT PRIMARY KEY,adapters TEXT,seen INTEGER,rss INTEGER,control TEXT);
   CREATE TABLE action(id INTEGER PRIMARY KEY,agent TEXT,adapter TEXT,intent TEXT,started INTEGER,elapsed INTEGER,outcome TEXT);
   COMMIT`);
  }
  start(adapters) {
    const id = randomUUID(),
      now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Expiring an old heartbeat fences a returning process. No uncertain operation is replayed.
      this.db
        .prepare(
          "UPDATE action SET outcome='unknown' WHERE outcome='running' AND agent IN (SELECT id FROM agent WHERE seen<?)",
        )
        .run(now - 60000);
      this.db.prepare('DELETE FROM agent WHERE seen<?').run(now - 60000);
      if (this.db.prepare('SELECT count(*) AS n FROM agent').get().n >= 128)
        throw Error('Runtime connection limit.');
      this.db
        .prepare("INSERT INTO agent VALUES(?,?,?,?,'enabled')")
        .run(id, adapters.join(', '), now, process.memoryUsage.rss());
      this.db.exec('COMMIT');
      return id;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  heartbeat(id) {
    return this.db
      .prepare('UPDATE agent SET seen=?,rss=? WHERE id=? RETURNING control')
      .get(Date.now(), process.memoryUsage.rss(), id)?.control;
  }
  list() {
    return this.db
      .prepare('SELECT * FROM agent ORDER BY seen DESC')
      .all()
      .map((row) => ({ ...row, heartbeat: Date.now() - row.seen < 10000 ? 'recent' : 'stale' }));
  }
  history(id) {
    return this.db
      .prepare(
        'SELECT adapter,intent,started,elapsed,outcome FROM action WHERE agent=? ORDER BY id DESC LIMIT 32',
      )
      .all(id);
  }
  set(id, control) {
    if (!['enabled', 'paused', 'cancelled'].includes(control))
      throw Error('Invalid control state.');
    if (
      !this.db
        .prepare("UPDATE agent SET control=? WHERE id=? AND control NOT IN ('cancelled','closed')")
        .run(control, id).changes
    )
      throw Error('Agent has already ended.');
  }
  begin(agent, adapter, intent) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT control FROM agent WHERE id=?').get(agent);
      if (!row || row.control !== 'enabled') throw Error('Runtime dispatch suspended by operator.');
      const active = this.db
        .prepare("SELECT count(*) AS n FROM action WHERE agent=? AND outcome='running'")
        .get(agent).n;
      if (active >= 8) throw Error('Runtime in-flight limit reached.');
      this.db.exec(
        "DELETE FROM action WHERE id IN (SELECT id FROM action WHERE outcome!='running' ORDER BY id DESC LIMIT -1 OFFSET 1023)",
      );
      const result = this.db
        .prepare(
          "INSERT INTO action(agent,adapter,intent,started,outcome) VALUES(?,?,?,?,'running')",
        )
        .run(agent, adapter, intent, Date.now());
      this.db.exec('COMMIT');
      return result.lastInsertRowid;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  finish(id, started, outcome) {
    this.db
      .prepare("UPDATE action SET elapsed=?,outcome=? WHERE id=? AND outcome='running'")
      .run(Math.round(performance.now() - started), outcome, id);
  }
  end(agent) {
    this.db
      .prepare(
        "UPDATE agent SET control=CASE WHEN control='cancelled' THEN control ELSE 'closed' END,seen=? WHERE id=?",
      )
      .run(Date.now(), agent);
    this.db
      .prepare("UPDATE action SET outcome='unknown' WHERE agent=? AND outcome='running'")
      .run(agent);
  }
  close() {
    this.db.close();
  }
}
