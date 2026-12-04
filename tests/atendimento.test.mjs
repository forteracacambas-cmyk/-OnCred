import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
const source = await build({
  stdin: {
    contents: `import {onRequest} from './functions/api/[[path]].js';export default {fetch(request,env){return onRequest({request,env});}};`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
});
const schema = (
  (await readFile("migrations/0001_atendimento.sql", "utf8")) +
  "\n" +
  (await readFile("migrations/0002_equipes.sql", "utf8")) +
  "\n" +
  (await readFile("migrations/0003_multi_equipe_phone.sql", "utf8")) +
  "\n" +
  (await readFile("migrations/0004_team_sync_mode.sql", "utf8")) +
  "\n" +
  (await readFile("migrations/0005_equalize_distribution.sql", "utf8")) +
  "\n" +
  (await readFile("migrations/0006_ordered_round_robin.sql", "utf8")) +
  "\n" +
  (await readFile("migrations/0007_pure_round_robin.sql", "utf8")) +
  "\n" +
  (await readFile("migrations/0008_client_leads.sql", "utf8")) +
  "\n" +
  (await readFile("migrations/0009_lead_simulation_copied.sql", "utf8")) +
  "\n" +
  (await readFile("migrations/0010_equipes_1_to_10.sql", "utf8"))
).replace(/--[^\n]*/g, "");
const legacySchema = (
  await readFile("migrations/0001_atendimento.sql", "utf8")
).replace(/--[^\n]*/g, "");

test("cookie de visitante fica isolado no host, inclusive no domínio gratuito", async (t) => {
  const { mf } = await setup(t);
  for (const domain of ["oncred.com.br", "oncred-captacao.pages.dev"]) {
    for (const host of [domain, `www.${domain}`]) {
      const res = await mf.dispatchFetch(`https://${host}/api/visitor`);
      assert.equal(res.status, 200);
      const cookie = res.headers.get("Set-Cookie");
      assert.ok(!cookie.includes('; Domain='));
      assert.ok(cookie.includes('; Secure'));
      assert.ok(cookie.includes("; HttpOnly; SameSite=Lax;"));
    }
  }
  const preview = await mf.dispatchFetch("https://santscredito.pages.dev/api/visitor");
  assert.equal(preview.status, 200);
  assert.ok(!preview.headers.get("Set-Cookie").includes("; Domain="));
});
function statements(text) {
  const result = [];
  let buffer = "";
  for (const c of text) {
    buffer += c;
    if (
      c === ";" &&
      (!/^\s*CREATE TRIGGER/i.test(buffer) || /END;\s*$/i.test(buffer))
    ) {
      result.push(buffer.trim());
      buffer = "";
    }
  }
  return result;
}
async function setup(t, initialSql = schema) {
  const mf = new Miniflare({
    workers: [
      {
        name: "test",
        modules: true,
        script: source.outputFiles[0].text,
        compatibilityDate: "2026-08-01",
        d1Databases: ["DB"],
        bindings: { ADMIN_PASSWORD: "test-only-password" },
      },
    ],
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const s of statements(initialSql)) {
    if (s) await db.prepare(s).run();
  }
  const call = async (
    path,
    {
      method = "GET",
      body,
      cookie,
      token,
      origin = "http://localhost",
      ip = "127.0.0.1",
    } = {},
  ) => {
    const res = await mf.dispatchFetch("http://localhost/api/" + path, {
      method,
      headers: {
        Origin: origin,
        "CF-Connecting-IP": ip,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: res.status,
      data: await res.json(),
      cookie: res.headers.get("Set-Cookie")?.split(";")[0],
    };
  };
  const login = await call("login", {
    method: "POST",
    body: { password: "test-only-password" },
  });
  assert.equal(login.status, 200);
  const token = login.data.token;
  const admin = (path, method = "GET", body) =>
    call("admin/" + path, { method, body, token });
  const visitor = async () => {
    const r = await call("visitor");
    assert.equal(r.status, 200);
    assert.match(r.cookie, /oncred_visitor=/);
    return r.cookie;
  };
  const route = (cookie, analytics = true) =>
    call("route", { method: "POST", body: { analytics }, cookie });
  const add = async (name, phone) => {
    const r = await admin("agents", "POST", { name, phone });
    assert.equal(r.status, 200);
    return (await admin("config")).data.agents.find((a) => a.name === name);
  };
  return { mf, db, call, admin, visitor, route, add, token };
}
test("login protegido, origem, senha, sessão, formato e normalização de telefone", async (t) => {
  const s = await setup(t);
  assert.equal((await s.call("admin/config")).status, 401);
  assert.equal(
    (await s.call("login", { method: "POST", body: { password: "wrong" } }))
      .status,
    401,
  );
  assert.equal(
    (
      await s.call("login", {
        method: "POST",
        body: { password: "test-only-password" },
        origin: "https://evil.example",
      })
    ).status,
    403,
  );
  const a = await s.add("Ana", "(11) 99999-1111");
  assert.equal(a.phone, "5511999991111");
  assert.equal(
    (await s.admin("agents", "POST", { name: "Outro", phone: a.phone })).status,
    409,
  );
  // Testa número com 8 dígitos e DDD 31 fornecido com 55 (ex: 553190915057)
  const c = await s.add("Carlos", "553190915057");
  assert.equal(c.phone, "553190915057");
  // Testa número com 8 dígitos e DDD 11 sem 55 (ex: 1187654321)
  const d = await s.add("Fernanda", "1187654321");
  assert.equal(d.phone, "551187654321");
  // Testa número com 9 dígitos e zero à esquerda no DDD (ex: 011987654321)
  const e = await s.add("Gabriel", "011987654321");
  assert.equal(e.phone, "5511987654321");
  assert.equal(
    (await s.admin("agents", "POST", { name: "Ruim", phone: "123" })).status,
    400,
  );
  assert.equal((await s.admin("config", "PUT", { batchSize: 0 })).status, 400);
  await s.admin("logout", "POST", {});
  assert.equal((await s.admin("config")).status, 401);
});
for (const batchSize of [1, 5, 10])
  test(`lote ${batchSize}, concorrência, afinidade e conversão única`, async (t) => {
    const s = await setup(t);
    const a = await s.add("Ana", "11999991111"),
      b = await s.add("Bia", "11999992222");
    await s.admin("config", "PUT", { batchSize });
    // Sequential arrivals prove exact order, not merely balanced totals.
    for (let i = 0; i < batchSize * 4; i++) {
      const c = await s.visitor();
      const r = await s.route(c);
      assert.equal(r.status, 200);
      assert.equal(
        r.data.phone,
        Math.floor(i / batchSize) % 2 === 0 ? a.phone : b.phone,
      );
      const duplicate = await s.route(c);
      assert.equal(duplicate.data.phone, r.data.phone);
      assert.equal(duplicate.data.trackContact, false);
    }
    const c = await s.visitor();
    const concurrent = await Promise.all(
      Array.from({ length: 20 }, () => s.route(c)),
    );
    assert.ok(concurrent.every((r) => r.status === 200));
    assert.equal(new Set(concurrent.map((r) => r.data.phone)).size, 1);
    assert.equal(concurrent.filter((r) => r.data.trackContact).length, 1);
    const total = await s.db.prepare("SELECT COUNT(*) n FROM visitors").first();
    assert.equal(total.n, batchSize * 4 + 1);
    const routes = await s.db
      .prepare("SELECT COUNT(*) n FROM deliveries")
      .first();
    assert.equal(routes.n, total.n);
    const cookies = await Promise.all(
      Array.from({ length: 40 }, () => s.visitor()),
    );
    const results = await Promise.all(cookies.map((c) => s.route(c)));
    assert.ok(results.every((r) => r.status === 200));
    const counts = await s.db
      .prepare("SELECT agent_id,COUNT(*) n FROM deliveries GROUP BY agent_id")
      .all();
    assert.ok(Math.abs(counts.results[0].n - counts.results[1].n) <= batchSize);
    assert.equal(
      (await s.db.prepare("SELECT COUNT(*) n FROM route_requests").first()).n,
      0,
    );
  });
test("pausa, exclusão lógica, reatribuição sem duplicar cliente, edição e lista vazia", async (t) => {
  const s = await setup(t);
  const empty = await s.visitor();
  assert.equal((await s.route(empty)).status, 503);
  assert.equal(
    (await s.db.prepare("SELECT COUNT(*) n FROM visitors").first()).n,
    0,
  );
  const a = await s.add("Ana", "11999991111"),
    b = await s.add("Bia", "11999992222");
  const c = await s.visitor();
  assert.equal((await s.route(c)).data.phone, a.phone);
  await s.admin("agents/" + a.id, "PUT", { ...a, active: false });
  const re = await s.route(c);
  assert.equal(re.data.phone, b.phone);
  assert.equal(re.data.trackContact, false);
  assert.equal(
    (await s.db.prepare("SELECT COUNT(*) n FROM visitors").first()).n,
    1,
  );
  assert.equal(
    (await s.db.prepare("SELECT COUNT(*) n FROM deliveries").first()).n,
    2,
  );
  await s.admin("agents/" + b.id, "PUT", {
    ...b,
    active: true,
    phone: "11999993333",
    name: "Bia editada",
  });
  assert.equal((await s.route(c)).data.phone, "5511999993333");
  await s.admin("agents/" + b.id, "DELETE");
  assert.equal((await s.route(c)).status, 503);
  const stats = (await s.admin("stats?period=total")).data;
  assert.equal(stats.totals.total, 1);
  assert.equal(stats.agents.find((x) => x.id === b.id).deliveries, 1);
});
test("mesmo navegador alterna por clique e deduplica recarga e requisições simultâneas", async (t) => {
  const s = await setup(t);
  const a = await s.add("Ana", "11999991111"), b = await s.add("Bia", "11999992222");
  const cookie = await s.visitor();
  const route = (handoffId) => s.call("route", { method: "POST", cookie, body: { analytics: true, handoffId } });
  const firstId = crypto.randomUUID(), secondId = crypto.randomUUID();
  const duplicate = await Promise.all(Array.from({ length: 10 }, () => route(firstId)));
  assert.ok(duplicate.every(r => r.status === 200 && r.data.phone === a.phone));
  assert.equal(duplicate.filter(r => r.data.trackContact).length, 1);
  const second = await route(secondId);
  assert.equal(second.data.phone, b.phone);
  assert.equal(second.data.trackContact, true);
  assert.notEqual(second.data.eventId, duplicate[0].data.eventId);
  assert.equal((await route(secondId)).data.trackContact, false);
  assert.equal((await route(crypto.randomUUID())).data.phone, a.phone);
  assert.equal((await s.db.prepare("SELECT COUNT(*) n FROM deliveries").first()).n, 3);
  assert.equal((await route("invalid")).status, 400);
});

test("filtros de data de São Paulo, consentimento tardio e rate limit", async (t) => {
  const s = await setup(t);
  await s.add("Ana", "11999991111");
  const c = await s.visitor();
  assert.equal((await s.route(c, false)).data.trackContact, false);
  assert.equal((await s.route(c, true)).data.trackContact, true);
  assert.equal((await s.route(c, true)).data.trackContact, false);
  const { rangeStart } = await import("../functions/api/[[path]].js");
  assert.equal(
    new Date(rangeStart(1, Date.parse("2026-10-22T02:30:00Z"))).toISOString(),
    "2026-10-21T03:00:00.000Z",
  );
  assert.equal(
    new Date(rangeStart(7, Date.parse("2026-10-22T18:00:00Z"))).toISOString(),
    "2026-10-16T03:00:00.000Z",
  );
  const now = Date.now(),
    today = rangeStart(1, now);
  await s.db
    .prepare("UPDATE visitors SET created_at=?")
    .bind(today - 1)
    .run();
  const stats = (await s.admin("stats")).data;
  assert.equal(stats.totals.today, 0);
  assert.equal(stats.totals.yesterday, 1);
  assert.equal(stats.totals["7"], 1);
  for (let i = 0; i < 10; i++)
    assert.equal(
      (
        await s.call("login", {
          method: "POST",
          body: { password: "wrong" },
          ip: "other-ip",
        })
      ).status,
      401,
    );
  assert.equal(
    (
      await s.call("login", {
        method: "POST",
        body: { password: "test-only-password" },
        ip: "other-ip",
      })
    ).status,
    429,
  );
});

test("limpar histórico zera todos os registros, visitantes, encaminhamentos e contadores no painel", async (t) => {
  const s = await setup(t);
  const a = await s.add("Carlos", "11999994444");
  const c1 = await s.visitor();
  await s.route(c1);
  const c2 = await s.visitor();
  await s.route(c2);

  let stats = (await s.admin("stats?period=total")).data;
  assert.equal(stats.totals.total, 2);
  assert.equal(stats.agents.find((x) => x.id === a.id).deliveries, 2);

  const clearRes = await s.admin("clear-history", "POST", {});
  assert.equal(clearRes.status, 200);
  assert.equal(clearRes.data.ok, true);

  stats = (await s.admin("stats?period=total")).data;
  assert.equal(stats.totals.total, 0);
  assert.equal(stats.totals.today, 0);
  assert.equal(stats.agents.find((x) => x.id === a.id).deliveries, 0);
  assert.equal(stats.agents.find((x) => x.id === a.id).new_clients, 0);
  assert.equal((await s.db.prepare("SELECT COUNT(*) n FROM visitors").first()).n, 0);
  assert.equal((await s.db.prepare("SELECT COUNT(*) n FROM deliveries").first()).n, 0);
});

test("rota direta por atendente (/atendimento1) direciona exclusivamente para aquele número sem afetar rodízio", async (t) => {
  const s = await setup(t);
  const a1 = await s.add("Atendente Um", "11999991111");
  const a2 = await s.add("Atendente Dois", "11999992222");

  const v1 = await s.visitor();
  const res1 = await s.call("route", {
    method: "POST",
    body: { analytics: true, handoffId: "11111111-1111-1111-1111-111111111111", agent: "atendimento2" },
    cookie: v1,
  });
  assert.equal(res1.status, 200);
  assert.equal(res1.data.phone, a2.phone);
  assert.equal(res1.data.isDirect, true);

  // O rodízio geral não foi afetado pela rota direta
  const v2 = await s.visitor();
  const res2 = await s.route(v2);
  assert.equal(res2.data.phone, a1.phone);
});

test("rota direta recusa atendente inativo com 409 e inexistente/excluído com 404 sem cair no rodízio", async (t) => {
  const s = await setup(t);
  const a1 = await s.add("Atendente Ativo", "11999991111");
  const a2 = await s.add("Atendente Inativo", "11999992222");
  await s.admin("agents/" + a2.id, "PUT", { ...a2, active: false });

  const v1 = await s.visitor();
  // Atendente inativo -> 409
  const resInactive = await s.call("route", {
    method: "POST",
    body: { analytics: true, handoffId: "22222222-2222-2222-2222-222222222222", agent: "atendimento2" },
    cookie: v1,
  });
  assert.equal(resInactive.status, 409);
  assert.equal(resInactive.data.error, "Atendente temporariamente indisponível.");

  // Atendente inexistente -> 404
  const resNotFound = await s.call("route", {
    method: "POST",
    body: { analytics: true, handoffId: "33333333-3333-3333-3333-333333333333", agent: "atendimento99" },
    cookie: v1,
  });
  assert.equal(resNotFound.status, 404);
  assert.equal(resNotFound.data.error, "Atendente não encontrado.");

  // O rodízio geral continua intacto apontando para a1
  const v3 = await s.visitor();
  const resNormal = await s.route(v3);
  assert.equal(resNormal.status, 200);
  assert.equal(resNormal.data.phone, a1.phone);
});

test("retentativas na rota específica retornam o eventId persistido original e trackContact false", async (t) => {
  const s = await setup(t);
  const a1 = await s.add("Atendente Um", "11999991111");

  const v = await s.visitor();
  const handoffId = "44444444-4444-4444-4444-444444444444";
  const first = await s.call("route", {
    method: "POST",
    body: { analytics: true, handoffId, agent: "atendimento1" },
    cookie: v,
  });
  assert.equal(first.status, 200);
  assert.equal(first.data.trackContact, true);
  const originalEventId = first.data.eventId;
  assert.ok(originalEventId);

  // Retentativa com mesmo handoffId (recarregou /contato ou clicou em tentar novamente)
  const retry = await s.call("route", {
    method: "POST",
    body: { analytics: true, handoffId, agent: "atendimento1" },
    cookie: v,
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.eventId, originalEventId, "eventId deve ser o persistido original");
  assert.equal(retry.data.trackContact, false, "trackContact deve ser false em retry");
});

test("equipes isolam o rodízio por URL (/equipe1, /equipe2) mantendo o site principal separado", async (t) => {
  const s = await setup(t);
  const g1 = await s.add("Geral 1", "11999990001");
  const g2 = await s.add("Geral 2", "11999990002");
  const e1a = await s.add("Equipe 1 A", "11999991001");
  const e1b = await s.add("Equipe 1 B", "11999991002");
  const e2a = await s.add("Equipe 2 A", "11999992001");

  // Usa equipe1 e equipe2 já criadas por padrão (e valida criação de equipe extra)
  const initialCfg = (await s.admin("config")).data;
  const t1 = initialCfg.teams.find((x) => x.slug === "equipe1");
  const t2Raw = initialCfg.teams.find((x) => x.slug === "equipe2");
  assert.ok(t1 && t2Raw);
  const t2Put = await s.admin("teams/" + t2Raw.id, "PUT", { name: "Equipe 2", slug: "equipe2", batchSize: 2, active: true });
  assert.equal(t2Put.status, 200);
  const t2 = { ...t2Raw, batch_size: 2 };

  const t11Res = await s.admin("teams", "POST", { name: "Equipe 11", slug: "equipe11", batchSize: 1 });
  assert.equal(t11Res.status, 200);

  // Slugs reservados e duplicados devem ser recusados
  assert.equal((await s.admin("teams", "POST", { name: "Painel", slug: "painel" })).status, 400);
  assert.equal((await s.admin("teams", "POST", { name: "Atend", slug: "atendimento1" })).status, 400);
  assert.equal((await s.admin("teams", "POST", { name: "Duplicada", slug: "equipe1" })).status, 409);

  // Move (simula arrastar) os atendentes para as equipes
  assert.equal((await s.admin("agents/move", "POST", { agentId: e1a.id, teamId: t1.id })).status, 200);
  assert.equal((await s.admin("agents/move", "POST", { agentId: e1b.id, teamId: t1.id })).status, 200);
  assert.equal((await s.admin("agents/move", "POST", { agentId: e2a.id, teamId: t2.id })).status, 200);

  // Site principal gira apenas entre Geral 1 e Geral 2
  const vG1 = await s.visitor();
  const vG2 = await s.visitor();
  const vG3 = await s.visitor();
  assert.equal((await s.route(vG1)).data.phone, g1.phone);
  assert.equal((await s.route(vG2)).data.phone, g2.phone);
  assert.equal((await s.route(vG3)).data.phone, g1.phone);

  // Equipe 1 gira apenas entre Equipe 1 A e Equipe 1 B
  const routeTeam = async (teamSlug) => {
    const c = await s.visitor();
    return s.call("route", {
      method: "POST",
      cookie: c,
      body: { analytics: true, handoffId: crypto.randomUUID(), team: teamSlug },
    });
  };
  const r1 = await routeTeam("equipe1");
  const r2 = await routeTeam("equipe1");
  const r3 = await routeTeam("equipe1");
  assert.equal(r1.status, 200);
  assert.equal(r1.data.phone, e1a.phone);
  assert.equal(r1.data.teamName, "Equipe 1");
  assert.equal(r1.data.isTeam, true);
  assert.equal(r2.data.phone, e1b.phone);
  assert.equal(r3.data.phone, e1a.phone);

  // Equipe 2 vai apenas para e2a
  const r4 = await routeTeam("equipe2");
  assert.equal(r4.status, 200);
  assert.equal(r4.data.phone, e2a.phone);

  // Equipe pausada -> 409; equipe inexistente -> 404
  await s.admin("teams/" + t2.id, "PUT", { name: t2.name, slug: t2.slug, batchSize: t2.batch_size, active: false });
  assert.equal((await routeTeam("equipe2")).status, 409);
  assert.equal((await routeTeam("equipe-inexistente")).status, 404);

  // Excluir equipe devolve seus atendentes ao Site Principal
  await s.admin("teams/" + t2.id, "DELETE");
  const cfg = (await s.admin("config")).data;
  const movedBack = cfg.agents.find((a) => a.id === e2a.id);
  assert.equal(movedBack.team_id, null);
});

test("banco legado (apenas 0001) é atualizado automaticamente para suportar equipes", async (t) => {
  const s = await setup(t, legacySchema);
  const a1 = await s.add("Legado 1", "11999998888");
  const t1 = await s.admin("teams", "POST", { name: "Equipe Auto", slug: "auto" });
  assert.equal(t1.status, 200);
  await s.admin("agents/move", "POST", { agentId: a1.id, teamId: t1.data.team.id });

  const c = await s.visitor();
  const r = await s.call("route", {
    method: "POST",
    cookie: c,
    body: { analytics: true, handoffId: crypto.randomUUID(), team: "auto" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.phone, a1.phone);
});

test("POST /api/admin/save publica alterações em lote e GET /api/team reflete status online", async (t) => {
  const s = await setup(t);

  // Equipe inexistente (/equipe99) retorna 404; equipe2 pré-criada existe sem atendentes
  const notFound = await s.call("team?slug=equipe99");
  assert.equal(notFound.status, 404);
  assert.equal(notFound.data.online, false);
  const preSeededE2 = await s.call("team?slug=equipe2");
  assert.equal(preSeededE2.status, 200);
  assert.equal(preSeededE2.data.exists, true);
  assert.equal(preSeededE2.data.online, false);

  // Salva tudo de uma vez (equipe2 temporária + atendente temporário + ajuste de lote)
  const saveRes = await s.admin("save", "POST", {
    batchSize: 3,
    teams: [
      { id: "temp-team-2", name: "Equipe 2", slug: "equipe2", batch_size: 2, active: true },
      { id: "temp-team-3", name: "Equipe Vazia", slug: "equipe3", batch_size: 1, active: true },
    ],
    agents: [
      { id: "temp-agent-1", name: "Atendente E2", phone: "11988887777", active: true, team_id: "temp-team-2" },
      { id: "temp-agent-2", name: "Atendente Geral", phone: "11988886666", active: true, team_id: null },
    ],
  });
  assert.equal(saveRes.status, 200);
  assert.equal(saveRes.data.ok, true);
  assert.equal(saveRes.data.batchSize, 3);
  assert.equal(saveRes.data.teams.length, 2);
  assert.equal(saveRes.data.agents.length, 2);

  // /api/team?slug=equipe2 deve estar online com 1 atendente
  const e2Status = await s.call("team?slug=equipe2");
  assert.equal(e2Status.status, 200);
  assert.equal(e2Status.data.online, true);
  assert.equal(e2Status.data.agentCount, 1);

  // /api/team?slug=equipe3 existe mas está sem atendentes (online: false)
  const e3Status = await s.call("team?slug=equipe3");
  assert.equal(e3Status.status, 200);
  assert.equal(e3Status.data.exists, true);
  assert.equal(e3Status.data.online, false);
  assert.equal(e3Status.data.agentCount, 0);

  // Roteamento para equipe2 funciona imediatamente
  const v = await s.visitor();
  const routeRes = await s.call("route", {
    method: "POST",
    cookie: v,
    body: { analytics: true, handoffId: crypto.randomUUID(), team: "equipe2" },
  });
  assert.equal(routeRes.status, 200);
  assert.equal(routeRes.data.phone, "5511988887777");
  assert.equal(routeRes.data.teamName, "Equipe 2");

  // Troca de telefones entre dois atendentes no mesmo Save + pausa da equipe2
  const savedE2 = saveRes.data.teams.find((x) => x.slug === "equipe2");
  const savedA1 = saveRes.data.agents.find((x) => x.name === "Atendente E2");
  const savedA2 = saveRes.data.agents.find((x) => x.name === "Atendente Geral");
  const swapSave = await s.admin("save", "POST", {
    batchSize: 1,
    teams: [{ ...savedE2, active: false }],
    agents: [
      { ...savedA1, phone: savedA2.phone, active: true },
      { ...savedA2, phone: savedA1.phone, active: true },
    ],
  });
  assert.equal(swapSave.status, 200);
  const pausedStatus = await s.call("team?slug=equipe2");
  assert.equal(pausedStatus.data.active, false);
  assert.equal(pausedStatus.data.online, false);
});

test("ensureSchema repara banco em estado parcial (tabela teams existe mas faltam colunas/triggers)", async (t) => {
  const partialSql =
    legacySchema +
    "\nCREATE TABLE IF NOT EXISTS teams (id TEXT PRIMARY KEY, slug TEXT NOT NULL, name TEXT NOT NULL, batch_size INTEGER NOT NULL DEFAULT 1, cursor_agent TEXT, used INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0);";
  const s = await setup(t, partialSql);
  const res = await s.admin("save", "POST", {
    batchSize: 1,
    teams: [{ id: "temp-t1", name: "Equipe Reparo", slug: "reparo", batch_size: 1, active: true }],
    agents: [{ id: "temp-a1", name: "Reparo 1", phone: "11977776666", active: true, team_id: "temp-t1" }],
  });
  assert.equal(res.status, 200);
  const c = await s.visitor();
  const r = await s.call("route", {
    method: "POST",
    cookie: c,
    body: { analytics: true, handoffId: crypto.randomUUID(), team: "reparo" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.phone, "5511977776666");
});

test("reordenar posições dos atendentes por equipe e no site principal via /api/admin/save altera a ordem de atendimento", async (t) => {
  const s = await setup(t);

  const initialSave = await s.admin("save", "POST", {
    batchSize: 1,
    teams: [{ id: "temp-t1", name: "Firma 1", slug: "firma1", batch_size: 1, active: true }],
    agents: [
      { id: "temp-g1", name: "Geral 1", phone: "11911110001", position: 1, active: true, team_id: null },
      { id: "temp-g2", name: "Geral 2", phone: "11911110002", position: 2, active: true, team_id: null },
      { id: "temp-f1", name: "Firma A", phone: "11922220001", position: 3, active: true, team_id: "temp-t1" },
      { id: "temp-f2", name: "Firma B", phone: "11922220002", position: 4, active: true, team_id: "temp-t1" },
      { id: "temp-f3", name: "Firma C", phone: "11922220003", position: 5, active: true, team_id: "temp-t1" },
    ],
  });
  assert.equal(initialSave.status, 200);

  const team = initialSave.data.teams[0];
  const byName = (name) => initialSave.data.agents.find((a) => a.name === name);

  const routeTeam = async (teamSlug) => {
    const c = await s.visitor();
    return s.call("route", {
      method: "POST",
      cookie: c,
      body: { analytics: true, handoffId: crypto.randomUUID(), ...(teamSlug ? { team: teamSlug } : {}) },
    });
  };

  // Ordem inicial: Firma A -> Firma B
  assert.equal((await routeTeam("firma1")).data.name, "Firma A");
  assert.equal((await routeTeam("firma1")).data.name, "Firma B");

  // Reordena dentro da Firma 1 (C -> 1º, A -> 2º, B -> 3º) e inverte Geral (Geral 2 -> 1º, Geral 1 -> 2º)
  const reorderSave = await s.admin("save", "POST", {
    batchSize: 1,
    teams: [{ id: team.id, name: team.name, slug: team.slug, batch_size: 1, active: true }],
    agents: [
      { ...byName("Geral 2"), position: 1, active: true },
      { ...byName("Geral 1"), position: 2, active: true },
      { ...byName("Firma C"), position: 3, active: true },
      { ...byName("Firma A"), position: 4, active: true },
      { ...byName("Firma B"), position: 5, active: true },
    ],
  });
  assert.equal(reorderSave.status, 200);

  // Confirma persistência no /api/admin/config
  const cfg = (await s.admin("config")).data;
  const firmaAgents = cfg.agents.filter((a) => a.team_id === team.id).map((a) => a.name);
  assert.deepEqual(firmaAgents, ["Firma C", "Firma A", "Firma B"]);

  // Próximos clientes na Firma 1 devem seguir a nova ordem exata (C -> A -> B)
  assert.equal((await routeTeam("firma1")).data.name, "Firma C");
  assert.equal((await routeTeam("firma1")).data.name, "Firma A");
  assert.equal((await routeTeam("firma1")).data.name, "Firma B");

  // Próximos clientes no Site Principal devem seguir a nova ordem exata (Geral 2 -> Geral 1)
  assert.equal((await routeTeam(null)).data.name, "Geral 2");
  assert.equal((await routeTeam(null)).data.name, "Geral 1");
});

test("mesmo número de WhatsApp em até 2+ links (Site Principal e equipe duplicada) com ordens independentes", async (t) => {
  const s = await setup(t);

  // Salva os mesmos 2 telefones no Site Principal (Ana -> Bia) e em Equipe Duplicada (/equipe2 com Bia -> Ana)
  const saveRes = await s.admin("save", "POST", {
    batchSize: 1,
    teams: [{ id: "temp-t2", name: "Equipe 2", slug: "equipe2", batch_size: 1, active: true }],
    agents: [
      { id: "temp-p1", name: "Ana", phone: "11999991111", position: 1, active: true, team_id: null },
      { id: "temp-p2", name: "Bia", phone: "11999992222", position: 2, active: true, team_id: null },
      { id: "temp-e1", name: "Bia", phone: "11999992222", position: 3, active: true, team_id: "temp-t2" },
      { id: "temp-e2", name: "Ana", phone: "11999991111", position: 4, active: true, team_id: "temp-t2" },
    ],
  });
  assert.equal(saveRes.status, 200);
  assert.equal(saveRes.data.agents.length, 4);

  // Telefone duplicado dentro da MESMA equipe continua bloqueado (409)
  const dupSameTeam = await s.admin("save", "POST", {
    batchSize: 1,
    teams: saveRes.data.teams,
    agents: [
      ...saveRes.data.agents,
      { id: "temp-dup", name: "Ana Repetida", phone: "11999991111", active: true, team_id: null },
    ],
  });
  assert.equal(dupSameTeam.status, 409);

  const routeScope = async (teamSlug) => {
    const c = await s.visitor();
    return s.call("route", {
      method: "POST",
      cookie: c,
      body: { analytics: true, handoffId: crypto.randomUUID(), ...(teamSlug ? { team: teamSlug } : {}) },
    });
  };

  // Site principal gira Ana -> Bia -> Ana
  assert.equal((await routeScope(null)).data.phone, "5511999991111");
  assert.equal((await routeScope(null)).data.phone, "5511999992222");
  assert.equal((await routeScope(null)).data.phone, "5511999991111");

  // Equipe 2 gira na ordem invertida: Bia -> Ana -> Bia
  assert.equal((await routeScope("equipe2")).data.phone, "5511999992222");
  assert.equal((await routeScope("equipe2")).data.phone, "5511999991111");
  assert.equal((await routeScope("equipe2")).data.phone, "5511999992222");

  // Pausar Ana apenas em Equipe 2 mantém Ana ativa no Site Principal
  const e2 = saveRes.data.teams[0];
  const anaE2 = saveRes.data.agents.find((a) => a.team_id === e2.id && a.name === "Ana");
  await s.admin("agents/" + anaE2.id, "PUT", { ...anaE2, active: false });
  assert.equal((await routeScope("equipe2")).data.phone, "5511999992222");
  assert.equal((await routeScope("equipe2")).data.phone, "5511999992222");

  // Excluir Equipe 2 remove a cópia sem colidir com o Site Principal
  const delRes = await s.admin("teams/" + e2.id, "DELETE");
  assert.equal(delRes.status, 200);
  const cfg = (await s.admin("config")).data;
  assert.equal(cfg.agents.filter((a) => !a.team_id).length, 2);
});

test("banco legado (apenas 0001) migra índice de telefone por equipe automaticamente", async (t) => {
  const s = await setup(t, legacySchema);
  const a1 = await s.add("Ana", "11999991111");
  const saveRes = await s.admin("save", "POST", {
    batchSize: 1,
    teams: [{ id: "temp-e", name: "Setor 2", slug: "setor2", batch_size: 1, active: true }],
    agents: [
      { ...a1, team_id: null, active: true },
      { id: "temp-copy", name: "Ana Setor 2", phone: "11999991111", active: true, team_id: "temp-e" },
    ],
  });
  assert.equal(saveRes.status, 200);
  assert.equal(saveRes.data.agents.length, 2);
});

test("equipe espelhada de trás pra frente (general_reverse) acompanha adições, edições e pausas do Site Principal automaticamente", async (t) => {
  const s = await setup(t);

  const init = await s.admin("save", "POST", {
    batchSize: 1,
    teams: [
      { id: "temp-e3", name: "Equipe 3", slug: "equipe3", batch_size: 1, active: true, sync_mode: "general_reverse" },
    ],
    agents: [
      { id: "temp-a", name: "Ana", phone: "11911110001", position: 1, active: true, team_id: null },
      { id: "temp-b", name: "Bia", phone: "11911110002", position: 2, active: true, team_id: null },
      { id: "temp-c", name: "Carlos", phone: "11911110003", position: 3, active: true, team_id: null },
    ],
  });
  assert.equal(init.status, 200);

  // /api/team?slug=equipe3 já enxerga os 3 atendentes do Site Principal
  const info3 = await s.call("team?slug=equipe3");
  assert.equal(info3.status, 200);
  assert.equal(info3.data.online, true);
  assert.equal(info3.data.agentCount, 3);
  assert.equal(info3.data.syncMode, "general_reverse");

  const routeScope = async (teamSlug, handoffId = crypto.randomUUID()) => {
    const c = await s.visitor();
    return {
      cookie: c,
      handoffId,
      res: await s.call("route", {
        method: "POST",
        cookie: c,
        body: { analytics: true, handoffId, ...(teamSlug ? { team: teamSlug } : {}) },
      }),
    };
  };

  // Site Principal vai na ordem normal: Ana -> Bia -> Carlos
  assert.equal((await routeScope(null)).res.data.name, "Ana");
  assert.equal((await routeScope(null)).res.data.name, "Bia");

  // Equipe 3 vai de trás pra frente: Carlos -> Bia -> Ana -> Carlos
  const firstE3 = await routeScope("equipe3");
  assert.equal(firstE3.res.data.name, "Carlos");
  assert.equal(firstE3.res.data.trackContact, true);

  // Retentativa / reload com mesmo handoffId mantém Carlos e não avança cursor nem dispara novo Lead
  const retryE3 = await s.call("route", {
    method: "POST",
    cookie: firstE3.cookie,
    body: { analytics: true, handoffId: firstE3.handoffId, team: "equipe3" },
  });
  assert.equal(retryE3.status, 200);
  assert.equal(retryE3.data.name, "Carlos");
  assert.equal(retryE3.data.trackContact, false);

  assert.equal((await routeScope("equipe3")).res.data.name, "Bia");
  assert.equal((await routeScope("equipe3")).res.data.name, "Ana");
  assert.equal((await routeScope("equipe3")).res.data.name, "Carlos");

  // Entra um novo número ("Daniel", position 4) no Site Principal:
  // Cursor em Equipe 3 estava em Carlos (pos 3), então segue a vez normal (Bia -> Ana -> Daniel -> Carlos) sem furar fila
  const addDaniel = await s.admin("save", "POST", {
    batchSize: 1,
    teams: init.data.teams,
    agents: [
      ...init.data.agents,
      { id: "temp-d", name: "Daniel", phone: "11911110004", position: 4, active: true, team_id: null },
    ],
  });
  assert.equal(addDaniel.status, 200);
  assert.equal((await s.call("team?slug=equipe3")).data.agentCount, 4);
  assert.equal((await routeScope("equipe3")).res.data.name, "Bia");
  assert.equal((await routeScope("equipe3")).res.data.name, "Ana");
  assert.equal((await routeScope("equipe3")).res.data.name, "Daniel");
  assert.equal((await routeScope("equipe3")).res.data.name, "Carlos");

  // Pausar "Carlos" no Site Principal -> mantendo cursor em Carlos, Equipe 3 segue Bia -> Ana -> Daniel!
  const carlosPausado = addDaniel.data.agents.map((a) =>
    a.name === "Carlos" ? { ...a, active: false } : a,
  );
  const pauseRes = await s.admin("save", "POST", {
    batchSize: 1,
    teams: addDaniel.data.teams,
    agents: carlosPausado,
  });
  assert.equal(pauseRes.status, 200);
  assert.equal((await s.call("team?slug=equipe3")).data.agentCount, 3);
  assert.equal((await routeScope("equipe3")).res.data.name, "Bia");
  assert.equal((await routeScope("equipe3")).res.data.name, "Ana");
  assert.equal((await routeScope("equipe3")).res.data.name, "Daniel");
});

test("banco existente (0001+0002+0003) com equipe3 já criada migra automaticamente para general_reverse via ensureSchema", async (t) => {
  const preSyncSchema = (
    (await readFile("migrations/0001_atendimento.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0002_equipes.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0003_multi_equipe_phone.sql", "utf8")) +
    "\n" +
    "INSERT INTO agents(id,name,phone,position,active,deleted,team_id) VALUES('pre-a1','Primero','5511988880001',1,1,0,NULL);\n" +
    "INSERT INTO agents(id,name,phone,position,active,deleted,team_id) VALUES('pre-a2','Ultimo','5511988880002',2,1,0,NULL);\n" +
    "INSERT INTO teams(id,slug,name,batch_size,active,deleted,created_at) VALUES('pre-t3','equipe3','Equipe 3',1,1,0,1002);\n"
  ).replace(/--[^\n]*/g, "");
  const s = await setup(t, preSyncSchema);

  // Primeira chamada em /api/team?slug=equipe3 dispara ensureSchema e configura equipe3 como general_reverse
  const teamInfo = await s.call("team?slug=equipe3");
  assert.equal(teamInfo.status, 200);
  assert.equal(teamInfo.data.online, true);
  assert.equal(teamInfo.data.agentCount, 2);
  assert.equal(teamInfo.data.syncMode, "general_reverse");

  const c = await s.visitor();
  const r = await s.call("route", {
    method: "POST",
    cookie: c,
    body: { analytics: true, handoffId: crypto.randomUUID(), team: "equipe3" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.name, "Ultimo");
});

test("número novo ou reativado aguarda a vez normal no rodízio sem receber enxurrada (1 -> 2 -> 3...)", async (t) => {
  const s = await setup(t);
  await s.admin("config", "PUT", { batchSize: 5 });
  const a1 = await s.add("At1", "11999990001");
  const a2 = await s.add("At2", "11999990002");
  const a3 = await s.add("At3", "11999990003");
  const a4 = await s.add("At4", "11999990004");
  const a5 = await s.add("At5", "11999990005");
  const a6 = await s.add("At6", "11999990006");

  // Simula 1..6 já com 25 fichas cada hoje no banco; cursor atual está no fim de At2 (2/5)
  const now = Date.now();
  for (const agent of [a1, a2, a3, a4, a5, a6]) {
    for (let i = 0; i < 25; i++) {
      const vid = crypto.randomUUID();
      await s.db.prepare("INSERT INTO visitors(id,event_id,agent_id,created_at) VALUES(?,?,?,?)").bind(vid, crypto.randomUUID(), agent.id, now).run();
      await s.db.prepare("INSERT INTO deliveries(id,visitor_id,agent_id,created_at,first_delivery) VALUES(?,?,?,?,1)").bind(crypto.randomUUID(), vid, agent.id, now).run();
    }
  }

  // Roda lote de At1 (5x) e parte do lote de At2 (2x)
  for (let i = 0; i < 5; i++) assert.equal((await s.route(await s.visitor())).data.name, "At1");
  for (let i = 0; i < 2; i++) assert.equal((await s.route(await s.visitor())).data.name, "At2");

  // Adiciona #7 no meio do dia (com 0 fichas enquanto 1..6 têm 25+)
  // #7 NÃO fura fila nem recebe lote extra antes da hora — a fila termina At2 (3 restantes) -> At3..At6 -> At7!
  const a7 = await s.add("At7", "11999990007");
  assert.ok(a7.id);

  for (let i = 0; i < 3; i++) assert.equal((await s.route(await s.visitor())).data.name, "At2");
  for (const expectedName of ["At3", "At4", "At5", "At6", "At7", "At1"]) {
    for (let k = 0; k < 5; k++) {
      const r = await s.route(await s.visitor());
      assert.equal(r.status, 200);
      assert.equal(r.data.name, expectedName);
    }
  }

  // Pausa At2 enquanto está no lote de At1, avança At3 (5x), depois reativa At2 (atrasado no dia):
  // At2 NÃO pula na frente de At4..At7; espera o ciclo voltar para At2!
  await s.admin("agents/" + a2.id, "PUT", { ...a2, active: false });
  for (let i = 0; i < 5; i++) assert.equal((await s.route(await s.visitor())).data.name, "At3");
  await s.admin("agents/" + a2.id, "PUT", { ...a2, active: true });

  for (const expectedName of ["At4", "At5", "At6", "At7", "At1", "At2"]) {
    for (let k = 0; k < 5; k++) {
      assert.equal((await s.route(await s.visitor())).data.name, expectedName);
    }
  }
});

test("cada firma (Site Principal, Equipe 3 invertida e link direto) mantém ordem contínua independente sem enxurrada", async (t) => {
  const s = await setup(t);
  const init = await s.admin("save", "POST", {
    batchSize: 3,
    teams: [
      { id: "temp-e3", name: "Equipe 3", slug: "equipe3", batch_size: 3, active: true, sync_mode: "general_reverse" },
    ],
    agents: [
      { id: "temp-a", name: "Ana", phone: "11911110001", position: 1, active: true, team_id: null },
      { id: "temp-b", name: "Bia", phone: "11911110002", position: 2, active: true, team_id: null },
      { id: "temp-c", name: "Carlos", phone: "11911110003", position: 3, active: false, team_id: null },
    ],
  });
  assert.equal(init.status, 200);

  const routeScope = async (teamSlug) => {
    const c = await s.visitor();
    return s.call("route", {
      method: "POST",
      cookie: c,
      body: { analytics: true, handoffId: crypto.randomUUID(), ...(teamSlug ? { team: teamSlug } : {}) },
    });
  };

  // Cliques extras diretos em /atendimento1 para Ana (5 fichas extras) não pulam Ana no Site Principal
  for (let i = 0; i < 5; i++) {
    const c = await s.visitor();
    const r = await s.call("route", {
      method: "POST",
      cookie: c,
      body: { analytics: true, handoffId: crypto.randomUUID(), agent: "atendimento1" },
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.name, "Ana");
  }

  // Site Principal segue 3x Ana -> 1x Bia (no meio do lote); Equipe 3 segue 3x Bia -> 1x Ana (no meio do lote)
  for (let i = 0; i < 3; i++) assert.equal((await routeScope(null)).data.name, "Ana");
  assert.equal((await routeScope(null)).data.name, "Bia");

  for (let i = 0; i < 3; i++) assert.equal((await routeScope("equipe3")).data.name, "Bia");
  assert.equal((await routeScope("equipe3")).data.name, "Ana");

  // Reativa Carlos (pos 3, 0 fichas hoje): tanto no Site Principal quanto na Equipe 3 NÃO recebe enxurrada!
  // Site Principal completa os 2 restantes de Bia, depois passa para Carlos -> Ana
  // Equipe 3 completa os 2 restantes de Ana, depois passa para Carlos -> Bia -> Ana
  const carlosReactivated = init.data.agents.map((a) =>
    a.name === "Carlos" ? { ...a, active: true } : a,
  );
  assert.equal(
    (await s.admin("save", "POST", { batchSize: 3, teams: init.data.teams, agents: carlosReactivated })).status,
    200,
  );

  assert.equal((await routeScope(null)).data.name, "Bia");
  assert.equal((await routeScope(null)).data.name, "Bia");
  for (let i = 0; i < 3; i++) assert.equal((await routeScope(null)).data.name, "Carlos");
  for (let i = 0; i < 3; i++) assert.equal((await routeScope(null)).data.name, "Ana");

  assert.equal((await routeScope("equipe3")).data.name, "Ana");
  assert.equal((await routeScope("equipe3")).data.name, "Ana");
  for (let i = 0; i < 3; i++) assert.equal((await routeScope("equipe3")).data.name, "Carlos");
  for (let i = 0; i < 3; i++) assert.equal((await routeScope("equipe3")).data.name, "Bia");
});

test("bancos existentes (0001..0004, 0001..0005 e 0001..0006) atualizam via ensureSchema para 0007 sem catchup", async (t) => {
  for (const level of ["0004", "0005", "0006"]) {
    const parts = [
      await readFile("migrations/0001_atendimento.sql", "utf8"),
      await readFile("migrations/0002_equipes.sql", "utf8"),
      await readFile("migrations/0003_multi_equipe_phone.sql", "utf8"),
      await readFile("migrations/0004_team_sync_mode.sql", "utf8"),
    ];
    if (level === "0005" || level === "0006") {
      parts.push(await readFile("migrations/0005_equalize_distribution.sql", "utf8"));
    }
    if (level === "0006") {
      parts.push(await readFile("migrations/0006_ordered_round_robin.sql", "utf8"));
    }
    const oldSchema = parts.join("\n").replace(/--[^\n]*/g, "");
    const s = await setup(t, oldSchema);
    await s.admin("config", "PUT", { batchSize: 2 });
    const a1 = await s.add("Ana", "11999990001");
    const a2 = await s.add("Bia", "11999990002");

    // Se houver linha residual em agent_catchup na 0006, ensureSchema limpa tudo e atualiza route_assign
    if (level === "0006") {
      await s.db
        .prepare("INSERT OR REPLACE INTO agent_catchup(scope_key,agent_id,remaining,created_at) VALUES('__general__',?,10,?)")
        .bind(a2.id, Date.now())
        .run();
    }

    // Simula Ana=10 e Bia=0 hoje direto no banco
    const now = Date.now();
    for (let i = 0; i < 10; i++) {
      const vid = crypto.randomUUID();
      await s.db.prepare("INSERT INTO visitors(id,event_id,agent_id,created_at) VALUES(?,?,?,?)").bind(vid, crypto.randomUUID(), a1.id, now).run();
      await s.db.prepare("INSERT INTO deliveries(id,visitor_id,agent_id,created_at,first_delivery) VALUES(?,?,?,?,1)").bind(crypto.randomUUID(), vid, a1.id, now).run();
    }

    // Ordem contínua sem catchup: 2x Ana -> 2x Bia
    const seq = [];
    for (let i = 0; i < 4; i++) {
      const c = await s.visitor();
      const r = await s.route(c);
      assert.equal(r.status, 200);
      seq.push(r.data.name);
    }
    assert.deepEqual(seq, ["Ana", "Ana", "Bia", "Bia"]);
  }
});

test("rodízio 10 em 10 mantém ordem contínua sem enxurrada quando entra número novo após diferença no dia", async (t) => {
  const s = await setup(t);
  await s.admin("config", "PUT", { batchSize: 10 });
  const a1 = await s.add("Ana", "11999990001");
  const a2 = await s.add("Bia", "11999990002");

  // Simula Ana=15 e Bia=15 hoje no banco + Equipe 3 espelhada (de trás pra frente, lote 10)
  await s.admin("teams", "POST", {
    name: "Equipe 3",
    slug: "equipe3",
    batchSize: 10,
    syncMode: "general_reverse",
  });
  const now = Date.now();
  for (const agent of [a1, a2]) {
    for (let i = 0; i < 15; i++) {
      const vid = crypto.randomUUID();
      await s.db.prepare("INSERT INTO visitors(id,event_id,agent_id,created_at) VALUES(?,?,?,?)").bind(vid, crypto.randomUUID(), agent.id, now).run();
      await s.db.prepare("INSERT INTO deliveries(id,visitor_id,agent_id,created_at,first_delivery) VALUES(?,?,?,?,1)").bind(crypto.randomUUID(), vid, agent.id, now).run();
    }
  }

  // Adiciona Carlos com 0 fichas hoje (diferença de 15 > lote 10) -> ele aguarda o fim da fila (Ana -> Bia -> Carlos)
  const carlos = await s.add("Carlos", "11999990003");
  const routeScope = async (teamSlug) => {
    const c = await s.visitor();
    return s.call("route", {
      method: "POST",
      cookie: c,
      body: { analytics: true, handoffId: crypto.randomUUID(), ...(teamSlug ? { team: teamSlug } : {}) },
    });
  };

  for (let i = 0; i < 10; i++) assert.equal((await routeScope(null)).data.name, "Ana");
  for (let i = 0; i < 10; i++) assert.equal((await routeScope(null)).data.name, "Bia");
  for (let i = 0; i < 10; i++) assert.equal((await routeScope(null)).data.name, "Carlos");

  const stats = (await s.admin("stats?period=today")).data;
  assert.equal(stats.agents.find((x) => x.id === a1.id).deliveries, 25);
  assert.equal(stats.agents.find((x) => x.id === a2.id).deliveries, 25);
  assert.equal(stats.agents.find((x) => x.id === carlos.id).deliveries, 10);
});

test("sessão persistente via cookie HttpOnly (30 dias), proteção cross-site e logout revogando cookie", async (t) => {
  const { mf } = await setup(t);

  // Login por HTTPS deve emitir cookie HttpOnly Secure SameSite=None Partitioned em /api/admin
  const loginRes = await mf.dispatchFetch("https://zmscd.online/api/login", {
    method: "POST",
    headers: {
      Origin: "https://zmscd.online",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ password: "test-only-password" }),
  });
  assert.equal(loginRes.status, 200);
  const loginData = await loginRes.json();
  assert.ok(loginData.expires - Date.now() > 29 * 86400 * 1000);
  const setCookie = loginRes.headers.get("Set-Cookie") || "";
  assert.match(setCookie, /^oncred_admin=[^;]+/);
  assert.ok(setCookie.includes("Path=/api/admin"));
  assert.ok(setCookie.includes("HttpOnly"));
  assert.ok(setCookie.includes("Secure"));
  assert.ok(setCookie.includes("SameSite=None"));
  assert.ok(setCookie.includes("Partitioned"));
  assert.ok(setCookie.includes("Max-Age=2592000"));
  const adminCookiePair = setCookie.split(";")[0];

  // Sem Bearer token, apenas com o cookie salvo, deve autenticar GET /api/admin/config e GET /api/admin/stats
  const cfgRes = await mf.dispatchFetch("https://zmscd.online/api/admin/config", {
    headers: { Cookie: adminCookiePair },
  });
  assert.equal(cfgRes.status, 200);

  // Bloqueia requisição cross-site mesmo com cookie
  const crossSiteRes = await mf.dispatchFetch("https://zmscd.online/api/admin/config", {
    headers: { Cookie: adminCookiePair, "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(crossSiteRes.status, 403);

  // Logout invalida sessão no banco e expira cookie (Max-Age=0)
  const logoutRes = await mf.dispatchFetch("https://zmscd.online/api/admin/logout", {
    method: "POST",
    headers: {
      Origin: "https://zmscd.online",
      Cookie: adminCookiePair,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({}),
  });
  assert.equal(logoutRes.status, 200);
  const logoutCookie = logoutRes.headers.get("Set-Cookie") || "";
  assert.ok(logoutCookie.includes("Max-Age=0"));

  // Reutilizar cookie após logout retorna 401
  const afterLogoutRes = await mf.dispatchFetch("https://zmscd.online/api/admin/config", {
    headers: { Cookie: adminCookiePair },
  });
  assert.equal(afterLogoutRes.status, 401);
});

test("/api/admin/stats retorna queues em tempo real sem catchup (chegando agora, próximo, progresso 10 em 10 e equipe3 invertida)", async (t) => {
  const s = await setup(t);
  await s.admin("config", "PUT", { batchSize: 10 });
  const a1 = await s.add("Ana", "11999990001");
  const a2 = await s.add("Bia", "11999990002");
  const cfgTeams = (await s.admin("config")).data.teams;
  const e3Existing = cfgTeams.find((x) => x.slug === "equipe3");
  assert.ok(e3Existing);
  const t3Put = await s.admin("teams/" + e3Existing.id, "PUT", {
    name: "Equipe 3",
    slug: "equipe3",
    batchSize: 10,
    active: true,
    syncMode: "general_reverse",
  });
  assert.equal(t3Put.status, 200);
  const t3 = e3Existing;

  // Inicial: todos com 0 hoje -> Geral: Ana (0/10, próximo Bia); Equipe 3: Bia (0/10, próximo Ana)
  let st = (await s.admin("stats?period=today")).data;
  assert.equal(st.queues.general.receivingNow.id, a1.id);
  assert.equal(st.queues.general.receivingNow.usedInBatch, 0);
  assert.equal(st.queues.general.receivingNow.remainingToSwitch, 10);
  assert.equal(st.queues.general.receivingNow.equalizing, false);
  assert.equal(st.queues.general.nextUp.id, a2.id);

  assert.equal(st.queues.teams[t3.id].receivingNow.id, a2.id);
  assert.equal(st.queues.teams[t3.id].nextUp.id, a1.id);

  // Envia 4 clientes no Geral -> Ana 4/10, faltam 6, próximo Bia
  for (let i = 0; i < 4; i++) {
    const v = await s.visitor();
    assert.equal((await s.route(v)).data.name, "Ana");
  }
  st = (await s.admin("stats?period=today")).data;
  assert.equal(st.queues.general.receivingNow.id, a1.id);
  assert.equal(st.queues.general.receivingNow.todayCount, 4);
  assert.equal(st.queues.general.receivingNow.usedInBatch, 4);
  assert.equal(st.queues.general.receivingNow.remainingToSwitch, 6);
  assert.equal(st.queues.general.nextUp.id, a2.id);

  // Completa os 10 de Ana -> agora quem está chegando no Geral passa a ser Bia no rodízio normal (usedInBatch 0, faltam 10)
  for (let i = 0; i < 6; i++) {
    const v = await s.visitor();
    assert.equal((await s.route(v)).data.name, "Ana");
  }
  st = (await s.admin("stats?period=today")).data;
  assert.equal(st.queues.general.receivingNow.id, a2.id);
  assert.equal(st.queues.general.receivingNow.usedInBatch, 0);
  assert.equal(st.queues.general.receivingNow.remainingToSwitch, 10);
  assert.equal(st.queues.general.receivingNow.equalizing, false);
  assert.equal(st.queues.general.nextUp.id, a1.id);

  // Adiciona Carlos com 0 fichas enquanto Ana=10, Bia=0 -> rodízio NÃO interrompe nem dá catchup:
  // Geral continua com Bia na vez (0/10) e próximo passa a ser Carlos!
  const carlos = await s.add("Carlos", "11999990003");
  st = (await s.admin("stats?period=today")).data;
  assert.equal(st.queues.general.receivingNow.id, a2.id);
  assert.equal(st.queues.general.receivingNow.equalizing, false);
  assert.equal(st.queues.general.receivingNow.missingToEqualize, 0);
  assert.equal(st.queues.general.nextUp.id, carlos.id);

  // Na Equipe 3 (invertida), ordem invertida agora é Carlos -> Bia -> Ana; cursor inicial (NULL) começa em Carlos (1º invertido) sem equalizing
  assert.equal(st.queues.teams[t3.id].receivingNow.id, carlos.id);
  assert.equal(st.queues.teams[t3.id].receivingNow.equalizing, false);
  assert.equal(st.queues.teams[t3.id].receivingNow.missingToEqualize, 0);
  assert.equal(st.queues.teams[t3.id].nextUp.id, a2.id);
});

test("POST /api/route valida e grava nome e WhatsApp do cliente por atendente, equipe e link direto, e /api/admin/leads filtra separado", async (t) => {
  const s = await setup(t);
  await s.admin("config", "PUT", { batchSize: 1 });
  const a1 = await s.add("Ana", "11999990001");
  const a2 = await s.add("Bia", "11999990002");
  const t2 = (await s.admin("teams", "POST", { name: "Equipe VIP", slug: "vip", batchSize: 1 })).data.team;
  const a3 = (await s.admin("agents", "POST", { name: "Caio VIP", phone: "11999990003", team_id: t2.id })).data;
  const cfg = (await s.admin("config")).data;
  const caio = cfg.agents.find((x) => x.name === "Caio VIP");

  const cBad = await s.visitor();
  assert.equal(
    (await s.call("route", { method: "POST", cookie: cBad, body: { analytics: true, handoffId: crypto.randomUUID(), clientName: " ", clientPhone: "11988887777" } })).status,
    400,
  );
  assert.equal(
    (await s.call("route", { method: "POST", cookie: cBad, body: { analytics: true, handoffId: crypto.randomUUID(), clientName: "Joao", clientPhone: "11999999999" } })).status,
    400,
  );

  const sendLead = async (extra) => {
    const cookie = await s.visitor();
    return s.call("route", {
      method: "POST",
      cookie,
      body: { analytics: true, handoffId: crypto.randomUUID(), ...extra },
    });
  };

  // 1 -> Ana (geral), 2 -> Bia (geral), 3 -> Caio (equipe vip), 4 -> Ana (link direto)
  const r1 = await sendLead({ clientName: "Maria  Silva", clientPhone: "11988881111" });
  const r2 = await sendLead({ clientName: "Pedro Santos", clientPhone: "5521977772222" });
  const r3 = await sendLead({ clientName: "Lucas Oliveira", clientPhone: "31966663333", team: "vip" });
  const r4 = await sendLead({ clientName: "Carla Lima", clientPhone: "41955554444", agent: "atendimento1" });

  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r3.status, 200);
  assert.equal(r4.status, 200);

  // Stats separados por atendente
  const st = (await s.admin("stats?period=today")).data;
  assert.equal(st.leadsTotal, 4);
  const stAna = st.agents.find((x) => x.id === a1.id);
  const stBia = st.agents.find((x) => x.id === a2.id);
  const stCaio = st.agents.find((x) => x.id === caio.id);
  assert.equal(stAna.new_clients, 2);
  assert.equal(stAna.identified_leads, 2);
  assert.equal(stBia.new_clients, 1);
  assert.equal(stCaio.new_clients, 1);

  // Filtro por atendente (só Ana)
  const anaLeads = (await s.admin(`leads?period=today&agentId=${a1.id}`)).data;
  assert.equal(anaLeads.total, 2);
  assert.deepEqual(
    anaLeads.leads.map((l) => l.client_name).sort(),
    ["Carla Lima", "Maria Silva"],
  );
  assert.deepEqual(
    anaLeads.leads.map((l) => l.client_phone).sort(),
    ["5511988881111", "5541955554444"],
  );

  // Filtro por origem: geral, equipe, link direto
  assert.equal((await s.admin("leads?period=today&teamId=__general__")).data.total, 2);
  assert.equal((await s.admin(`leads?period=today&teamId=${t2.id}`)).data.total, 1);
  assert.equal((await s.admin("leads?period=today&teamId=__direct__")).data.total, 1);

  // Busca textual por nome e telefone
  const searchRes = (await s.admin("leads?period=today&search=977772222")).data;
  assert.equal(searchRes.total, 1);
  assert.equal(searchRes.leads[0].client_name, "Pedro Santos");
  assert.equal(searchRes.leads[0].agent_id, a2.id);

  // Teste de período personalizado em horário de São Paulo
  const d1 = new Date("2026-10-10T15:00:00Z").getTime(); // 10/10 12:00 SP
  const d2 = new Date("2026-10-15T15:00:00Z").getTime(); // 15/10 12:00 SP
  const vRows = (await s.db.prepare("SELECT id FROM visitors ORDER BY created_at LIMIT 2").all()).results;
  await s.db.prepare("UPDATE visitors SET created_at=? WHERE id=?").bind(d1, vRows[0].id).run();
  await s.db.prepare("UPDATE deliveries SET created_at=? WHERE visitor_id=?").bind(d1, vRows[0].id).run();
  await s.db.prepare("UPDATE visitors SET created_at=? WHERE id=?").bind(d2, vRows[1].id).run();
  await s.db.prepare("UPDATE deliveries SET created_at=? WHERE visitor_id=?").bind(d2, vRows[1].id).run();

  const customOnlyOct10 = (await s.admin("stats?period=custom&startDate=2026-10-10&endDate=2026-10-10")).data;
  assert.equal(customOnlyOct10.customTotal, 1);
  assert.equal(customOnlyOct10.leadsTotal, 1);

  const customBothOct = (await s.admin("leads?period=custom&startDate=2026-10-10&endDate=2026-10-15")).data;
  assert.equal(customBothOct.total, 2);

  // Rejeita intervalo personalizado inválido (data inicial > data final)
  assert.equal(
    (await s.admin("stats?period=custom&startDate=2026-10-20&endDate=2026-10-10")).status,
    400,
  );
  assert.equal(
    (await s.admin("leads?period=custom&startDate=invalida&endDate=2026-10-10")).status,
    400,
  );
  assert.ok(a3);
});

test("banco 0001..0007 sem colunas 0008 atualiza automaticamente via ensureSchema ao rotear cliente com nome e WhatsApp", async (t) => {
  const schema0007 = (
    (await readFile("migrations/0001_atendimento.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0002_equipes.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0003_multi_equipe_phone.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0004_team_sync_mode.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0005_equalize_distribution.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0006_ordered_round_robin.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0007_pure_round_robin.sql", "utf8"))
  ).replace(/--[^\n]*/g, "");

  const s = await setup(t, schema0007);
  await s.add("Ana", "11999990001");
  const c = await s.visitor();
  const r = await s.call("route", {
    method: "POST",
    cookie: c,
    body: {
      analytics: true,
      handoffId: crypto.randomUUID(),
      clientName: "Cliente Migrado",
      clientPhone: "11977778888",
    },
  });
  assert.equal(r.status, 200);
  const leads = (await s.admin("leads?period=today")).data;
  assert.equal(leads.total, 1);
  assert.equal(leads.leads[0].client_name, "Cliente Migrado");
  assert.equal(leads.leads[0].client_phone, "5511977778888");
});

test("grava valor/parcela/perfil da simulação, marca como já copiado, filtra pendentes e migra banco 0008->0009", async (t) => {
  const schema0008 = (
    (await readFile("migrations/0001_atendimento.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0002_equipes.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0003_multi_equipe_phone.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0004_team_sync_mode.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0005_equalize_distribution.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0006_ordered_round_robin.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0007_pure_round_robin.sql", "utf8")) +
    "\n" +
    (await readFile("migrations/0008_client_leads.sql", "utf8"))
  ).replace(/--[^\n]*/g, "");

  const s = await setup(t, schema0008);
  const a1 = await s.add("Ana", "11999990001");

  // Rejeita valores inválidos de simulação
  const cBad = await s.visitor();
  assert.equal(
    (
      await s.call("route", {
        method: "POST",
        cookie: cBad,
        body: {
          analytics: true,
          handoffId: crypto.randomUUID(),
          clientName: "Teste Invalido",
          clientPhone: "11988887777",
          clientProfile: "INVALIDO",
        },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await s.call("route", {
        method: "POST",
        cookie: cBad,
        body: {
          analytics: true,
          handoffId: crypto.randomUUID(),
          clientName: "Teste Invalido",
          clientPhone: "11988887777",
          simAmount: -50,
        },
      })
    ).status,
    400,
  );

  const sendSimLead = async (payload) => {
    const c = await s.visitor();
    const res = await s.call("route", {
      method: "POST",
      cookie: c,
      body: { analytics: true, handoffId: crypto.randomUUID(), ...payload },
    });
    assert.equal(res.status, 200);
    return res;
  };

  await sendSimLead({
    clientName: "Mariana Costa",
    clientPhone: "11988881111",
    clientProfile: "PF",
    simAmount: 10000,
    simTerm: 36,
    simInstallment: 351.23,
  });
  await sendSimLead({
    clientName: "Empresa Alfa",
    clientPhone: "21977772222",
    clientProfile: "PJ",
    simAmount: 25000,
    simTerm: 48,
    simInstallment: 740.5,
  });

  // Stats inclui uncopied_leads antes de copiar
  let stats = (await s.admin("stats?period=today")).data;
  let anaStats = stats.agents.find((x) => x.id === a1.id);
  assert.equal(anaStats.new_clients, 2);
  assert.equal(anaStats.uncopied_leads, 2);

  const allLeads = (await s.admin("leads?period=today")).data.leads;
  assert.equal(allLeads.length, 2);
  const mariana = allLeads.find((l) => l.client_name === "Mariana Costa");
  const alfa = allLeads.find((l) => l.client_name === "Empresa Alfa");
  assert.equal(mariana.client_profile, "PF");
  assert.equal(mariana.sim_amount, 10000);
  assert.equal(mariana.sim_term, 36);
  assert.equal(mariana.sim_installment, 351.23);
  assert.equal(mariana.copied_at, null);
  assert.equal(alfa.client_profile, "PJ");
  assert.equal(alfa.sim_amount, 25000);

  // Endpoint exige autenticação e valida IDs
  assert.equal(
    (
      await s.call("admin/leads/mark-copied", {
        method: "POST",
        body: { leadIds: [mariana.id] },
      })
    ).status,
    401,
  );
  assert.equal(
    (await s.admin("leads/mark-copied", "POST", { leadIds: ["nao-uuid"] })).status,
    400,
  );

  // Marca apenas Mariana como copiada
  const markRes = await s.admin("leads/mark-copied", "POST", {
    leadIds: [mariana.id],
    copied: true,
  });
  assert.equal(markRes.status, 200);
  assert.ok(markRes.data.copiedAt > 0);

  // Filtros status=uncopied e status=copied + stats.uncopied_leads
  const pendingRes = (await s.admin("leads?period=today&status=uncopied")).data;
  assert.equal(pendingRes.total, 1);
  assert.equal(pendingRes.leads[0].id, alfa.id);

  const copiedRes = (await s.admin("leads?period=today&status=copied")).data;
  assert.equal(copiedRes.total, 1);
  assert.equal(copiedRes.leads[0].id, mariana.id);
  assert.ok(copiedRes.leads[0].copied_at > 0);

  stats = (await s.admin("stats?period=today")).data;
  anaStats = stats.agents.find((x) => x.id === a1.id);
  assert.equal(anaStats.uncopied_leads, 1);

  // Pode restaurar cliente desmarcando como copiado (copied: false)
  const unmarkRes = await s.admin("leads/mark-copied", "POST", {
    leadIds: [mariana.id],
    copied: false,
  });
  assert.equal(unmarkRes.status, 200);
  assert.equal((await s.admin("leads?period=today&status=uncopied")).data.total, 2);
});

test("stats.channelAgentStats separa contadores por canal/equipe inclusive em equipes espelhadas", async (t) => {
  const s = await setup(t);

  const saveRes = await s.admin("save", "POST", {
    batchSize: 1,
    teams: [
      { id: "temp-mirror", name: "Equipe Espelho", slug: "espelho", batch_size: 1, active: true, sync_mode: "general_reverse" },
      { id: "temp-indep", name: "Equipe Propria", slug: "propria", batch_size: 1, active: true, sync_mode: "independent" },
    ],
    agents: [
      { id: "temp-g1", name: "Ana", phone: "11999990001", position: 1, active: true, team_id: null },
      { id: "temp-i1", name: "Bruno", phone: "11999990002", position: 2, active: true, team_id: "temp-indep" },
    ],
  });
  assert.equal(saveRes.status, 200);

  const ana = saveRes.data.agents.find((a) => a.name === "Ana");
  const bruno = saveRes.data.agents.find((a) => a.name === "Bruno");
  const mirrorTeam = saveRes.data.teams.find((x) => x.slug === "espelho");
  const indepTeam = saveRes.data.teams.find((x) => x.slug === "propria");

  const routeClient = async (body) => {
    const c = await s.visitor();
    const res = await s.call("route", {
      method: "POST",
      cookie: c,
      body: { analytics: true, handoffId: crypto.randomUUID(), ...body },
    });
    assert.equal(res.status, 200);
    return res.data;
  };

  // 1 cliente no Site Principal -> Ana
  await routeClient({ clientName: "Cliente Geral", clientPhone: "11911111111" });
  // 2 clientes na Equipe Espelho -> Ana (mesmo pool geral, equipe espelhada)
  await routeClient({ team: "espelho", clientName: "Cliente Espelho 1", clientPhone: "11922221111" });
  await routeClient({ team: "espelho", clientName: "Cliente Espelho 2", clientPhone: "11922222222" });
  // 1 cliente na Equipe Propria -> Bruno
  await routeClient({ team: "propria", clientName: "Cliente Propria", clientPhone: "11933331111" });
  // 1 cliente via link direto (/atendimento1) -> Ana
  await routeClient({ agent: "atendimento1", clientName: "Cliente Direto", clientPhone: "11944441111" });

  const stats = (await s.admin("stats?period=today")).data;
  const findChannelRow = (channelKey, agentId) =>
    stats.channelAgentStats.find((r) => r.channel_key === channelKey && r.agent_id === agentId);

  const anaGeneral = findChannelRow("__general__", ana.id);
  const anaMirror = findChannelRow(mirrorTeam.id, ana.id);
  const anaDirect = findChannelRow("__direct__", ana.id);
  const brunoIndep = findChannelRow(indepTeam.id, bruno.id);

  assert.equal(anaGeneral.new_clients, 1);
  assert.equal(anaGeneral.uncopied_leads, 1);
  assert.equal(anaMirror.new_clients, 2);
  assert.equal(anaMirror.uncopied_leads, 2);
  assert.equal(anaDirect.new_clients, 1);
  assert.equal(brunoIndep.new_clients, 1);

  // Filtro combinado agentId + teamId retorna apenas os clientes daquele canal+atendente
  const anaMirrorLeads = (await s.admin(`leads?period=today&teamId=${mirrorTeam.id}&agentId=${ana.id}`)).data;
  assert.equal(anaMirrorLeads.total, 2);
  assert.ok(anaMirrorLeads.leads.every((l) => l.team_id === mirrorTeam.id && l.agent_id === ana.id));
});

test("voltar/reordenar números no painel e apertar em salvar preserva o cursor sem voltar para o 1º (Juliano)", async (t) => {
  const s = await setup(t);

  const init = await s.admin("save", "POST", {
    batchSize: 10,
    teams: [],
    agents: [
      { id: "temp-1", name: "Juliano", phone: "11999990001", position: 1, active: true, team_id: null },
      { id: "temp-2", name: "Maria", phone: "11999990002", position: 2, active: true, team_id: null },
      { id: "temp-3", name: "João", phone: "11999990003", position: 3, active: true, team_id: null },
      { id: "temp-4", name: "Carlos", phone: "11999990004", position: 4, active: false, team_id: null },
      { id: "temp-5", name: "Ana", phone: "11999990005", position: 5, active: false, team_id: null },
    ],
  });
  assert.equal(init.status, 200);
  const byName = (name, list = init.data.agents) => list.find((a) => a.name === name);

  // Juliano recebe 10, Maria recebe 10, João recebe 4 (cursor fica em João 4/10)
  for (let i = 0; i < 10; i++) assert.equal((await s.route(await s.visitor())).data.name, "Juliano");
  for (let i = 0; i < 10; i++) assert.equal((await s.route(await s.visitor())).data.name, "Maria");
  for (let i = 0; i < 4; i++) assert.equal((await s.route(await s.visitor())).data.name, "João");

  // Reativa ("volta") Carlos e Ana e reordena Ana acima de Carlos, salvando via /api/admin/save
  const saveRes = await s.admin("save", "POST", {
    batchSize: 10,
    teams: [],
    agents: [
      { ...byName("Juliano"), position: 1, active: true },
      { ...byName("Maria"), position: 2, active: true },
      { ...byName("João"), position: 3, active: true },
      { ...byName("Ana"), position: 4, active: true },
      { ...byName("Carlos"), position: 5, active: true },
    ],
  });
  assert.equal(saveRes.status, 200);

  // Cursor NÃO volta para Juliano: continua em João (4/10, faltam 6) e próximo é Ana
  let st = (await s.admin("stats?period=today")).data;
  assert.equal(st.queues.general.receivingNow.name, "João");
  assert.equal(st.queues.general.receivingNow.usedInBatch, 4);
  assert.equal(st.queues.general.receivingNow.remainingToSwitch, 6);
  assert.equal(st.queues.general.nextUp.name, "Ana");

  // Completa os 6 restantes de João -> 10 para Ana -> 10 para Carlos -> só então volta para Juliano (11, 12...)
  for (let i = 0; i < 6; i++) assert.equal((await s.route(await s.visitor())).data.name, "João");
  for (let i = 0; i < 10; i++) assert.equal((await s.route(await s.visitor())).data.name, "Ana");
  for (let i = 0; i < 10; i++) assert.equal((await s.route(await s.visitor())).data.name, "Carlos");
  assert.equal((await s.route(await s.visitor())).data.name, "Juliano");

  // Remove o cursor atual (Juliano no 1º lote da 2ª remessa? Não: move/remove Maria enquanto está em Maria):
  // testa remoção do cursor atual (Maria após 10 de Juliano) -> deve seguir para João sem voltar para Juliano
  for (let i = 0; i < 9; i++) assert.equal((await s.route(await s.visitor())).data.name, "Juliano");
  assert.equal((await s.route(await s.visitor())).data.name, "Maria"); // Maria 1/10 (cursor = Maria)

  const afterRemoveMaria = await s.admin("save", "POST", {
    batchSize: 10,
    teams: [],
    agents: [
      { ...byName("Juliano", saveRes.data.agents), position: 1, active: true },
      { ...byName("João", saveRes.data.agents), position: 3, active: true },
      { ...byName("Ana", saveRes.data.agents), position: 4, active: true },
      { ...byName("Carlos", saveRes.data.agents), position: 5, active: true },
    ],
  });
  assert.equal(afterRemoveMaria.status, 200);
  assert.equal((await s.route(await s.visitor())).data.name, "João");
});

test("equipes 1 até 10 (/equipe1 .. /equipe10) são criadas automaticamente na ordem 1..10 sem recriar excluídas", async (t) => {
  const s = await setup(t, legacySchema);

  const cfg = (await s.admin("config")).data;
  assert.deepEqual(
    cfg.teams.map((x) => x.slug),
    [
      "equipe1",
      "equipe2",
      "equipe3",
      "equipe4",
      "equipe5",
      "equipe6",
      "equipe7",
      "equipe8",
      "equipe9",
      "equipe10",
    ],
  );
  assert.deepEqual(
    cfg.teams.map((x) => x.name),
    [
      "Equipe 1",
      "Equipe 2",
      "Equipe 3",
      "Equipe 4",
      "Equipe 5",
      "Equipe 6",
      "Equipe 7",
      "Equipe 8",
      "Equipe 9",
      "Equipe 10",
    ],
  );

  for (let n = 1; n <= 10; n++) {
    const res = await s.call(`team?slug=equipe${n}`);
    assert.equal(res.status, 200);
    assert.equal(res.data.exists, true);
    assert.equal(res.data.active, true);
    assert.equal(res.data.slug, `equipe${n}`);
    assert.equal(res.data.name, `Equipe ${n}`);
    assert.equal(res.data.syncMode, "independent");
  }

  // Excluir equipe4 permanece excluída mesmo após novas chamadas que executam ensureSchema
  const e4 = cfg.teams.find((x) => x.slug === "equipe4");
  const del = await s.admin(`teams/${e4.id}`, "DELETE");
  assert.equal(del.status, 200);
  assert.equal((await s.call("team?slug=equipe4")).status, 404);
  const afterCfg = (await s.admin("config")).data;
  assert.equal(afterCfg.teams.length, 9);
  assert.ok(!afterCfg.teams.some((x) => x.slug === "equipe4"));
});
