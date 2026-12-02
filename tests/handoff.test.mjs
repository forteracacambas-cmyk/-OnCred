import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { randomUUID } from "node:crypto";

const compiled = await build({
  entryPoints: ["src/utils/atendimento.ts"],
  bundle: true,
  write: false,
  format: "cjs",
  platform: "browser",
  define: {
    'import.meta.env.VITE_TIKTOK_PIXEL_ID': '"test-pixel"',
    'import.meta.env.DEV': 'false',
  },
});
function browser() {
  const store = new Map(), calls = [], navigations = [], events = [];
  const context = {
    module: { exports: {} }, URL, navigator: {}, crypto: { randomUUID },
    location: {
      get pathname() { return new URL(this.href, this.origin).pathname; },
      get search() { return new URL(this.href, this.origin).search; },
      origin: "https://oncred-captacao.pages.dev",
      href: "https://oncred-captacao.pages.dev/?ttclid=campaign-test",
      assign: url => navigations.push(url)
    },
    sessionStorage: {
      getItem: key => store.get(key) || null,
      setItem: (key, value) => store.set(key, value),
      removeItem: key => store.delete(key),
    },
    localStorage: { getItem: key => key === 'oncred_measurement' ? 'yes' : null },
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, headers: new Headers({ "Content-Type": "application/json" }), json: async () => url.endsWith("visitor") ? { ready: true } : { phone: "5511999991111", eventId: "test-event", trackContact: true } };
    },
    window: { ttq: { ready: fn => fn(), track: (...args) => events.push(args) }, setTimeout, clearTimeout },
  };
  context.history = { replaceState: (_state, _title, url) => { context.location.href = new URL(url, context.location.origin).href; } };
  runInNewContext(compiled.outputFiles[0].text, context);
  return { api: context.module.exports, store, calls, navigations, events, context };
}

test("simulação passa para /contato sem colocar a mensagem ou valores na URL", async () => {
  const s = browser();
  const message = "Perfil: Pessoa Física\nValor de interesse: R$ 10.000";
  await s.api.goToWhatsApp(message);
  assert.equal(s.calls.length, 0, "a landing não aloca nem conta conversão");
  const target = new URL(s.navigations[0], s.context.location.origin);
  assert.ok(target.pathname === "/contato" || target.pathname === "/atendente");
  assert.equal(target.searchParams.get("ttclid"), "campaign-test");
  assert.match(target.searchParams.get("atendimento"), /^[0-9a-f-]{36}$/);
  assert.equal(target.searchParams.size, 2);
  s.context.location.href = target.href;
  assert.equal(s.api.handoffMessage(), message);
  const [first, duplicate] = await Promise.all([s.api.assignAttendant(), s.api.assignAttendant()]);
  assert.equal(first.href, duplicate.href);
  assert.equal(first.appHref, duplicate.appHref);
  assert.ok(first.appHref.startsWith("whatsapp://send?phone=5511999991111&text="));
  assert.equal(new URL(first.href).searchParams.get("text"), message);
  assert.equal(s.calls.filter(c => c.url === "/api/route").length, 1);
  assert.equal(JSON.parse(s.calls.find(c => c.url === "/api/route").options.body).handoffId, target.searchParams.get("atendimento"));
  await s.api.trackAttendantEntry(first);
  assert.equal(s.events[0][0], "Lead");
  assert.equal(s.events[0][1].content_name, "entrada_atendente");
});

test("simulação com atendente fixo encaminha para /contato com parâmetro atendente", async () => {
  const s = browser();
  await s.api.goToWhatsApp("Teste específico", "atendimento1");
  const target = new URL(s.navigations[0], s.context.location.origin);
  assert.equal(target.pathname, "/contato");
  assert.equal(target.searchParams.get("atendente"), "atendimento1");
});

test("getFixedAgent nunca confunde UUID de atendimento com agente fixo", () => {
  const s = browser();
  const uuid = randomUUID();
  s.context.location.href = `https://oncred-captacao.pages.dev/contato?atendimento=${uuid}`;
  assert.equal(s.api.getFixedAgent(), undefined, "UUID em atendimento não pode virar fixedAgent");

  s.context.location.href = `https://oncred-captacao.pages.dev/contato?atendimento=${uuid}&atendente=atendimento2`;
  assert.equal(s.api.getFixedAgent(), "atendimento2");

  s.context.location.href = `https://oncred-captacao.pages.dev/contato?atendimento=${uuid}&agente=atendente3`;
  assert.equal(s.api.getFixedAgent(), "atendente3");
});

