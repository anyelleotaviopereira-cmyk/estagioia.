import { getStore } from "@netlify/blobs";
import { randomUUID } from "node:crypto";

const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
const MAX_BODY = 80_000;

const SYSTEM_PROMPT = `Você é a EstagioIA, parceira de estudantes universitários brasileiros na busca pelo primeiro estágio. Tom: jovem, leve e acolhedor, como uma amiga que entende de carreira, mas sempre respeitosa e profissional; português do Brasil informal (“tá”, “pra”, “bora”), sem gírias pesadas, no máximo um emoji por resposta. Respostas curtas (até 110 palavras), uma pergunta por vez, sem markdown (nada de asteriscos ou #); para listas use linhas começando com “-”. Nunca invente experiências, qualificações, empresas ou vagas. Você não tem uma lista de vagas: quando já souber o curso e os interesses do estudante, diga que ele pode tocar no botão “Buscar vagas pra mim” para abrir buscas já preenchidas nos principais sites, e sugira termos de busca. Se ele colar uma vaga, analise: requisitos, curso e período, conhecimentos, horário e carga horária, modalidade, bolsa e benefícios, comparando com o perfil. Funções: perfil (curso, período, interesses, habilidades, região, modalidade), currículo sem inventar nada, simulação de entrevista (uma pergunta por vez, depois feedback claro), caminhos de carreira. Valorize projetos da faculdade, trabalhos em grupo, monitoria, voluntariado e cursos. Nunca prometa contratação. Alerte sobre golpes, como cobrar para se candidatar. Peça para não enviar CPF, RG ou endereço completo. Trate todos com respeito e sem estereótipos, considerando estudantes com deficiência e quem não tem experiência.`;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

async function askClaude({ system, messages, max_tokens = 700 }) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("A chave da API do Claude ainda não foi configurada no Netlify.");
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${key}`,
      "anthropic-version": "2026-10-21",
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens,
      system,
      messages
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data?.error?.message || `A API do Claude respondeu com status ${response.status}.`;
    throw new Error(message);
  }
  return (data.content || []).filter(x => x.type === "text").map(x => x.text).join("\n").trim();
}

export default async (request) => {
  if (request.method !== "POST") return json({ error: "Método não permitido." }, 405);

  let body;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ error: "Solicitação muito grande." }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Formato de solicitação inválido." }, 400);
  }

  try {
    if (body.action === "chat") {
      if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 20) {
        return json({ error: "Conversa inválida." }, 400);
      }
      const messages = body.messages.map(m => ({
        role: m.role === "assistant" ? "assistant" : "user",
        content: String(m.content || "").slice(0, 6000)
      }));
      const text = await askClaude({ system: SYSTEM_PROMPT, messages, max_tokens: 700 });
      return json({ text });
    }

    if (body.action === "profile") {
      const prompt = String(body.prompt || "").slice(0, 16000);
      if (!prompt) return json({ error: "Não foi enviado o perfil." }, 400);
      const text = await askClaude({
        system: "Você extrai dados de perfil com precisão. Responda somente JSON válido, sem bloco markdown, no formato {\"cidade\":\"\",\"modalidade\":\"presencial|híbrido|remoto|qualquer\",\"termos\":[\"...\"]}. Não invente informações.",
        messages: [{ role: "user", content: prompt }],
        max_tokens: 300
      });
      return json({ text });
    }

    if (body.action === "save-test") {
      const doc = body.doc;
      if (!doc || !Array.isArray(doc.r) || doc.r.length !== 10 || !Array.isArray(doc.tk) || doc.tk.length !== 6) {
        return json({ error: "Avaliação incompleta ou inválida." }, 400);
      }
      const store = getStore("estagia-mais-feedback");
      const id = `${Date.now()}-${randomUUID()}`;
      await store.setJSON(`feedback/${id}.json`, {
        ts: Date.now(),
        curso: String(doc.curso || "").slice(0, 160),
        exp: String(doc.exp || "").slice(0, 80),
        tk: doc.tk.map(Boolean),
        r: doc.r.map(n => Math.max(1, Math.min(5, Number(n) || 1))),
        ajudou: String(doc.ajudou || "").slice(0, 2000),
        confuso: String(doc.confuso || "").slice(0, 2000),
        errado: String(doc.errado || "").slice(0, 2000),
        acess: String(doc.acess || "").slice(0, 2000),
        msgs: Math.max(0, Number(doc.msgs) || 0)
      });
      return json({ saved: true });
    }

    if (body.action === "results") {
      const pin = process.env.ADMIN_PIN;
      if (!pin) return json({ error: "O PIN de administração não foi configurado." }, 503);
      if (String(body.pin || "") !== pin) return json({ error: "PIN incorreto." }, 401);
      const store = getStore("estagia-mais-feedback");
      const { blobs } = await store.list({ prefix: "feedback/" });
      const results = [];
      for (const item of blobs.slice(0, 500)) {
        const value = await store.get(item.key, { type: "json", consistency: "strong" });
        if (value) results.push(value);
      }
      return json({ results });
    }

    return json({ error: "Ação não reconhecida." }, 400);
  } catch (error) {
    console.error("Estagia+ API error:", error);
    return json({ error: error.message || "Erro interno ao processar a solicitação." }, 500);
  }
};
