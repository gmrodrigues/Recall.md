import { createHash } from "node:crypto";
import { z } from "zod";
import { ensure } from "../src/core.js";

const body = z.string().trim().min(1).max(20000);
const reference = z.string().trim().min(1).max(4000).optional();
const question = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("choice"), prompt: body, options: z.array(body).min(2).max(12),
    answer: z.number().int().min(0).max(11), explanation: body.optional(), source: reference,
  }),
  z.object({
    type: z.literal("text"), prompt: body, answer: body, explanation: body.optional(), source: reference,
  }),
]);
const card = z.object({ front: body, back: body, source: reference });

const content = {
  questions: z.array(question).max(100).optional(),
  cards: z.array(card).max(100).optional(),
};

export const importSchema = {
  request_id: z.string().trim().min(1).max(128).describe("Chave estável do lote. Reuse a mesma chave ao repetir os mesmos dados."),
  plan: z.string().trim().min(1).max(120).describe("Nome do plano de estudo, usado como deck das novas fichas."),
  modules: z.array(z.object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(100000).optional(),
    sources: z.array(z.string().max(4000)).max(30).optional(),
    ...content,
  })).max(24).optional().describe("Módulos novos. Cada módulo vira uma ficha de conteúdo."),
  additions: z.array(z.object({
    unit_id: z.string().trim().min(1).max(120),
    ...content,
  })).max(24).optional().describe("Questões e cartões a acrescentar a fichas existentes do plano."),
};

export function importStudyMaterial(store, input) {
  const encoded = JSON.stringify(input);
  ensure(new TextEncoder().encode(encoded).byteLength <= 900000, "Divida o material em lotes menores.", 413);
  const fingerprint = createHash("sha256").update(encoded).digest("hex");
  const previous = store.value("mcp-import", input.request_id);
  if (previous) {
    ensure(previous.fingerprint === fingerprint, "Esta chave de lote já foi usada com outros dados.", 409);
    return { ...previous.summary, replay: true };
  }

  const deck = store.deckCatalog().find(item => item.name === input.plan);
  ensure(!deck || deck.status === "active", "O plano precisa estar ativo.", 409);
  if (!deck) store.changeDeck({ action: "create", name: input.plan });
  const units = [];
  let questions = 0;
  let cards = 0;
  for (const module of input.modules ?? []) {
    const unit = store.save({ ...module, deck: input.plan });
    questions += unit.questions.length;
    cards += unit.cards.length;
    units.push({ id: unit.id, title: unit.title, operation: "created" });
  }
  for (const addition of input.additions ?? []) {
    const unit = store.get(addition.unit_id);
    ensure(unit.deck === input.plan, "Ficha não encontrada neste plano.", 404);
    const newQuestions = addition.questions ?? [];
    const newCards = addition.cards ?? [];
    ensure(newQuestions.length + newCards.length > 0, "Informe questões ou cartões para acrescentar.");
    store.save({
      version: unit.version, questions: [...unit.questions, ...newQuestions],
      cards: [...unit.cards, ...newCards],
    }, unit.id);
    questions += newQuestions.length;
    cards += newCards.length;
    units.push({ id: unit.id, title: unit.title, operation: "updated" });
  }

  const summary = { plan: input.plan, planCreated: !deck, units, questions, cards };
  store.put("mcp-import", input.request_id, { fingerprint, summary });
  return { ...summary, replay: false };
}