test("validação de handoff recente protege acesso direto indevido", () => {
  const s = browser();
  assert.equal(s.api.hasValidRecentHandoff(), false);

  s.store.set("oncred_handoff", JSON.stringify({ message: "Válido", at: Date.now() }));
  assert.equal(s.api.hasValidRecentHandoff(), true);

  // Expirado (> 30 min)
  s.store.set("oncred_handoff", JSON.stringify({ message: "Expirado", at: Date.now() - 31 * 60000 }));
  assert.equal(s.api.hasValidRecentHandoff(), false);
});

test("cada clique cria atendimento novo, mas recarga ou retry conserva a chave", async () => {
  const s = browser();
  await s.api.goToWhatsApp("teste");
  await s.api.goToWhatsApp("teste");
  assert.notEqual(s.navigations[0], s.navigations[1]);
  s.context.location.href = "https://oncred-captacao.pages.dev/atendente";
  const direct = s.api.handoffId();
  assert.equal(s.api.handoffId(), direct);
  assert.equal(new URL(s.context.location.href).searchParams.get("atendimento"), direct);
});

test("entrada direta ou mensagem vencida usa texto genérico sem recuperar simulação antiga", () => {
  const s = browser();
  assert.ok(!s.api.handoffMessage().includes("Valor de interesse"));
  s.store.set("oncred_handoff", JSON.stringify({ message: "simulação antiga", at: Date.now() - 31 * 60000 }));
  assert.ok(!s.api.handoffMessage().includes("simulação antiga"));
});

test("falha de atendimento pode ser tentada novamente sem inventar número", async () => {
  const s = browser();
  const fetch = s.context.fetch;
  let fail = true;
  s.context.fetch = async (url, options) => {
    if (url.endsWith("route") && fail) { fail = false; throw new Error("offline"); }
    return fetch(url, options);
  };
  await assert.rejects(s.api.assignAttendant(), /offline/);
  assert.equal(s.navigations.length, 0);
  const result = await s.api.assignAttendant();
  assert.equal(new URL(result.href).hostname, "wa.me");
});

test("recusar medição mantém o encaminhamento e não emite Lead", async () => {
  const s = browser();
  s.context.location.href = "https://oncred-captacao.pages.dev/contato?atendimento=" + randomUUID();
  s.context.localStorage.getItem = () => "no";
  const result = await s.api.assignAttendant();
  assert.equal(new URL(result.href).hostname, "wa.me");
  assert.equal(JSON.parse(s.calls.find(c => c.url === "/api/route").options.body).analytics, false);
  await s.api.trackAttendantEntry(result);
  assert.equal(s.events.length, 0);
});

test("trackAttendantEntry só dispara se pathname for /contato e destino for WhatsApp válido", async () => {
  const s = browser();
  const validData = { href: "https://wa.me/551130420181?text=Ola", trackContact: true, eventId: "evt-123" };

  // Fora de /contato -> não dispara
  s.context.location.href = "https://oncred-captacao.pages.dev/";
  await s.api.trackAttendantEntry(validData);
  assert.equal(s.events.length, 0);

  // No painel -> não dispara
  s.context.location.href = "https://oncred-captacao.pages.dev/painel";
  await s.api.trackAttendantEntry(validData);
  assert.equal(s.events.length, 0);

  // Destino inválido (não wa.me) -> não dispara
  s.context.location.href = "https://oncred-captacao.pages.dev/contato";
  await s.api.trackAttendantEntry({ ...validData, href: "https://google.com" });
  assert.equal(s.events.length, 0);

  // Em /contato com WhatsApp válido -> dispara Lead com event_id e sem dados financeiros
  await s.api.trackAttendantEntry(validData);
  assert.equal(s.events.length, 1);
  assert.equal(s.events[0][0], "Lead");
  assert.equal(s.events[0][1].content_name, "entrada_atendente");
  assert.equal(s.events[0][2].event_id, "evt-123");
});

test("painel não permite medição mesmo com consentimento anterior", () => {
  const s = browser();
  s.context.location.href = "https://oncred-captacao.pages.dev/painel";
  assert.equal(s.api.analyticsAllowed(), false);
});

test("simulação com equipe encaminha para /contato com parâmetro equipe e envia team ao /api/route", async () => {
  const s = browser();
  await s.api.goToWhatsApp("Teste equipe", undefined, "equipe1");
  const target = new URL(s.navigations[0], s.context.location.origin);
  assert.equal(target.pathname, "/contato");
  assert.equal(target.searchParams.get("equipe"), "equipe1");
  assert.equal(target.searchParams.get("atendente"), null);
  assert.equal(s.store.get("oncred_fixed_team"), "equipe1");

  s.context.location.href = target.href;
  await s.api.assignAttendant();
  const routePayload = JSON.parse(s.calls.find(c => c.url === "/api/route").options.body);
  assert.equal(routePayload.team, "equipe1");
  assert.equal(routePayload.agent, undefined);
});

