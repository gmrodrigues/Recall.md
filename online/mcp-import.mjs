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
const planName = z.string().trim().min(1).max(120);
const requestId = z.string().trim().min(1).max(128)
  .describe("Chave estável do lote. Reuse a mesma chave ao repetir os mesmos dados.");
const card = z.object({ front: body, back: body, deck: planName.optional(), source: reference });
const page = z.object({
  title: z.string().trim().min(1).max(200),
  sections: z.array(z.object({
    title: z.string().max(200).optional(),
    text: z.string().max(100000).optional(),
    links: z.array(z.object({
      url: z.string().max(4000),
      type: z.enum(["auto", "link", "video", "image"]).optional(),
      label: z.string().max(200).optional(),
    })).max(100).optional().describe("Use este campo para registrar URLs de fontes, vídeos e imagens como anexos rastreáveis."),
  })).max(100),
});

const content = {
  questions: z.array(question).max(100).optional(),
  cards: z.array(card).max(100).optional(),
};

export const moduleFields = {
  title: z.string().trim().min(1).max(200),
  description: z.string().max(100000).optional(),
  sources: z.array(z.string().max(4000)).max(30).optional(),
  material: z.array(page).max(100).optional(),
  milestoneId: z.string().max(120).optional(),
  ...content,
};
const planFields = {
  request_id: requestId,
  plan: planName.describe("Nome do plano de estudo, usado como deck das novas fichas."),
};
const planMetadata = {
  description: z.string().trim().max(100000).optional(),
  estimated_hours: z.number().positive().max(100000).optional(),
};
const unitId = z.string().trim().min(1).max(120);

export const importSchema = {
  ...planFields,
  modules: z.array(z.object(moduleFields)).max(24).optional()
    .describe("Módulos novos. Cada módulo vira uma ficha de conteúdo."),
  additions: z.array(z.object({ unit_id: unitId, ...content })).max(24).optional()
    .describe("Questões e cartões a acrescentar a fichas existentes do plano."),
};

function savePlanMetadata(store, input, creating) {
  return once(store, input, () => {
    const decks = store.deckCatalog();
    let deck = decks.find(item => item.name === input.plan);
    const exists = Boolean(deck);
    if (!deck) {
      ensure(creating, "Plano não encontrado.", 404);
      deck = { name: input.plan, status: "active" };
      decks.push(deck);
    }
    ensure(deck.status === "active", "O plano precisa estar ativo.", 409);
    if (creating && exists) {
      return { plan: deck.name, planCreated: false, ...metadata(deck) };
    }
    ensure(creating || input.description !== undefined || input.estimated_hours !== undefined,
      "Informe uma descrição ou uma carga horária.");
    if (input.description !== undefined) deck.description = input.description;
    if (input.estimated_hours !== undefined) deck.estimated_hours = input.estimated_hours;
    store.writeCollection("decks", decks);
    return { plan: deck.name, planCreated: !exists, ...metadata(deck) };
  }, creating ? "create-plan" : "update-plan");
}

export function metadata({ description, estimated_hours }) {
  return { ...(description === undefined ? {} : { description }),
    ...(estimated_hours === undefined ? {} : { estimated_hours }) };
}

export const granularWriteTools = [
  ["criar_plano", "Criar plano de estudo",
    "Cria um plano pelo nome. Aceita descrição e carga horária. Se o nome já existe, devolve o plano existente.",
    { ...planFields, ...planMetadata }, (store, input) => savePlanMetadata(store, input, true)],
  ["criar_deck", "Criar deck de estudo",
    "Cria ou recupera um deck pelo nome. No Recall, o plano de estudo e o deck usam o mesmo catálogo.",
    { request_id: requestId, name: planName }, (store, { request_id, name }) =>
      savePlanMetadata(store, { request_id, plan: name }, true)],
  ["criar_material", "Criar uma ficha de material",
    "Cria uma ficha no plano com descrição, fontes e páginas estruturadas de material. Para referências externas, prefira material[].sections[].links com URL e rótulo. Pode incluir questões e cartões.",
    { ...planFields, ...moduleFields }, (store, { request_id, plan, ...module }) =>
      importStudyMaterial(store, { request_id, plan, modules: [module] })],
  ["criar_cartoes_em_lote", "Criar cartões em lote",
    "Acrescenta cartões de frente e verso à ficha indicada. Preserve a chave ao repetir o lote.",
    { ...planFields, unit_id: unitId, cards: z.array(card).min(1).max(100) },
    (store, { request_id, plan, unit_id, cards }) =>
      importStudyMaterial(store, { request_id, plan, additions: [{ unit_id, cards }] })],
  ["criar_questoes_em_lote", "Criar questões em lote",
    "Acrescenta questões objetivas e discursivas à ficha. O índice da resposta objetiva começa em zero.",
    { ...planFields, unit_id: unitId, questions: z.array(question).min(1).max(100) },
    (store, { request_id, plan, unit_id, questions }) =>
      importStudyMaterial(store, { request_id, plan, additions: [{ unit_id, questions }] })],
  ["atualizar_plano", "Atualizar dados do plano",
    "Atualiza a descrição ou a carga horária de um plano ativo identificado pelo nome atual.",
    { ...planFields, ...planMetadata }, (store, input) => savePlanMetadata(store, input, false)],
];

function once(store, input, run, operation) {
  const encoded = JSON.stringify(operation ? { operation, input } : input);
  ensure(new TextEncoder().encode(encoded).byteLength <= 900000, "Divida o material em lotes menores.", 413);
  const fingerprint = createHash("sha256").update(encoded).digest("hex");
  const previous = store.value("mcp-import", input.request_id);
  if (previous) {
    ensure(previous.fingerprint === fingerprint, "Esta chave de lote já foi usada com outros dados.", 409);
    return { ...previous.summary, replay: true };
  }

  const summary = run();
  store.put("mcp-import", input.request_id, { fingerprint, summary });
  return { ...summary, replay: false };
}

export function importStudyMaterial(store, input) {
  return once(store, input, () => importBatch(store, input));
}

function importBatch(store, input) {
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

  return { plan: input.plan, planCreated: !deck, units, questions, cards };
}
