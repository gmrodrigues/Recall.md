import { Store, ensure } from "../src/core.js";
import { compactSession } from "../web/study-model.js";

class Workspace extends Store {
  constructor(projectId, rows) {
    super(null);
    this.projectId = projectId;
    this.records = new Map(rows.map(({ kind, id, data }) => [JSON.stringify([kind, id]), data]));
    this.original = new Map(this.records);
  }

  config() { return { name: "Meu espaço", projectId: this.projectId }; }
  projectIdentity() { return this.projectId; }
  mutate(run) { return run(); }

  value(kind, id) {
    const data = this.records.get(JSON.stringify([kind, id]));
    return data === undefined ? undefined : JSON.parse(data);
  }

  put(kind, id, value) {
    this.records.set(JSON.stringify([kind, id]), JSON.stringify(value));
  }

  remove(kind, id) { this.records.delete(JSON.stringify([kind, id])); }

  values(kind) {
    return [...this.records].filter(([key]) => JSON.parse(key)[0] === kind).map(([, data]) => JSON.parse(data));
  }

  readCollection(name) { return this.value("settings", name); }
  writeCollection(name, value) { this.put("settings", name, value); }
  readUnits() { return this.values("unit"); }
  checkUnitPath(file, old, units) {
    ensure(typeof file === "string" && file.length <= 500 && !file.includes("\\")
      && file.split("/").every(part => part && part !== "." && part !== ".."), "Caminho inválido.");
    ensure(old || !units.some(unit => unit.file === file), "Já existe um arquivo nesse caminho.", 409);
  }

  writeUnit(file, data, description) {
    this.put("unit", data.id, { ...data, file, description, version: crypto.randomUUID() });
  }

  events(kind, unit) {
    return this.values(kind).filter(event => !unit || event.unit === unit)
      .sort((a, b) => a.created.localeCompare(b.created));
  }

  event(kind, data) {
    const record = { id: crypto.randomUUID(), created: new Date().toISOString(), ...data };
    this.put(kind, record.id, record);
    return record;
  }

  studySessions() { return this.values("session").sort((a, b) => b.startedAt - a.startedAt); }

  saveStudySession(provisional) {
    let record;
    try { record = compactSession(provisional, this.projectId); }
    catch (error) { ensure(false, error.message); }
    const previous = this.value("session", record.id);
    ensure(!previous || JSON.stringify(previous) === JSON.stringify(record),
      "Este UUID já possui outro registro de sessão.", 409);
    this.put("session", record.id, record);
    return record;
  }
}

export async function withWorkspace(db, owner, run) {
  let snapshot = await db.prepare(`SELECT w.project_id, w.revision, r.kind, r.id, r.data
    FROM study_workspaces w LEFT JOIN study_records r ON r.owner = w.owner WHERE w.owner = ?`)
    .bind(owner).all();
  if (!snapshot.results.length) {
    await db.prepare("INSERT OR IGNORE INTO study_workspaces (owner, project_id) VALUES (?, ?)")
      .bind(owner, crypto.randomUUID()).run();
    return withWorkspace(db, owner, run);
  }
  const { project_id: projectId, revision } = snapshot.results[0];
  const workspace = new Workspace(projectId, snapshot.results.filter(row => row.kind !== null));
  const result = await run(workspace);
  const guard = "EXISTS (SELECT 1 FROM study_workspaces WHERE owner = ? AND revision = ?)";
  const writes = [];
  for (const [key, data] of workspace.records) {
    if (workspace.original.get(key) === data) continue;
    ensure(new TextEncoder().encode(data).byteLength < 1_900_000, "Registro grande demais.", 413);
    const [kind, id] = JSON.parse(key);
    writes.push(db.prepare(`INSERT INTO study_records (owner, kind, id, data)
      SELECT ?, ?, ?, ? WHERE ${guard}
      ON CONFLICT (owner, kind, id) DO UPDATE SET data = excluded.data`)
      .bind(owner, kind, id, data, owner, revision));
  }
  for (const key of workspace.original.keys()) {
    if (workspace.records.has(key)) continue;
    const [kind, id] = JSON.parse(key);
    writes.push(db.prepare(`DELETE FROM study_records WHERE owner = ? AND kind = ? AND id = ? AND ${guard}`)
      .bind(owner, kind, id, owner, revision));
  }
  if (writes.length) {
    writes.push(db.prepare("UPDATE study_workspaces SET revision = revision + 1 WHERE owner = ? AND revision = ?")
      .bind(owner, revision));
    const results = await db.batch(writes);
    ensure(results.at(-1).meta.changes === 1, "Outra operação atualizou seu espaço. Reabra e tente novamente.", 409);
  }
  return result;
}
