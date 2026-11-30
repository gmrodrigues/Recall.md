import { createHash } from "node:crypto";
import { ensure } from "../src/core.js";
import { materialLinkIdentity, materialPageLinks, materialPages, mergeReadingProgress } from "../src/material.js";

const hashLink = link => createHash("sha256").update(materialLinkIdentity(link)).digest("hex");

export function progress(store) {
  const scope = (unit, hash) => materialPages(unit).some(page =>
    materialPageLinks(unit, page.id).some(link => hashLink(link) === hash));
  const notes = hash => store.values("note").filter(note => note.hash === hash)
    .sort((a, b) => a.position - b.position)
    .map(({ image, hash: _, ...note }) => ({ ...note, hasImage: Boolean(image) }));
  function reading(unit, entry) {
    if (!entry) return null;
    const allowed = new Set(materialPages(unit).map(page => page.id));
    const visited = entry.visited.filter(page => allowed.has(page));
    return { ...entry, visited, lastPage: allowed.has(entry.lastPage) ? entry.lastPage : visited.at(-1) ?? null };
  }

  return {
    read(id) { return reading(store.get(id), store.value("progress", id)); },
    save(entries) {
      ensure(Array.isArray(entries) && entries.length <= 100, "Lote de progresso inválido.");
      const units = new Map(store.list({ includeHidden: true }).map(unit => [unit.id, unit]));
      return entries.flatMap(entry => {
        ensure(typeof entry?.unit === "string" && Array.isArray(entry.visited) && entry.visited.length <= 100
          && entry.visited.every(page => typeof page === "string" && page.length <= 120)
          && typeof entry.lastPage === "string" && entry.lastPage.length <= 120
          && Number.isSafeInteger(entry.changedAt) && entry.changedAt > 0, "Progresso de leitura inválido.");
        const unit = units.get(entry.unit);
        if (!unit) return [];
        const current = reading(unit, { unit: entry.unit, lastPage: entry.lastPage, visited: entry.visited,
          changedAt: Math.min(entry.changedAt, Date.now()) });
        if (!current.lastPage) return [];
        const merged = mergeReadingProgress(reading(unit, store.value("progress", entry.unit)), current);
        store.put("progress", entry.unit, merged);
        return [merged];
      });
    },
    links(id) {
      const unit = store.get(id);
      return materialPages(unit).flatMap(page => materialPageLinks(unit, page.id).flatMap(link => {
        const hash = hashLink(link);
        const record = store.value("link", hash);
        const annotations = notes(hash);
        return record || annotations.length ? [{ ...record, page: page.id, url: link.url, hash,
          ...(annotations.length ? { notes: annotations } : {}) }] : [];
      }));
    },
    completeLink(id, { page, url, startedAt, completed = true, notes: drafts = [] }) {
      const link = materialPageLinks(store.get(id), page).find(item => item.url === url);
      ensure(link, "Link indisponível nesta página.", 404);
      const now = Date.now();
      ensure(typeof completed === "boolean" && (!completed || (Number.isSafeInteger(startedAt)
        && startedAt > 0 && startedAt <= now)), "Conclusão inválida.");
      ensure(Array.isArray(drafts) && drafts.length <= 100, "Informe até 100 anotações.");
      const hash = hashLink(link);
      if (completed && !store.value("link", hash)) store.put("link", hash, { startedAt, completedAt: now });
      for (const [index, note] of drafts.entries()) {
        ensure(typeof note?.id === "string" && /^[0-9a-f-]{36}$/i.test(note.id), "ID de anotação inválido.");
        ensure(typeof note.text === "string" && note.text.length <= 1024, "Texto de anotação inválido.");
        const image = note.image || null;
        ensure(!image || (typeof image === "string" && image.length <= 699100
          && /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)), "Imagem inválida.");
        ensure(Boolean(note.text.trim()) !== Boolean(image), "Informe texto ou imagem.");
        if (!store.value("note", note.id)) store.put("note", note.id, {
          id: note.id, hash, position: now * 100 + index, text: note.text.trim(), image,
          sourceUrl: url, sourcePage: page,
        });
      }
      const annotations = notes(hash);
      return { ...store.value("link", hash), page, url, hash, ...(annotations.length ? { notes: annotations } : {}) };
    },
    note(id, hash, noteId) {
      ensure(scope(store.get(id), hash), "Anotação indisponível.", 404);
      const note = store.value("note", noteId);
      ensure(note?.hash === hash && note.image, "Imagem indisponível.", 404);
      const [header, data] = note.image.split(",");
      return { type: header.slice(5, -7), data: Uint8Array.from(atob(data), char => char.charCodeAt(0)) };
    },
    remove(id, hash, noteId) {
      ensure(scope(store.get(id), hash), "Link indisponível.", 404);
      if (store.value("note", noteId)?.hash === hash) store.remove("note", noteId);
      return notes(hash);
    },
  };
}