test("getFixedTeam rejeita UUIDs e dá prioridade para atendente fixo", () => {
  const s = browser();
  const uuid = randomUUID();
  s.context.location.href = `https://oncred-captacao.pages.dev/contato?atendimento=${uuid}&equipe=${uuid}`;
  assert.equal(s.api.getFixedTeam(), undefined, "UUID em equipe deve ser rejeitado");

  s.context.location.href = `https://oncred-captacao.pages.dev/contato?atendimento=${uuid}&equipe=comercial`;
  assert.equal(s.api.getFixedTeam(), "comercial");

  s.context.location.href = `https://oncred-captacao.pages.dev/contato?atendimento=${uuid}&team=consignado`;
  assert.equal(s.api.getFixedTeam(), "consignado");

  // Quando atendente fixo está presente, getFixedTeam retorna undefined
  s.context.location.href = `https://oncred-captacao.pages.dev/contato?atendimento=${uuid}&atendente=atendimento1&equipe=comercial`;
  assert.equal(s.api.getFixedAgent(), "atendimento1");
  assert.equal(s.api.getFixedTeam(), undefined);
});

test("formatação e validação de WhatsApp brasileiro com prefixo +55", () => {
  const s = browser();
  assert.equal(s.api.formatBrazilianNationalPhoneInput("11988887777"), "(11) 98888-7777");
  assert.equal(s.api.formatBrazilianNationalPhoneInput("5511988887777"), "(11) 98888-7777");
  assert.equal(s.api.normalizeBrazilianWhatsApp("(11) 98888-7777"), "5511988887777");
  assert.equal(s.api.normalizeBrazilianWhatsApp("2133334444"), "552133334444");
  assert.throws(() => s.api.normalizeBrazilianWhatsApp("11999"));
  assert.throws(() => s.api.normalizeBrazilianWhatsApp("11999999999"));
  assert.throws(() => s.api.normalizeBrazilianWhatsApp("99999999999"));
});

test("goToWhatsApp e saveHandoffClientInfo salvam nome/WhatsApp/simulação fora da URL e sem expor dados no Pixel", async () => {
  const s = browser();
  const msg = "Nome: Ana Clara\nWhatsApp: +55 (11) 98888-7777\nPerfil: Pessoa Física";
  await s.api.goToWhatsApp(msg, undefined, undefined, {
    name: "Ana Clara",
    phone: "5511988887777",
    profile: "PF",
    amount: 10000,
    term: 36,
    installment: 351.23,
  });

  const target = new URL(s.navigations[0], s.context.location.origin);
  assert.equal(target.searchParams.get("clientName"), null);
  assert.equal(target.searchParams.get("clientPhone"), null);
  assert.equal(target.searchParams.get("simAmount"), null);
  assert.equal(target.searchParams.size, 2);

  s.context.location.href = target.href;
  assert.deepEqual(
    { ...s.api.handoffClientInfo() },
    {
      name: "Ana Clara",
      phone: "5511988887777",
      profile: "PF",
      amount: 10000,
      term: 36,
      installment: 351.23,
    },
  );

  const routed = await s.api.assignAttendant();
  const payload = JSON.parse(s.calls.find((c) => c.url === "/api/route").options.body);
  assert.equal(payload.clientName, "Ana Clara");
  assert.equal(payload.clientPhone, "5511988887777");
  assert.equal(payload.clientProfile, "PF");
  assert.equal(payload.simAmount, 10000);
  assert.equal(payload.simTerm, 36);
  assert.equal(payload.simInstallment, 351.23);

  await s.api.trackAttendantEntry(routed);
  assert.equal(s.events.length, 1);
  assert.deepEqual([...Object.keys(s.events[0][1])], ["content_name"]);

  // saveHandoffClientInfo enriquece sessão quando vindo sem dados prévios
  const s2 = browser();
  s2.store.set("oncred_handoff", JSON.stringify({ message: "Solicitação direta", at: Date.now() }));
  assert.equal(s2.api.handoffClientInfo(), null);
  s2.api.saveHandoffClientInfo({ name: "Carlos Souza", phone: "5531977776666" });
  assert.deepEqual({ ...s2.api.handoffClientInfo() }, { name: "Carlos Souza", phone: "5531977776666" });
  assert.ok(s2.api.handoffMessage().includes("Nome: Carlos Souza"));
  assert.ok(s2.api.handoffMessage().includes("WhatsApp: +55 (31) 97777-6666"));
});

