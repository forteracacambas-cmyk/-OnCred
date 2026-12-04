const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};
const json = (data, status = 200, extra = {}) =>
  Response.json(data, { status, headers: { ...headers, ...extra } });
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
const uuid = () => crypto.randomUUID();
const validID = (v) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

const RESERVED_TEAM_SLUGS = new Set([
  "painel",
  "contato",
  "simulacao",
  "simular",
  "api",
  "atendente",
  "atendimento",
  "politica-de-privacidade",
  "termos-de-uso",
  "assets",
  "doc",
  "favicon",
  "robots",
  "sitemap",
]);

export function normalizeTeamSlug(input) {
  const s = String(input || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (
    !s ||
    !/^[a-z0-9][a-z0-9_-]{0,48}$/.test(s) ||
    RESERVED_TEAM_SLUGS.has(s) ||
    /^atend(?:imento|ente)\d+$/i.test(s)
  ) {
    fail(
      "URL da equipe inválida ou reservada. Use apenas letras minúsculas, números, '-' ou '_' (ex: equipe1 até equipe10).",
    );
  }
  return s;
}

const VALID_SYNC_MODES = new Set([
  "independent",
  "general_same",
  "general_reverse",
]);
function normalizeSyncMode(v) {
  return VALID_SYNC_MODES.has(v) ? v : "independent";
}

const ROUTE_AVAILABLE_TRIGGER_SQL = `CREATE TRIGGER route_available BEFORE INSERT ON route_requests
WHEN (NEW.team_id IS NULL AND NOT EXISTS(SELECT 1 FROM agents WHERE active=1 AND deleted=0 AND team_id IS NULL))
  OR (NEW.team_id IS NOT NULL AND COALESCE(
    (SELECT CASE
      WHEN sync_mode IN ('general_same','general_reverse') THEN
        NOT EXISTS(SELECT 1 FROM agents WHERE active=1 AND deleted=0 AND team_id IS NULL)
      ELSE
        NOT EXISTS(SELECT 1 FROM agents WHERE active=1 AND deleted=0 AND team_id=NEW.team_id)
    END FROM teams WHERE id=NEW.team_id),
    1
  ))
BEGIN SELECT RAISE(ABORT,'NO_AGENTS'); END`;

const ROUTE_ASSIGN_TRIGGER_SQL = `CREATE TRIGGER route_assign AFTER INSERT ON route_requests
BEGIN
 INSERT INTO visitors(id,event_id,created_at) VALUES(NEW.visitor_id,NEW.event_id,NEW.at) ON CONFLICT(id) DO NOTHING;

 UPDATE settings SET
  cursor_agent=CASE
   WHEN used<batch_size
    AND EXISTS(SELECT 1 FROM agents WHERE id=cursor_agent AND active=1 AND deleted=0 AND team_id IS NULL)
   THEN cursor_agent
   ELSE COALESCE(
    (SELECT a.id FROM agents a
     WHERE a.active=1 AND a.deleted=0 AND a.team_id IS NULL
      AND (a.position>COALESCE((SELECT position FROM agents WHERE id=cursor_agent AND team_id IS NULL),-1)
       OR (a.position=(SELECT position FROM agents WHERE id=cursor_agent AND team_id IS NULL) AND a.id>cursor_agent))
     ORDER BY a.position ASC,a.id ASC LIMIT 1),
    (SELECT a.id FROM agents a
     WHERE a.active=1 AND a.deleted=0 AND a.team_id IS NULL
     ORDER BY a.position ASC,a.id ASC LIMIT 1)
   )
  END,
  used=CASE
   WHEN used<batch_size
    AND EXISTS(SELECT 1 FROM agents WHERE id=cursor_agent AND active=1 AND deleted=0 AND team_id IS NULL)
   THEN used ELSE 0
  END
 WHERE id=1
  AND NEW.team_id IS NULL
  AND NOT EXISTS(SELECT 1 FROM visitors v JOIN agents a ON a.id=v.agent_id WHERE v.id=NEW.visitor_id AND a.active=1 AND a.deleted=0 AND a.team_id IS NULL);

 UPDATE teams SET
  cursor_agent=CASE
   WHEN sync_mode IN ('general_same','general_reverse') THEN
    CASE
     WHEN used<batch_size
      AND EXISTS(SELECT 1 FROM agents WHERE id=cursor_agent AND active=1 AND deleted=0 AND team_id IS NULL)
     THEN cursor_agent
     WHEN sync_mode='general_reverse' THEN
      COALESCE(
       (SELECT a.id FROM agents a
        WHERE a.active=1 AND a.deleted=0 AND a.team_id IS NULL
         AND (
          (SELECT position FROM agents WHERE id=cursor_agent AND team_id IS NULL) IS NULL
          OR a.position<(SELECT position FROM agents WHERE id=cursor_agent AND team_id IS NULL)
          OR (a.position=(SELECT position FROM agents WHERE id=cursor_agent AND team_id IS NULL) AND a.id<cursor_agent)
         )
        ORDER BY a.position DESC,a.id DESC LIMIT 1),
       (SELECT a.id FROM agents a
        WHERE a.active=1 AND a.deleted=0 AND a.team_id IS NULL
        ORDER BY a.position DESC,a.id DESC LIMIT 1)
      )
     ELSE
      COALESCE(
       (SELECT a.id FROM agents a
        WHERE a.active=1 AND a.deleted=0 AND a.team_id IS NULL
         AND (a.position>COALESCE((SELECT position FROM agents WHERE id=cursor_agent AND team_id IS NULL),-1)
          OR (a.position=(SELECT position FROM agents WHERE id=cursor_agent AND team_id IS NULL) AND a.id>cursor_agent))
        ORDER BY a.position ASC,a.id ASC LIMIT 1),
       (SELECT a.id FROM agents a
        WHERE a.active=1 AND a.deleted=0 AND a.team_id IS NULL
        ORDER BY a.position ASC,a.id ASC LIMIT 1)
      )
    END
   ELSE
    CASE
     WHEN used<batch_size
      AND EXISTS(SELECT 1 FROM agents WHERE id=cursor_agent AND active=1 AND deleted=0 AND team_id=NEW.team_id)
     THEN cursor_agent
     ELSE COALESCE(
      (SELECT a.id FROM agents a
       WHERE a.active=1 AND a.deleted=0 AND a.team_id=NEW.team_id
        AND (a.position>COALESCE((SELECT position FROM agents WHERE id=cursor_agent AND team_id=NEW.team_id),-1)
         OR (a.position=(SELECT position FROM agents WHERE id=cursor_agent AND team_id=NEW.team_id) AND a.id>cursor_agent))
       ORDER BY a.position ASC,a.id ASC LIMIT 1),
      (SELECT a.id FROM agents a
       WHERE a.active=1 AND a.deleted=0 AND a.team_id=NEW.team_id
       ORDER BY a.position ASC,a.id ASC LIMIT 1)
     )
    END
  END,
  used=CASE
   WHEN sync_mode IN ('general_same','general_reverse')
    AND used<batch_size
    AND EXISTS(SELECT 1 FROM agents WHERE id=cursor_agent AND active=1 AND deleted=0 AND team_id IS NULL)
   THEN used
   WHEN sync_mode='independent'
    AND used<batch_size
    AND EXISTS(SELECT 1 FROM agents WHERE id=cursor_agent AND active=1 AND deleted=0 AND team_id=NEW.team_id)
   THEN used
   ELSE 0
  END
 WHERE id=NEW.team_id
  AND NEW.team_id IS NOT NULL
  AND NOT EXISTS(
   SELECT 1 FROM visitors v JOIN agents a ON a.id=v.agent_id
   WHERE v.id=NEW.visitor_id AND a.active=1 AND a.deleted=0
    AND CASE
     WHEN (SELECT t.sync_mode FROM teams t WHERE t.id=NEW.team_id) IN ('general_same','general_reverse') THEN a.team_id IS NULL
     ELSE a.team_id=NEW.team_id
    END
  );

 UPDATE visitors SET
  agent_id=CASE
   WHEN NEW.team_id IS NULL THEN (SELECT cursor_agent FROM settings WHERE id=1)
   ELSE (SELECT cursor_agent FROM teams WHERE id=NEW.team_id)
  END,
  route_token=NEW.id
 WHERE id=NEW.visitor_id
  AND NOT EXISTS(
   SELECT 1 FROM agents a
   WHERE a.id=visitors.agent_id AND a.active=1 AND a.deleted=0
    AND (
     (NEW.team_id IS NULL AND a.team_id IS NULL)
     OR (NEW.team_id IS NOT NULL AND CASE
      WHEN (SELECT sync_mode FROM teams WHERE id=NEW.team_id) IN ('general_same','general_reverse') THEN a.team_id IS NULL
      ELSE a.team_id=NEW.team_id
     END)
    )
  );

 INSERT INTO deliveries(id,visitor_id,agent_id,created_at,first_delivery)
 SELECT NEW.id,id,agent_id,NEW.at,NOT EXISTS(SELECT 1 FROM deliveries WHERE visitor_id=NEW.visitor_id)
 FROM visitors WHERE id=NEW.visitor_id AND route_token=NEW.id;

 UPDATE settings SET used=used+1
 WHERE id=1 AND NEW.team_id IS NULL
  AND EXISTS(SELECT 1 FROM visitors WHERE id=NEW.visitor_id AND route_token=NEW.id);

 UPDATE teams SET used=used+1
 WHERE id=NEW.team_id AND NEW.team_id IS NOT NULL
  AND EXISTS(SELECT 1 FROM visitors WHERE id=NEW.visitor_id AND route_token=NEW.id);
END`;

async function ensureSchema(db) {
  let hasTeams = false;
  let hasCatchupTable = false;
  let hasAgentTeamCol = false;
  let hasReqTeamCol = false;
  let hasSyncModeCol = false;
  let triggersReady = false;
  let phoneIdxReady = false;
  let deliveriesIdxReady = false;
  let deliveriesCreatedAgentIdxReady = false;
  let deliveriesCopiedIdxReady = false;
  let hasVisitorLeadCols = false;
  let hasDeliveryLeadCols = false;
  let hasDefaultTeamsSeededCol = false;
  let defaultTeamsSeededDone = false;

  try {
    hasTeams = !!(await db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='teams'",
      )
      .first());

    hasCatchupTable = !!(await db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_catchup'",
      )
      .first());

    deliveriesIdxReady = !!(await db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='index' AND name='deliveries_agent_date'",
      )
      .first());

    deliveriesCreatedAgentIdxReady = !!(await db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='index' AND name='deliveries_created_agent'",
      )
      .first());

    deliveriesCopiedIdxReady = !!(await db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='index' AND name='deliveries_copied_at'",
      )
      .first());

    const visitorCols = await db.prepare("PRAGMA table_info(visitors)").all();
    const visitorColNames = new Set((visitorCols.results || []).map((c) => c.name));
    hasVisitorLeadCols =
      visitorColNames.has("client_name") &&
      visitorColNames.has("client_phone") &&
      visitorColNames.has("team_id") &&
      visitorColNames.has("route_source") &&
      visitorColNames.has("client_profile") &&
      visitorColNames.has("sim_amount") &&
      visitorColNames.has("sim_term") &&
      visitorColNames.has("sim_installment");

    const deliveryCols = await db.prepare("PRAGMA table_info(deliveries)").all();
    const deliveryColNames = new Set((deliveryCols.results || []).map((c) => c.name));
    hasDeliveryLeadCols =
      deliveryColNames.has("client_name") &&
      deliveryColNames.has("client_phone") &&
      deliveryColNames.has("team_id") &&
      deliveryColNames.has("route_source") &&
      deliveryColNames.has("client_profile") &&
      deliveryColNames.has("sim_amount") &&
      deliveryColNames.has("sim_term") &&
      deliveryColNames.has("sim_installment") &&
      deliveryColNames.has("copied_at");

    if (hasTeams) {
      const teamCols = await db.prepare("PRAGMA table_info(teams)").all();
      hasSyncModeCol = (teamCols.results || []).some(
        (c) => c.name === "sync_mode",
      );

      const agentCols = await db.prepare("PRAGMA table_info(agents)").all();
      hasAgentTeamCol = (agentCols.results || []).some(
        (c) => c.name === "team_id",
      );

      const reqCols = await db
        .prepare("PRAGMA table_info(route_requests)")
        .all();
      hasReqTeamCol = (reqCols.results || []).some((c) => c.name === "team_id");

      const tr = await db
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name IN ('route_available','route_assign')",
        )
        .all();
      const rows = tr.results || [];
      const availRow = rows.find((r) => r.name === "route_available");
      const assignRow = rows.find((r) => r.name === "route_assign");
      triggersReady =
        !!availRow &&
        !!assignRow &&
        String(availRow.sql || "").includes("team_id") &&
        String(availRow.sql || "").includes("sync_mode") &&
        String(assignRow.sql || "").includes("team_id") &&
        String(assignRow.sql || "").includes("sync_mode") &&
        !String(assignRow.sql || "").includes("agent_catchup") &&
        !String(assignRow.sql || "").includes("!=(SELECT COUNT(*)");

      const phoneIdx = await db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type='index' AND name='agents_phone'",
        )
        .first();
      phoneIdxReady =
        !!phoneIdx && String(phoneIdx.sql || "").includes("team_id");
    }

    const settingsCols = await db.prepare("PRAGMA table_info(settings)").all();
    hasDefaultTeamsSeededCol = (settingsCols.results || []).some(
      (c) => c.name === "default_teams_seeded",
    );
    if (hasDefaultTeamsSeededCol) {
      const seededRow = await db
        .prepare("SELECT default_teams_seeded FROM settings WHERE id=1")
        .first();
      defaultTeamsSeededDone = Number(seededRow?.default_teams_seeded || 0) === 1;
    }
  } catch {
    return;
  }

  if (
    hasTeams &&
    hasSyncModeCol &&
    hasAgentTeamCol &&
    hasReqTeamCol &&
    triggersReady &&
    phoneIdxReady &&
    deliveriesIdxReady &&
    deliveriesCreatedAgentIdxReady &&
    deliveriesCopiedIdxReady &&
    hasVisitorLeadCols &&
    hasDeliveryLeadCols &&
    hasDefaultTeamsSeededCol &&
    defaultTeamsSeededDone
  )
    return;

  if (!hasTeams) {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS teams (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL,
          name TEXT NOT NULL,
          batch_size INTEGER NOT NULL DEFAULT 1 CHECK(batch_size BETWEEN 1 AND 1000),
          cursor_agent TEXT,
          used INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
          deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)),
          sync_mode TEXT NOT NULL DEFAULT 'independent' CHECK(sync_mode IN ('independent','general_same','general_reverse')),
          created_at INTEGER NOT NULL DEFAULT 0
        )`,
      )
      .run();
  } else if (!hasSyncModeCol) {
    try {
      await db
        .prepare(
          "ALTER TABLE teams ADD COLUMN sync_mode TEXT NOT NULL DEFAULT 'independent' CHECK(sync_mode IN ('independent','general_same','general_reverse'))",
        )
        .run();
      await db
        .prepare(
          "UPDATE teams SET sync_mode='general_reverse', cursor_agent=NULL, used=0 WHERE lower(slug)='equipe3' AND deleted=0",
        )
        .run();
    } catch {}
  }

  await db
    .prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS teams_slug ON teams(lower(slug)) WHERE deleted=0",
    )
    .run();

  if (!hasAgentTeamCol) {
    try {
      await db
        .prepare(
          "ALTER TABLE agents ADD COLUMN team_id TEXT REFERENCES teams(id)",
        )
        .run();
    } catch {}
  }

  if (!phoneIdxReady) {
    await db.batch([
      db.prepare("DROP INDEX IF EXISTS agents_phone"),
      db.prepare(
        "CREATE UNIQUE INDEX IF NOT EXISTS agents_phone ON agents(phone, COALESCE(team_id, '')) WHERE deleted=0",
      ),
    ]);
  }

  await db
    .prepare(
      "CREATE INDEX IF NOT EXISTS agents_team ON agents(team_id, active, deleted, position)",
    )
    .run();

  if (!deliveriesIdxReady) {
    await db
      .prepare(
        "CREATE INDEX IF NOT EXISTS deliveries_agent_date ON deliveries(agent_id, created_at)",
      )
      .run();
  }

  if (!deliveriesCreatedAgentIdxReady) {
    await db
      .prepare(
        "CREATE INDEX IF NOT EXISTS deliveries_created_agent ON deliveries(created_at DESC, agent_id)",
      )
      .run();
  }

  if (!hasVisitorLeadCols) {
    for (const stmt of [
      "ALTER TABLE visitors ADD COLUMN client_name TEXT",
      "ALTER TABLE visitors ADD COLUMN client_phone TEXT",
      "ALTER TABLE visitors ADD COLUMN team_id TEXT",
      "ALTER TABLE visitors ADD COLUMN route_source TEXT",
      "ALTER TABLE visitors ADD COLUMN client_profile TEXT",
      "ALTER TABLE visitors ADD COLUMN sim_amount REAL",
      "ALTER TABLE visitors ADD COLUMN sim_term INTEGER",
      "ALTER TABLE visitors ADD COLUMN sim_installment REAL",
    ]) {
      try {
        await db.prepare(stmt).run();
      } catch {}
    }
  }

  if (!hasDeliveryLeadCols) {
    for (const stmt of [
      "ALTER TABLE deliveries ADD COLUMN client_name TEXT",
      "ALTER TABLE deliveries ADD COLUMN client_phone TEXT",
      "ALTER TABLE deliveries ADD COLUMN team_id TEXT",
      "ALTER TABLE deliveries ADD COLUMN route_source TEXT",
      "ALTER TABLE deliveries ADD COLUMN client_profile TEXT",
      "ALTER TABLE deliveries ADD COLUMN sim_amount REAL",
      "ALTER TABLE deliveries ADD COLUMN sim_term INTEGER",
      "ALTER TABLE deliveries ADD COLUMN sim_installment REAL",
      "ALTER TABLE deliveries ADD COLUMN copied_at INTEGER",
    ]) {
      try {
        await db.prepare(stmt).run();
      } catch {}
    }
  }

  if (!deliveriesCopiedIdxReady) {
    await db
      .prepare(
        "CREATE INDEX IF NOT EXISTS deliveries_copied_at ON deliveries(copied_at, created_at DESC)",
      )
      .run();
  }

  if (!hasReqTeamCol) {
    try {
      await db
        .prepare("ALTER TABLE route_requests ADD COLUMN team_id TEXT")
        .run();
    } catch {}
  }

  if (!triggersReady) {
    const upgradeStmts = [
      db.prepare("DROP TRIGGER IF EXISTS route_available"),
      db.prepare("DROP TRIGGER IF EXISTS route_assign"),
      db.prepare(ROUTE_AVAILABLE_TRIGGER_SQL),
      db.prepare(ROUTE_ASSIGN_TRIGGER_SQL),
    ];
    if (hasCatchupTable) {
      upgradeStmts.push(db.prepare("DELETE FROM agent_catchup"));
    }
    await db.batch(upgradeStmts);
  }

  if (!hasDefaultTeamsSeededCol) {
    try {
      await db
        .prepare(
          "ALTER TABLE settings ADD COLUMN default_teams_seeded INTEGER NOT NULL DEFAULT 0",
        )
        .run();
    } catch {}
  }

  if (!defaultTeamsSeededDone) {
    const seedStmts = [];
    for (let n = 1; n <= 10; n++) {
      const hex = n === 1 ? "11" : String(n).padStart(2, "0");
      const id = `11111111-1111-1111-1111-1111111111${hex}`;
      const slug = `equipe${n}`;
      const name = `Equipe ${n}`;
      seedStmts.push(
        db
          .prepare(
            "INSERT INTO teams (id, slug, name, batch_size, active, deleted, sync_mode, created_at) SELECT ?, ?, ?, 1, 1, 0, 'independent', ? WHERE NOT EXISTS (SELECT 1 FROM teams WHERE lower(slug)=lower(?) AND deleted=0) AND NOT EXISTS (SELECT 1 FROM teams WHERE id=?)",
          )
          .bind(id, slug, name, n, slug, id),
      );
    }
    seedStmts.push(
      db.prepare("UPDATE settings SET default_teams_seeded=1 WHERE id=1"),
    );
    await db.batch(seedStmts);
  }
}

async function hash(s) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    ),
  ]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
async function equal(a, b) {
  const x = await hash(a),
    y = await hash(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}
const ADMIN_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

function cookie(request) {
  return request.headers
    .get("Cookie")
    ?.match(/(?:^|;\s*)oncred_visitor=([0-9a-f-]{36})(?:;|$)/i)?.[1];
}
function adminCookieToken(request) {
  return request.headers
    .get("Cookie")
    ?.match(/(?:^|;\s*)oncred_admin=([0-9a-f-]{36,100})(?:;|$)/i)?.[1];
}
function visitorCookie(request, id) {
  const domain = ""; // Host-only cookie: isolated from SANTS and other Pages projects.
  return `oncred_visitor=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${domain}${new URL(request.url).protocol === "https:" ? "; Secure" : ""}`;
}
function adminCookie(request, token, maxAge = ADMIN_SESSION_TTL_SECONDS) {
  const isHttps = new URL(request.url).protocol === "https:";
  const flags = isHttps
    ? "; HttpOnly; Secure; SameSite=None; Partitioned"
    : "; HttpOnly; SameSite=Lax";
  return `oncred_admin=${token}; Path=/api/admin; Max-Age=${maxAge}${flags}`;
}

export function computeQueuePreview({
  pool,
  batchSize,
  cursorAgentId,
  used,
  reverse = false,
  allAgentsInScope = [],
  todayCounts = new Map(),
}) {
  const cleanBatch = Math.max(1, Number(batchSize) || 1);
  const cleanUsed = Math.max(0, Number(used) || 0);
  const sortedPool = [...pool].sort((a, b) =>
    reverse
      ? (b.position - a.position) || String(b.id).localeCompare(String(a.id))
      : (a.position - b.position) || String(a.id).localeCompare(String(b.id)),
  );
  if (sortedPool.length === 0) {
    return {
      activeCount: 0,
      batchSize: cleanBatch,
      maxToday: 0,
      receivingNow: null,
      nextUp: null,
    };
  }

  let initialMaxToday = 0;
  for (const a of sortedPool) {
    const c = Number(todayCounts.get(a.id) || 0);
    if (c > initialMaxToday) initialMaxToday = c;
  }

  const poolById = new Map(sortedPool.map((a) => [a.id, a]));
  const scopeById = new Map();
  for (const a of allAgentsInScope) scopeById.set(a.id, a);
  for (const a of sortedPool) scopeById.set(a.id, a);

  const nextAfter = (refId) => {
    const cursorRef = refId ? scopeById.get(refId) : undefined;
    if (cursorRef) {
      const after = sortedPool.find((a) =>
        reverse
          ? a.position < cursorRef.position ||
            (a.position === cursorRef.position &&
              String(a.id) < String(cursorRef.id))
          : a.position > cursorRef.position ||
            (a.position === cursorRef.position &&
              String(a.id) > String(cursorRef.id)),
      );
      if (after) return after;
    }
    return sortedPool[0];
  };

  const activeCursor = cursorAgentId ? poolById.get(cursorAgentId) : undefined;
  let firstAgent;
  let usedInBatch;
  let remainingToSwitch;

  if (cleanUsed < cleanBatch && activeCursor) {
    firstAgent = activeCursor;
    usedInBatch = cleanUsed;
    remainingToSwitch = sortedPool.length > 1 ? cleanBatch - cleanUsed : null;
  } else {
    firstAgent = nextAfter(cursorAgentId);
    usedInBatch = 0;
    remainingToSwitch = sortedPool.length > 1 ? cleanBatch : null;
  }

  const nextAgent = sortedPool.length > 1 ? nextAfter(firstAgent.id) : null;

  return {
    activeCount: sortedPool.length,
    batchSize: cleanBatch,
    maxToday: initialMaxToday,
    receivingNow: {
      id: firstAgent.id,
      name: firstAgent.name,
      phone: firstAgent.phone,
      todayCount: Number(todayCounts.get(firstAgent.id) || 0),
      usedInBatch,
      batchSize: cleanBatch,
      remainingToSwitch,
      equalizing: false,
      missingToEqualize: 0,
    },
    nextUp: nextAgent
      ? {
          id: nextAgent.id,
          name: nextAgent.name,
          todayCount: Number(todayCounts.get(nextAgent.id) || 0),
          equalizing: false,
          missingToEqualize: 0,
        }
      : null,
  };
}
async function body(request, maxBytes = 8192) {
  if (!request.headers.get("Content-Type")?.startsWith("application/json"))
    fail("Formato inválido.", 415);
  const text = await request.text();
  if (text.length > maxBytes) fail("Solicitação muito grande.", 413);
  try {
    return JSON.parse(text);
  } catch {
    fail("Dados inválidos.");
  }
}
export function normalizePhone(input) {
  let n = String(input || "").replace(/\D/g, "");
  n = n.replace(/^0+/, "");
  if (n.startsWith("55") && (n.length === 12 || n.length === 13)) {
    // Já possui o DDI 55 com 10 ou 11 dígitos nacionais
  } else if (n.length === 10 || n.length === 11) {
    // DDD (2 dígitos) + número com 8 ou 9 dígitos
    n = "55" + n;
  }
  if (!/^55[1-9][0-9]\d{8,9}$/.test(n))
    fail("Informe um telefone brasileiro válido com DDD.");
  return n;
}
export function normalizeClientName(input) {
  const cleaned = String(input || "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 2 || cleaned.length > 80) {
    fail("Informe seu nome completo (mínimo 2 caracteres).");
  }
  return cleaned;
}
export function normalizeClientPhone(input) {
  const n = normalizePhone(input);
  if (/^(\d)\1+$/.test(n.slice(2)) || /^(\d)\1+$/.test(n.slice(4))) {
    fail("Informe um número de WhatsApp brasileiro válido com DDD.");
  }
  return n;
}
export function normalizeClientProfile(input) {
  if (input === undefined || input === null || String(input).trim() === "") {
    return null;
  }
  const p = String(input).trim().toUpperCase();
  if (p !== "PF" && p !== "PJ") {
    fail("Perfil da simulação inválido.");
  }
  return p;
}
export function normalizeSimAmount(input) {
  if (input === undefined || input === null || input === "") return null;
  const n = Number(input);
  if (!Number.isFinite(n) || n < 100 || n > 10000000) {
    fail("Valor da simulação inválido.");
  }
  return Math.round(n * 100) / 100;
}
export function normalizeSimTerm(input) {
  if (input === undefined || input === null || input === "") return null;
  const n = Number(input);
  if (!Number.isInteger(n) || n < 1 || n > 480) {
    fail("Prazo da simulação inválido.");
  }
  return n;
}
export function normalizeSimInstallment(input) {
  if (input === undefined || input === null || input === "") return null;
  const n = Number(input);
  if (!Number.isFinite(n) || n <= 0 || n > 10000000) {
    fail("Valor da parcela inválido.");
  }
  return Math.round(n * 100) / 100;
}
function spDayKey(ts = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(ts);
}
export function rangeStart(days, now = Date.now()) {
  // Local calendar days in São Paulo; the IANA zone handles offset changes.
  const day = spDayKey(now);
  const midnight = new Date(`${day}T00:00:00-03:00`).getTime();
  return midnight - (days - 1) * 86400000;
}
function isValidIsoDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() + 1 === m &&
    dt.getUTCDate() === d
  );
}
function resolvePeriodWindow(period, startDateStr, endDateStr, now = Date.now()) {
  const todayStart = rangeStart(1, now);
  const yesterdayStart = todayStart - 86400000;
  const todayKey = spDayKey(now);
  if (period === "today") {
    return { key: "today", start: todayStart, end: now + 1, startDate: todayKey, endDate: todayKey };
  }
  if (period === "yesterday") {
    const yKey = spDayKey(yesterdayStart + 43200000);
    return { key: "yesterday", start: yesterdayStart, end: todayStart, startDate: yKey, endDate: yKey };
  }
  if (period === "7" || period === "15" || period === "30") {
    const days = Number(period);
    const s = rangeStart(days, now);
    return { key: period, start: s, end: now + 1, startDate: spDayKey(s + 43200000), endDate: todayKey };
  }
  if (period === "total") {
    return { key: "total", start: 0, end: now + 1, startDate: null, endDate: todayKey };
  }
  if (period === "custom") {
    const sStr = String(startDateStr || "").trim();
    const eStr = String(endDateStr || "").trim();
    if (!isValidIsoDate(sStr) || !isValidIsoDate(eStr)) {
      fail("Informe datas inicial e final válidas para o período personalizado.");
    }
    if (sStr > eStr) {
      fail("A data inicial não pode ser maior que a data final.");
    }
    const startMs = new Date(`${sStr}T00:00:00-03:00`).getTime();
    const endMs = new Date(`${eStr}T00:00:00-03:00`).getTime() + 86400000;
    return { key: "custom", start: startMs, end: endMs, startDate: sStr, endDate: eStr };
  }
  fail("Período inválido.");
}
async function handle({ request, env, params }) {
  const url = new URL(request.url),
    path = url.pathname.replace(/\/$/, "");
  if (!env.DB)
    fail(
      "Atendimento ainda não configurado. Tente novamente em instantes.",
      503,
    );
  const db = env.DB.withSession ? env.DB.withSession("first-primary") : env.DB;
  const sql = (s, ...args) => db.prepare(s).bind(...args);
  if (request.method !== "GET") {
    if (request.headers.get("Origin") !== url.origin)
      fail("Origem não autorizada.", 403);
    if (request.headers.get("Sec-Fetch-Site") === "cross-site")
      fail("Origem não autorizada.", 403);
  }
  if (path === "/api/visitor" && request.method === "GET") {
    const id = cookie(request) || uuid();
    return json({ ready: true }, 200, {
      "Set-Cookie": visitorCookie(request, id),
      Vary: "Cookie",
    });
  }
  if (path === "/api/team" && request.method === "GET") {
    await ensureSchema(db);
    const slug = String(url.searchParams.get("slug") || "").trim();
    if (!slug) fail("Equipe não informada.", 400);
    const team = await sql(
      `SELECT id, slug, name, active, deleted, sync_mode FROM teams
       WHERE (id=? OR lower(slug)=lower(?))
       ORDER BY deleted ASC, (CASE WHEN active=1 THEN 0 ELSE 1 END) LIMIT 1`,
      slug,
      slug,
    ).first();
    if (!team || team.deleted === 1) {
      return json(
        { exists: false, online: false, error: "Equipe não encontrada." },
        404,
      );
    }
    const syncMode = normalizeSyncMode(team.sync_mode);
    const isMirrored =
      syncMode === "general_same" || syncMode === "general_reverse";
    const countRow = isMirrored
      ? await sql(
          "SELECT COUNT(*) AS count FROM agents WHERE active=1 AND deleted=0 AND team_id IS NULL",
        ).first()
      : await sql(
          "SELECT COUNT(*) AS count FROM agents WHERE active=1 AND deleted=0 AND team_id=?",
          team.id,
        ).first();
    const agentCount = Number(countRow?.count || 0);
    const active = team.active === 1;
    return json({
      exists: true,
      active,
      online: active && agentCount > 0,
      slug: team.slug,
      name: team.name,
      syncMode,
      agentCount,
    });
  }
  if (path === "/api/route" && request.method === "POST") {
    await ensureSchema(db);
    const data = await body(request);
    if (!validID(cookie(request)))
      fail("Recarregue a página para iniciar o atendimento.", 409);
    if (data.handoffId !== undefined && !validID(data.handoffId))
      fail("Identificação do atendimento inválida.");

    const hasClientName =
      data.clientName !== undefined &&
      data.clientName !== null &&
      String(data.clientName).trim() !== "";
    const hasClientPhone =
      data.clientPhone !== undefined &&
      data.clientPhone !== null &&
      String(data.clientPhone).trim() !== "";
    if (data.clientName !== undefined && data.clientName !== null && !hasClientName) {
      fail("Informe seu nome completo (mínimo 2 caracteres).");
    }
    if (data.clientPhone !== undefined && data.clientPhone !== null && !hasClientPhone) {
      fail("Informe um número de WhatsApp brasileiro válido com DDD.");
    }
    const clientName = hasClientName ? normalizeClientName(data.clientName) : null;
    const clientPhone = hasClientPhone ? normalizeClientPhone(data.clientPhone) : null;
    const clientProfile = normalizeClientProfile(data.clientProfile);
    const simAmount = normalizeSimAmount(data.simAmount);
    const simTerm = normalizeSimTerm(data.simTerm);
    const simInstallment = normalizeSimInstallment(data.simInstallment);

    // Each simulation click gets a new key; retries/reloads keep that key.
    // Legacy clients keep cookie affinity until they load the current frontend.
    const id = data.handoffId || cookie(request);
    const req = uuid(),
      event = uuid(),
      now = Date.now();

    // 1. Rota direta para atendente específico (/atendimento1, /atendente1, número ou ID)
    const specificAgent = data.agent ? String(data.agent).trim() : null;
    if (specificAgent) {
      const ordinalMatch = specificAgent.match(
        /^(?:atendimento|atendente)?([1-9]\d*)$/i,
      );
      const pos = ordinalMatch ? parseInt(ordinalMatch[1], 10) : -1;
      const found = await sql(
        `SELECT id, name, phone, active, deleted FROM agents 
         WHERE (
           id=? 
           OR position=? 
           OR lower(name)=lower(?) 
           OR 'atendimento' || position = lower(?)
           OR 'atendente' || position = lower(?)
         )
         ORDER BY deleted ASC, (CASE WHEN active=1 THEN 0 ELSE 1 END), position LIMIT 1`,
        specificAgent,
        pos,
        specificAgent,
        specificAgent,
        specificAgent,
      ).first();

      if (!found || found.deleted === 1) {
        fail("Atendente não encontrado.", 404);
      }
      if (!found.active) {
        fail("Atendente temporariamente indisponível.", 409);
      }

      const batchResults = await db.batch([
        sql(
          `INSERT INTO visitors(id,event_id,agent_id,created_at,route_token,client_name,client_phone,team_id,route_source,client_profile,sim_amount,sim_term,sim_installment)
           VALUES(?,?,?,?,?,?,?,NULL,'direct',?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET
             agent_id=?,
             route_token=?,
             client_name=COALESCE(?,visitors.client_name),
             client_phone=COALESCE(?,visitors.client_phone),
             route_source=COALESCE(visitors.route_source,'direct'),
             client_profile=COALESCE(?,visitors.client_profile),
             sim_amount=COALESCE(?,visitors.sim_amount),
             sim_term=COALESCE(?,visitors.sim_term),
             sim_installment=COALESCE(?,visitors.sim_installment)`,
          id,
          event,
          found.id,
          now,
          req,
          clientName,
          clientPhone,
          clientProfile,
          simAmount,
          simTerm,
          simInstallment,
          found.id,
          req,
          clientName,
          clientPhone,
          clientProfile,
          simAmount,
          simTerm,
          simInstallment,
        ),
        sql("SELECT event_id FROM visitors WHERE id=?", id),
        sql(
          `INSERT INTO deliveries(id,visitor_id,agent_id,created_at,first_delivery,client_name,client_phone,team_id,route_source,client_profile,sim_amount,sim_term,sim_installment)
           VALUES(?,?,?,?, NOT EXISTS(SELECT 1 FROM deliveries WHERE visitor_id=?),?,?,NULL,'direct',?,?,?,?)`,
          req,
          id,
          found.id,
          now,
          id,
          clientName,
          clientPhone,
          clientProfile,
          simAmount,
          simTerm,
          simInstallment,
        ),
        sql(
          "UPDATE visitors SET pixel_claimed=1 WHERE id=? AND pixel_claimed=0 AND ?=1 RETURNING event_id",
          id,
          data.analytics === true ? 1 : 0,
        ),
      ]);
      const persistedEventId = batchResults[1].results[0]?.event_id || event;
      return json(
        {
          phone: found.phone,
          name: found.name,
          eventId: persistedEventId,
          trackContact: batchResults[3].results.length === 1,
          isDirect: true,
        },
        200,
        { Vary: "Cookie" },
      );
    }

    // 2. Rota por equipe (/equipe1 até /equipe10) ou Site Principal (team_id = NULL)
    const specificTeam = data.team ? String(data.team).trim() : null;
    let targetTeam = null;
    if (specificTeam) {
      targetTeam = await sql(
        `SELECT id, slug, name, active, deleted FROM teams
         WHERE (id=? OR lower(slug)=lower(?))
         ORDER BY deleted ASC, (CASE WHEN active=1 THEN 0 ELSE 1 END) LIMIT 1`,
        specificTeam,
        specificTeam,
      ).first();
      if (!targetTeam || targetTeam.deleted === 1) {
        fail("Equipe não encontrada.", 404);
      }
      if (!targetTeam.active) {
        fail("Equipe temporariamente indisponível.", 409);
      }
    }

    const resolvedTeamId = targetTeam ? targetTeam.id : null;
    const routeSource = targetTeam ? "team" : "general";

    let results;
    try {
      results = await db.batch([
        sql(
          "INSERT INTO route_requests(id,visitor_id,event_id,at,team_id) VALUES(?,?,?,?,?)",
          req,
          id,
          event,
          now,
          resolvedTeamId,
        ),
        sql(
          "SELECT v.event_id,a.phone,a.name FROM visitors v JOIN agents a ON a.id=v.agent_id WHERE v.id=?",
          id,
        ),
        sql("DELETE FROM route_requests WHERE id=?", req),
        sql(
          "UPDATE visitors SET pixel_claimed=1 WHERE id=? AND pixel_claimed=0 AND ?=1 RETURNING event_id",
          id,
          data.analytics === true ? 1 : 0,
        ),
        sql(
          `UPDATE visitors SET
             client_name=COALESCE(?,client_name),
             client_phone=COALESCE(?,client_phone),
             team_id=COALESCE(team_id,?),
             route_source=COALESCE(route_source,?),
             client_profile=COALESCE(?,client_profile),
             sim_amount=COALESCE(?,sim_amount),
             sim_term=COALESCE(?,sim_term),
             sim_installment=COALESCE(?,sim_installment)
           WHERE id=?`,
          clientName,
          clientPhone,
          resolvedTeamId,
          routeSource,
          clientProfile,
          simAmount,
          simTerm,
          simInstallment,
          id,
        ),
        sql(
          `UPDATE deliveries SET
             client_name=COALESCE(?,client_name),
             client_phone=COALESCE(?,client_phone),
             team_id=COALESCE(team_id,?),
             route_source=COALESCE(route_source,?),
             client_profile=COALESCE(?,client_profile),
             sim_amount=COALESCE(?,sim_amount),
             sim_term=COALESCE(?,sim_term),
             sim_installment=COALESCE(?,sim_installment)
           WHERE visitor_id=? AND (id=? OR client_phone IS NULL OR sim_amount IS NULL)`,
          clientName,
          clientPhone,
          resolvedTeamId,
          routeSource,
          clientProfile,
          simAmount,
          simTerm,
          simInstallment,
          id,
          req,
        ),
      ]);
    } catch (e) {
      if (String(e).includes("NO_AGENTS"))
        fail(
          targetTeam
            ? `Nenhum atendente disponível na equipe ${targetTeam.name} no momento. Tente novamente mais tarde.`
            : "Nenhum atendente disponível no momento. Tente novamente mais tarde.",
          503,
        );
      throw e;
    }
    const row = results[1].results[0];
    if (!row) fail("Não foi possível encaminhar. Tente novamente.", 503);
    return json(
      {
        phone: row.phone,
        name: row.name,
        ...(targetTeam ? { teamName: targetTeam.name, isTeam: true } : {}),
        eventId: row.event_id,
        trackContact: results[3].results.length === 1,
      },
      200,
      { Vary: "Cookie" },
    );
  }
  if (path === "/api/login" && request.method === "POST") {
    if (!env.ADMIN_PASSWORD)
      fail("A senha do painel ainda não foi configurada no servidor.", 503);
    const data = await body(request),
      now = Date.now();
    // CF-Connecting-IP is supplied by Cloudflare, never stored as raw IP.
    const key = await hash(
      "login:" + (request.headers.get("CF-Connecting-IP") || "local"),
    );
    const result = await sql(
      `INSERT INTO login_limits(key,attempts,expires) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN expires<? THEN 1 ELSE attempts+1 END, expires=CASE WHEN expires<? THEN ? ELSE expires END RETURNING attempts`,
      key,
      now + 900000,
      now,
      now,
      now + 900000,
    ).first();
    if (result.attempts > 10)
      fail("Muitas tentativas. Aguarde 15 minutos.", 429);
    if (
      typeof data.password !== "string" ||
      data.password.length > 128 ||
      !(await equal(data.password, env.ADMIN_PASSWORD))
    )
      fail("Senha incorreta.", 401);
    const token = uuid() + uuid();
    const expires = now + ADMIN_SESSION_TTL_MS;
    await db.batch([
      sql(
        "INSERT INTO sessions(token_hash,expires) VALUES(?,?)",
        await hash(token),
        expires,
      ),
      sql("DELETE FROM sessions WHERE expires<?", now),
      sql("DELETE FROM login_limits WHERE expires<?", now),
    ]);
    return json({ token, expires }, 200, {
      "Set-Cookie": adminCookie(request, token),
      Vary: "Cookie",
    });
  }
  if (path.startsWith("/api/admin/")) {
    await ensureSchema(db);
    if (request.headers.get("Sec-Fetch-Site") === "cross-site")
      fail("Origem não autorizada.", 403);
    const bearerToken = request.headers.get("Authorization")?.replace(/^Bearer /, "");
    const cookieToken = adminCookieToken(request);
    const token = bearerToken || cookieToken;
    if (!token || token.length > 100) fail("Entre novamente no painel.", 401);
    const tokenHash = await hash(token);
    const now = Date.now();
    const sessionRow = await sql(
      "SELECT expires FROM sessions WHERE token_hash=? AND expires>?",
      tokenHash,
      now,
    ).first();
    if (!sessionRow) fail("Sessão expirada. Entre novamente.", 401);

    let slideCookieHeaders = {};
    if (sessionRow.expires - now < ADMIN_SESSION_TTL_MS / 2) {
      await sql(
        "UPDATE sessions SET expires=? WHERE token_hash=?",
        now + ADMIN_SESSION_TTL_MS,
        tokenHash,
      ).run();
      if (cookieToken) {
        slideCookieHeaders = {
          "Set-Cookie": adminCookie(request, token),
          Vary: "Cookie",
        };
      }
    }

    if (path === "/api/admin/logout" && request.method === "POST") {
      await sql("DELETE FROM sessions WHERE token_hash=?", tokenHash).run();
      return json({ ok: true }, 200, {
        "Set-Cookie": adminCookie(request, "", 0),
        Vary: "Cookie",
      });
    }
    if (path === "/api/admin/clear-history" && request.method === "POST") {
      await db.batch([
        sql("DELETE FROM deliveries"),
        sql("DELETE FROM visitors"),
        sql("DELETE FROM route_requests"),
        sql("UPDATE settings SET cursor_agent=NULL, used=0 WHERE id=1"),
        sql("UPDATE teams SET cursor_agent=NULL, used=0"),
      ]);
      return json({ ok: true, message: "Histórico zerado com sucesso." });
    }
    if (path === "/api/admin/config" && request.method === "GET") {
      const res = await db.batch([
        sql("SELECT batch_size FROM settings WHERE id=1"),
        sql("SELECT * FROM agents WHERE deleted=0 ORDER BY position,id"),
        sql(
          "SELECT id,slug,name,batch_size,active,sync_mode,created_at FROM teams WHERE deleted=0 ORDER BY created_at,lower(name)",
        ),
      ]);
      return json(
        {
          batchSize: res[0].results[0]?.batch_size ?? 1,
          agents: res[1].results,
          teams: res[2].results,
        },
        200,
        slideCookieHeaders,
      );
    }
    if (path === "/api/admin/config" && request.method === "PUT") {
      const data = await body(request);
      if (
        !Number.isInteger(data.batchSize) ||
        data.batchSize < 1 ||
        data.batchSize > 1000
      )
        fail("O lote deve ser de 1 a 1000.");
      await sql(
        "UPDATE settings SET batch_size=? WHERE id=1",
        data.batchSize,
      ).run();
      return json({ ok: true });
    }
    if (path === "/api/admin/save" && request.method === "POST") {
      const data = await body(request, 262144);
      const batchSize = Number(data.batchSize);
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000)
        fail("O lote do Site Principal deve ser de 1 a 1000.");
      if (!Array.isArray(data.teams) || !Array.isArray(data.agents))
        fail("Dados de salvamento inválidos.");

      const existingRes = await db.batch([
        sql("SELECT id, sync_mode, cursor_agent, batch_size FROM teams WHERE deleted=0"),
        sql("SELECT id, position, team_id, active FROM agents WHERE deleted=0 ORDER BY position, id"),
        sql("SELECT COALESCE(MAX(position),0) AS max_pos FROM agents"),
        sql("SELECT cursor_agent, batch_size FROM settings WHERE id=1"),
      ]);
      const existingTeamMap = new Map(
        (existingRes[0].results || []).map((r) => [r.id, r]),
      );
      const existingTeamIds = new Set(existingTeamMap.keys());
      const existingAgentMap = new Map(
        (existingRes[1].results || []).map((r) => [r.id, r]),
      );
      let nextPos = Number(existingRes[2].results?.[0]?.max_pos || 0);
      const existingSettingsCursor = existingRes[3].results?.[0]?.cursor_agent || null;

      const buildScopeRows = (rows) => {
        const map = new Map();
        const sorted = [...rows].sort(
          (a, b) => (a.position - b.position) || String(a.id).localeCompare(String(b.id)),
        );
        for (const r of sorted) {
          const key = r.team_id || "__general__";
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(r.id);
        }
        return map;
      };
      const beforeScopeRows = buildScopeRows(existingRes[1].results || []);

      const teamIdMap = new Map();
      const seenSlugs = new Set();
      const normalizedTeams = [];

      for (const rawTeam of data.teams) {
        if (!rawTeam || rawTeam.deleted) continue;
        const tName = String(rawTeam.name || "").trim();
        if (!tName || tName.length > 80)
          fail("Todas as equipes precisam ter um nome de até 80 caracteres.");
        const slug = normalizeTeamSlug(rawTeam.slug || tName);
        if (seenSlugs.has(slug.toLowerCase()))
          fail(`URL duplicada entre equipes: /${slug}`, 409);
        seenSlugs.add(slug.toLowerCase());
        const tBatch =
          rawTeam.batch_size === undefined ? 1 : Number(rawTeam.batch_size);
        if (!Number.isInteger(tBatch) || tBatch < 1 || tBatch > 1000)
          fail(`O lote da equipe "${tName}" deve ser de 1 a 1000.`);
        const rawId = String(rawTeam.id || "");
        const isExisting = validID(rawId) && existingTeamIds.has(rawId);
        const resolvedId = isExisting ? rawId : uuid();
        if (rawId) teamIdMap.set(rawId, resolvedId);
        teamIdMap.set(resolvedId, resolvedId);

        const syncMode = normalizeSyncMode(rawTeam.sync_mode);

        normalizedTeams.push({
          id: resolvedId,
          isExisting,
          slug,
          name: tName,
          batch_size: tBatch,
          active: rawTeam.active === false || rawTeam.active === 0 ? 0 : 1,
          sync_mode: syncMode,
        });
      }

      const validTeamIds = new Set(normalizedTeams.map((t) => t.id));
      const seenPhoneInScope = new Set();
      const usedPositions = new Set();
      const normalizedAgents = [];

      for (const rawAgent of data.agents) {
        if (!rawAgent || rawAgent.deleted) continue;
        const aName = String(rawAgent.name || "").trim();
        if (!aName || aName.length > 80)
          fail("Todos os atendentes precisam ter um nome de até 80 caracteres.");
        const phone = normalizePhone(rawAgent.phone);

        let resolvedTeamId = null;
        if (rawAgent.team_id) {
          const mapped = teamIdMap.get(String(rawAgent.team_id)) || String(rawAgent.team_id);
          if (!validTeamIds.has(mapped))
            fail(`Equipe de destino inválida para ${aName}.`);
          resolvedTeamId = mapped;
        }

        const phoneScopeKey = `${resolvedTeamId || "__general__"}:${phone}`;
        if (seenPhoneInScope.has(phoneScopeKey))
          fail(`Telefone duplicado dentro da mesma equipe: ${phone}`, 409);
        seenPhoneInScope.add(phoneScopeKey);

        const rawId = String(rawAgent.id || "");
        const isExisting = validID(rawId) && existingAgentMap.has(rawId);
        const resolvedId = isExisting ? rawId : uuid();

        const reqPosNum = Number(rawAgent.position);
        let position =
          rawAgent.position !== undefined &&
          Number.isInteger(reqPosNum) &&
          reqPosNum >= 1 &&
          reqPosNum <= 1000000
            ? reqPosNum
            : isExisting
            ? existingAgentMap.get(rawId).position
            : ++nextPos;

        while (usedPositions.has(position)) {
          position = ++nextPos;
        }
        usedPositions.add(position);
        if (position > nextPos) nextPos = position;

        normalizedAgents.push({
          id: resolvedId,
          isExisting,
          name: aName,
          phone,
          position,
          active: rawAgent.active === false || rawAgent.active === 0 ? 0 : 1,
          team_id: resolvedTeamId,
        });
      }

      const afterScopeRows = buildScopeRows(normalizedAgents);
      const resolveCursorAfterSave = (
        scopeKey,
        currentCursor,
        targetBatchSize,
        { forceReset = false, reverse = false } = {},
      ) => {
        if (forceReset || !currentCursor) {
          return { change: forceReset && !!currentCursor, cursorAgent: null, used: 0 };
        }
        const prevIds = beforeScopeRows.get(scopeKey) || [];
        const nextIds = afterScopeRows.get(scopeKey) || [];
        const nextSet = new Set(nextIds);
        if (nextSet.has(currentCursor)) {
          return { change: false, cursorAgent: currentCursor, used: null };
        }
        const idx = prevIds.indexOf(currentCursor);
        if (idx !== -1) {
          if (reverse) {
            for (let i = idx + 1; i < prevIds.length; i++) {
              if (nextSet.has(prevIds[i])) {
                return { change: true, cursorAgent: prevIds[i], used: targetBatchSize };
              }
            }
          } else {
            for (let i = idx - 1; i >= 0; i--) {
              if (nextSet.has(prevIds[i])) {
                return { change: true, cursorAgent: prevIds[i], used: targetBatchSize };
              }
            }
          }
        }
        return { change: true, cursorAgent: null, used: 0 };
      };
      const generalCursorResolution = resolveCursorAfterSave(
        "__general__",
        existingSettingsCursor,
        batchSize,
      );

      const keptTeamIds = new Set(normalizedTeams.filter((t) => t.isExisting).map((t) => t.id));
      const keptAgentIds = new Set(normalizedAgents.filter((a) => a.isExisting).map((a) => a.id));

      const stmts = [
        generalCursorResolution.change
          ? sql(
              "UPDATE settings SET batch_size=?, cursor_agent=?, used=? WHERE id=1",
              batchSize,
              generalCursorResolution.cursorAgent,
              generalCursorResolution.used,
            )
          : sql("UPDATE settings SET batch_size=? WHERE id=1", batchSize),
      ];

      // 1. Soft-delete agents removed from the board first so freed phones are immediately reusable
      for (const oldId of existingAgentMap.keys()) {
        if (!keptAgentIds.has(oldId)) {
          stmts.push(
            sql("UPDATE agents SET deleted=1,active=0,team_id=NULL WHERE id=?", oldId),
          );
        }
      }

      // 2. Soft-delete teams removed from the board (only moving non-deleted, non-colliding agents)
      for (const oldTeamId of existingTeamIds) {
        if (!keptTeamIds.has(oldTeamId)) {
          stmts.push(
            sql("UPDATE agents SET team_id=NULL WHERE team_id=? AND deleted=0", oldTeamId),
          );
          stmts.push(
            sql("UPDATE teams SET deleted=1,active=0 WHERE id=?", oldTeamId),
          );
        }
      }

      // 3. Upsert teams (preserve cursor when reordering/unpausing so round-robin never jumps back to #1)
      const now = Date.now();
      for (const t of normalizedTeams) {
        if (t.isExisting) {
          const prevTeamRow = existingTeamMap.get(t.id);
          const prevSync = normalizeSyncMode(prevTeamRow?.sync_mode);
          const isMirrored =
            t.sync_mode === "general_same" || t.sync_mode === "general_reverse";
          const teamCursorResolution = resolveCursorAfterSave(
            isMirrored ? "__general__" : t.id,
            prevTeamRow?.cursor_agent || null,
            t.batch_size,
            {
              forceReset: prevSync !== t.sync_mode,
              reverse: t.sync_mode === "general_reverse",
            },
          );
          stmts.push(
            teamCursorResolution.change
              ? sql(
                  "UPDATE teams SET name=?,slug=?,batch_size=?,active=?,sync_mode=?,cursor_agent=?,used=? WHERE id=? AND deleted=0",
                  t.name,
                  t.slug,
                  t.batch_size,
                  t.active,
                  t.sync_mode,
                  teamCursorResolution.cursorAgent,
                  teamCursorResolution.used,
                  t.id,
                )
              : sql(
                  "UPDATE teams SET name=?,slug=?,batch_size=?,active=?,sync_mode=? WHERE id=? AND deleted=0",
                  t.name,
                  t.slug,
                  t.batch_size,
                  t.active,
                  t.sync_mode,
                  t.id,
                ),
          );
        } else {
          stmts.push(
            sql(
              "INSERT INTO teams(id,slug,name,batch_size,active,sync_mode,deleted,created_at) VALUES(?,?,?,?,?,?,0,?)",
              t.id,
              t.slug,
              t.name,
              t.batch_size,
              t.active,
              t.sync_mode,
              now,
            ),
          );
        }
      }

      // 4. Temporarily clear phones of kept existing agents to allow phone swaps within the same save
      for (const a of normalizedAgents) {
        if (a.isExisting) {
          stmts.push(
            sql("UPDATE agents SET phone=? WHERE id=? AND deleted=0", "__swap__" + a.id, a.id),
          );
        }
      }

      // 5. Upsert all agents with final values
      for (const a of normalizedAgents) {
        if (a.isExisting) {
          stmts.push(
            sql(
              "UPDATE agents SET name=?,phone=?,active=?,position=?,team_id=? WHERE id=? AND deleted=0",
              a.name,
              a.phone,
              a.active,
              a.position,
              a.team_id,
              a.id,
            ),
          );
        } else {
          stmts.push(
            sql(
              "INSERT INTO agents(id,name,phone,position,active,deleted,team_id) VALUES(?,?,?,?,?,0,?)",
              a.id,
              a.name,
              a.phone,
              a.position,
              a.active,
              a.team_id,
            ),
          );
        }
      }

      await db.batch(stmts);

      const savedSnapshot = await db.batch([
        sql("SELECT batch_size FROM settings WHERE id=1"),
        sql("SELECT * FROM agents WHERE deleted=0 ORDER BY position,id"),
        sql(
          "SELECT id,slug,name,batch_size,active,sync_mode,created_at FROM teams WHERE deleted=0 ORDER BY created_at,lower(name)",
        ),
      ]);

      return json({
        ok: true,
        batchSize: savedSnapshot[0].results[0].batch_size,
        agents: savedSnapshot[1].results,
        teams: savedSnapshot[2].results,
      });
    }
    if (path === "/api/admin/teams" && request.method === "POST") {
      const data = await body(request);
      const teamName = String(data.name || "").trim();
      if (!teamName || teamName.length > 80)
        fail("Informe um nome de equipe de até 80 caracteres.");
      const slug = normalizeTeamSlug(data.slug || teamName);
      const batchSize =
        data.batchSize === undefined ? 1 : Number(data.batchSize);
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000)
        fail("O lote da equipe deve ser de 1 a 1000.");
      const syncMode = normalizeSyncMode(data.syncMode || data.sync_mode);
      const existing = await sql(
        "SELECT 1 FROM teams WHERE lower(slug)=lower(?) AND deleted=0",
        slug,
      ).first();
      if (existing) fail("Já existe uma equipe com essa URL.", 409);
      const teamId = uuid();
      await sql(
        "INSERT INTO teams(id,slug,name,batch_size,active,sync_mode,deleted,created_at) VALUES(?,?,?,?,1,?,0,?)",
        teamId,
        slug,
        teamName,
        batchSize,
        syncMode,
        Date.now(),
      ).run();
      return json({
        ok: true,
        team: { id: teamId, slug, name: teamName, batch_size: batchSize, active: 1, sync_mode: syncMode },
      });
    }
    if (
      path.startsWith("/api/admin/teams/") &&
      ["PUT", "DELETE"].includes(request.method)
    ) {
      const id = path.split("/").pop();
      if (!validID(id)) fail("Equipe inválida.");
      if (request.method === "DELETE") {
        await db.batch([
          sql(
            `UPDATE agents SET deleted=1,active=0,team_id=NULL
             WHERE team_id=? AND deleted=0
               AND EXISTS(SELECT 1 FROM agents g WHERE g.team_id IS NULL AND g.deleted=0 AND g.phone=agents.phone)`,
            id,
          ),
          sql("UPDATE agents SET team_id=NULL WHERE team_id=? AND deleted=0", id),
          sql("UPDATE teams SET deleted=1,active=0 WHERE id=?", id),
        ]);
        return json({ ok: true });
      }
      const data = await body(request);
      const teamName = String(data.name || "").trim();
      const slug = normalizeTeamSlug(data.slug || teamName);
      const batchSize = Number(data.batchSize);
      const syncMode = normalizeSyncMode(data.syncMode || data.sync_mode);
      if (
        !teamName ||
        teamName.length > 80 ||
        typeof data.active !== "boolean" ||
        !Number.isInteger(batchSize) ||
        batchSize < 1 ||
        batchSize > 1000
      )
        fail("Dados da equipe inválidos.");
      const conflict = await sql(
        "SELECT 1 FROM teams WHERE lower(slug)=lower(?) AND deleted=0 AND id!=?",
        slug,
        id,
      ).first();
      if (conflict) fail("Já existe outra equipe com essa URL.", 409);
      await sql(
        "UPDATE teams SET name=?,slug=?,batch_size=?,active=?,sync_mode=? WHERE id=? AND deleted=0",
        teamName,
        slug,
        batchSize,
        data.active ? 1 : 0,
        syncMode,
        id,
      ).run();
      return json({ ok: true });
    }
    if (path === "/api/admin/agents/move" && request.method === "POST") {
      const data = await body(request);
      if (!validID(data.agentId)) fail("Atendente inválido.");
      const prevAgent = await sql(
        "SELECT id, team_id, active FROM agents WHERE id=? AND deleted=0",
        data.agentId,
      ).first();
      if (!prevAgent) fail("Atendente não encontrado.", 404);
      let targetTeamId = null;
      if (data.teamId) {
        if (!validID(data.teamId)) fail("Equipe de destino inválida.");
        const foundTeam = await sql(
          "SELECT 1 FROM teams WHERE id=? AND deleted=0",
          data.teamId,
        ).first();
        if (!foundTeam) fail("Equipe de destino não encontrada.", 404);
        targetTeamId = data.teamId;
      }
      const resetStmts = [
        sql(
          "UPDATE agents SET team_id=? WHERE id=? AND deleted=0",
          targetTeamId,
          data.agentId,
        ),
      ];
      if ((prevAgent.team_id || null) !== targetTeamId) {
        if (!prevAgent.team_id) {
          resetStmts.push(
            sql("UPDATE settings SET cursor_agent=NULL, used=0 WHERE id=1 AND cursor_agent=?", data.agentId),
            sql("UPDATE teams SET cursor_agent=NULL, used=0 WHERE deleted=0 AND sync_mode IN ('general_same','general_reverse') AND cursor_agent=?", data.agentId),
          );
        } else {
          resetStmts.push(
            sql("UPDATE teams SET cursor_agent=NULL, used=0 WHERE id=? AND cursor_agent=?", prevAgent.team_id, data.agentId),
          );
        }
      }
      await db.batch(resetStmts);
      return json({ ok: true });
    }
    if (path === "/api/admin/agents" && request.method === "POST") {
      const data = await body(request),
        name = String(data.name || "").trim();
      if (!name || name.length > 80)
        fail("Informe um nome de até 80 caracteres.");
      const phone = normalizePhone(data.phone);
      let teamId = null;
      if (data.team_id) {
        if (!validID(data.team_id)) fail("Equipe inválida.");
        const foundTeam = await sql(
          "SELECT 1 FROM teams WHERE id=? AND deleted=0",
          data.team_id,
        ).first();
        if (!foundTeam) fail("Equipe não encontrada.", 404);
        teamId = data.team_id;
      }
      await sql(
        "INSERT INTO agents(id,name,phone,position,team_id) SELECT ?,?,?,COALESCE(MAX(position),0)+1,? FROM agents",
        uuid(),
        name,
        phone,
        teamId,
      ).run();
      return json({ ok: true });
    }
    if (
      path.startsWith("/api/admin/agents/") &&
      ["PUT", "DELETE"].includes(request.method)
    ) {
      const id = path.split("/").pop();
      if (!validID(id)) fail("Atendente inválido.");
      if (request.method === "DELETE") {
        await sql("UPDATE agents SET deleted=1,active=0 WHERE id=?", id).run();
        return json({ ok: true });
      }
      const data = await body(request),
        name = String(data.name || "").trim();
      if (
        !name ||
        name.length > 80 ||
        typeof data.active !== "boolean" ||
        !Number.isInteger(data.position) ||
        data.position < 0
      )
        fail("Dados do atendente inválidos.");
      let teamId = null;
      if (data.team_id) {
        if (!validID(data.team_id)) fail("Equipe inválida.");
        const foundTeam = await sql(
          "SELECT 1 FROM teams WHERE id=? AND deleted=0",
          data.team_id,
        ).first();
        if (!foundTeam) fail("Equipe não encontrada.", 404);
        teamId = data.team_id;
      }
      const prev = await sql(
        "SELECT active, position, team_id FROM agents WHERE id=? AND deleted=0",
        id,
      ).first();
      const nextActive = data.active ? 1 : 0;
      const teamChanged = prev && (prev.team_id || null) !== teamId;
      const putStmts = [
        sql(
          "UPDATE agents SET name=?,phone=?,active=?,position=?,team_id=? WHERE id=? AND deleted=0",
          name,
          normalizePhone(data.phone),
          nextActive,
          data.position,
          teamId,
          id,
        ),
      ];
      if (teamChanged) {
        if (!prev.team_id) {
          putStmts.push(sql("UPDATE settings SET cursor_agent=NULL, used=0 WHERE id=1 AND cursor_agent=?", id));
          putStmts.push(
            sql("UPDATE teams SET cursor_agent=NULL, used=0 WHERE deleted=0 AND sync_mode IN ('general_same','general_reverse') AND cursor_agent=?", id),
          );
        } else {
          putStmts.push(sql("UPDATE teams SET cursor_agent=NULL, used=0 WHERE id=? AND cursor_agent=?", prev.team_id, id));
        }
      }
      await db.batch(putStmts);
      return json({ ok: true });
    }
    if (path === "/api/admin/leads/mark-copied" && request.method === "POST") {
      const data = await body(request, 32768);
      if (!Array.isArray(data.leadIds) || data.leadIds.length === 0 || data.leadIds.length > 500) {
        fail("Selecione de 1 a 500 clientes.");
      }
      const copied = data.copied === undefined ? true : data.copied;
      if (typeof copied !== "boolean") {
        fail("Parâmetro de cópia inválido.");
      }
      const uniqueIds = [];
      const seen = new Set();
      for (const rawId of data.leadIds) {
        if (!validID(rawId)) fail("Identificador de cliente inválido.");
        if (!seen.has(rawId)) {
          seen.add(rawId);
          uniqueIds.push(rawId);
        }
      }
      const ts = Date.now();
      const stmts = [];
      for (let i = 0; i < uniqueIds.length; i += 80) {
        const chunk = uniqueIds.slice(i, i + 80);
        const placeholders = chunk.map(() => "?").join(",");
        if (copied) {
          stmts.push(
            sql(
              `UPDATE deliveries SET copied_at=COALESCE(copied_at,?) WHERE id IN (${placeholders})`,
              ts,
              ...chunk,
            ),
          );
        } else {
          stmts.push(
            sql(
              `UPDATE deliveries SET copied_at=NULL WHERE id IN (${placeholders})`,
              ...chunk,
            ),
          );
        }
      }
      await db.batch(stmts);
      return json(
        {
          ok: true,
          updatedIds: uniqueIds,
          copiedAt: copied ? ts : null,
        },
        200,
        slideCookieHeaders,
      );
    }
    if (path === "/api/admin/leads" && request.method === "GET") {
      const statsNow = Date.now();
      const selected = url.searchParams.get("period") || "today";
      const startDateParam = url.searchParams.get("startDate");
      const endDateParam = url.searchParams.get("endDate");
      const win = resolvePeriodWindow(selected, startDateParam, endDateParam, statsNow);

      const agentIdParam = String(url.searchParams.get("agentId") || "").trim();
      if (agentIdParam && !validID(agentIdParam)) fail("Atendente inválido.");

      const teamFilterParam = String(url.searchParams.get("teamId") || "").trim();
      if (
        teamFilterParam &&
        teamFilterParam !== "__general__" &&
        teamFilterParam !== "__direct__" &&
        !validID(teamFilterParam)
      ) {
        fail("Equipe inválida.");
      }

      const statusParam = String(url.searchParams.get("status") || "all").trim();
      if (!["all", "uncopied", "copied"].includes(statusParam)) {
        fail("Filtro de status inválido.");
      }

      const rawSearch = String(url.searchParams.get("search") || "").trim().slice(0, 80);
      const reqLimit = Number(url.searchParams.get("limit") || 1000);
      const limit = Number.isFinite(reqLimit)
        ? Math.max(1, Math.min(5000, Math.round(reqLimit)))
        : 1000;

      const conditions = ["d.created_at>=?", "d.created_at<?", "d.first_delivery=1"];
      const binds = [win.start, win.end];

      if (agentIdParam) {
        conditions.push("d.agent_id=?");
        binds.push(agentIdParam);
      }
      if (teamFilterParam === "__general__") {
        conditions.push("COALESCE(d.team_id, v.team_id) IS NULL AND COALESCE(d.route_source, v.route_source, 'general') != 'direct'");
      } else if (teamFilterParam === "__direct__") {
        conditions.push("COALESCE(d.route_source, v.route_source) = 'direct'");
      } else if (teamFilterParam) {
        conditions.push("COALESCE(d.team_id, v.team_id)=?");
        binds.push(teamFilterParam);
      }
      if (statusParam === "uncopied") {
        conditions.push("d.copied_at IS NULL");
      } else if (statusParam === "copied") {
        conditions.push("d.copied_at IS NOT NULL");
      }
      if (rawSearch) {
        const escaped = rawSearch.replace(/[\\%_]/g, "\\$&");
        const likePattern = `%${escaped}%`;
        conditions.push(
          "(lower(COALESCE(NULLIF(d.client_name,''), v.client_name, '')) LIKE lower(?) ESCAPE '\\' OR COALESCE(NULLIF(d.client_phone,''), v.client_phone, '') LIKE ? ESCAPE '\\' OR lower(a.name) LIKE lower(?) ESCAPE '\\')",
        );
        binds.push(likePattern, likePattern, likePattern);
      }

      const whereSql = conditions.join(" AND ");
      const [listRes, countRes] = await db.batch([
        sql(
          `SELECT d.id, d.visitor_id, d.agent_id, d.created_at, d.first_delivery, d.copied_at,
                  COALESCE(NULLIF(d.client_name,''), v.client_name) AS client_name,
                  COALESCE(NULLIF(d.client_phone,''), v.client_phone) AS client_phone,
                  COALESCE(NULLIF(d.client_profile,''), v.client_profile) AS client_profile,
                  COALESCE(d.sim_amount, v.sim_amount) AS sim_amount,
                  COALESCE(d.sim_term, v.sim_term) AS sim_term,
                  COALESCE(d.sim_installment, v.sim_installment) AS sim_installment,
                  COALESCE(d.team_id, v.team_id) AS team_id,
                  COALESCE(d.route_source, v.route_source) AS route_source,
                  a.name AS agent_name, a.phone AS agent_phone, a.deleted AS agent_deleted,
                  t.name AS team_name, t.slug AS team_slug
           FROM deliveries d
           JOIN agents a ON a.id=d.agent_id
           LEFT JOIN visitors v ON v.id=d.visitor_id
           LEFT JOIN teams t ON t.id=COALESCE(d.team_id, v.team_id)
           WHERE ${whereSql}
           ORDER BY d.created_at DESC
           LIMIT ?`,
          ...binds,
          limit,
        ),
        sql(
          `SELECT COUNT(*) AS total
           FROM deliveries d
           JOIN agents a ON a.id=d.agent_id
           LEFT JOIN visitors v ON v.id=d.visitor_id
           WHERE ${whereSql}`,
          ...binds,
        ),
      ]);

      return json(
        {
          leads: listRes.results || [],
          total: Number(countRes.results?.[0]?.total || 0),
          period: win.key,
          startDate: win.startDate,
          endDate: win.endDate,
          timeZone: "America/Sao_Paulo",
          generatedAt: statsNow,
        },
        200,
        slideCookieHeaders,
      );
    }
    if (path === "/api/admin/stats" && request.method === "GET") {
      const statsNow = Date.now(),
        today = rangeStart(1, statsNow),
        yesterday = today - 86400000;
      const periods = [
        ["today", today, statsNow + 1],
        ["yesterday", yesterday, today],
        ["7", rangeStart(7, statsNow), statsNow + 1],
        ["15", rangeStart(15, statsNow), statsNow + 1],
        ["30", rangeStart(30, statsNow), statsNow + 1],
        ["total", 0, statsNow + 1],
      ];
      const selected = url.searchParams.get("period") || "today";
      const activeWin = resolvePeriodWindow(
        selected,
        url.searchParams.get("startDate"),
        url.searchParams.get("endDate"),
        statsNow,
      );
      const statements = periods.map(([, start, end]) =>
        sql(
          "SELECT COUNT(*) AS unique_clients FROM visitors WHERE created_at>=? AND created_at<?",
          start,
          end,
        ),
      );
      statements.push(
        sql(
          `SELECT a.id,a.name,a.phone,a.active,a.deleted,a.team_id,
                  COUNT(d.id) AS deliveries,
                  COALESCE(SUM(d.first_delivery),0) AS new_clients,
                  COALESCE(SUM(CASE WHEN d.first_delivery=1 AND COALESCE(NULLIF(d.client_phone,''), v.client_phone) IS NOT NULL THEN 1 ELSE 0 END),0) AS identified_leads,
                  COALESCE(SUM(CASE WHEN d.first_delivery=1 AND d.copied_at IS NULL THEN 1 ELSE 0 END),0) AS uncopied_leads
           FROM agents a
           LEFT JOIN deliveries d ON d.agent_id=a.id AND d.created_at>=? AND d.created_at<?
           LEFT JOIN visitors v ON v.id=d.visitor_id
           GROUP BY a.id
           ORDER BY a.position,a.id`,
          activeWin.start,
          activeWin.end,
        ),
      );
      statements.push(
        sql("SELECT batch_size, cursor_agent, used FROM settings WHERE id=1"),
      );
      statements.push(
        sql(
          "SELECT id, slug, name, batch_size, cursor_agent, used, active, sync_mode FROM teams WHERE deleted=0",
        ),
      );
      statements.push(
        sql(
          `SELECT a.id,a.name,a.phone,a.position,a.active,a.team_id,COUNT(d.id) AS today_deliveries FROM agents a LEFT JOIN deliveries d ON d.agent_id=a.id AND d.created_at>=? WHERE a.deleted=0 GROUP BY a.id ORDER BY a.position,a.id`,
          today,
        ),
      );
      statements.push(
        sql(
          "SELECT COUNT(*) AS custom_total FROM visitors WHERE created_at>=? AND created_at<?",
          activeWin.start,
          activeWin.end,
        ),
      );
      statements.push(
        sql(
          `SELECT d.id, d.visitor_id, d.agent_id, d.created_at, d.first_delivery, d.copied_at,
                  COALESCE(NULLIF(d.client_name,''), v.client_name) AS client_name,
                  COALESCE(NULLIF(d.client_phone,''), v.client_phone) AS client_phone,
                  COALESCE(NULLIF(d.client_profile,''), v.client_profile) AS client_profile,
                  COALESCE(d.sim_amount, v.sim_amount) AS sim_amount,
                  COALESCE(d.sim_term, v.sim_term) AS sim_term,
                  COALESCE(d.sim_installment, v.sim_installment) AS sim_installment,
                  COALESCE(d.team_id, v.team_id) AS team_id,
                  COALESCE(d.route_source, v.route_source) AS route_source,
                  a.name AS agent_name, a.phone AS agent_phone, a.deleted AS agent_deleted,
                  t.name AS team_name, t.slug AS team_slug
           FROM deliveries d
           JOIN agents a ON a.id=d.agent_id
           LEFT JOIN visitors v ON v.id=d.visitor_id
           LEFT JOIN teams t ON t.id=COALESCE(d.team_id, v.team_id)
           WHERE d.created_at>=? AND d.created_at<? AND d.first_delivery=1
           ORDER BY d.created_at DESC
           LIMIT 500`,
          activeWin.start,
          activeWin.end,
        ),
      );
      statements.push(
        sql(
          "SELECT COUNT(*) AS leads_total FROM deliveries WHERE created_at>=? AND created_at<? AND first_delivery=1",
          activeWin.start,
          activeWin.end,
        ),
      );
      statements.push(
        sql(
          `SELECT
             CASE
               WHEN COALESCE(d.route_source, v.route_source) = 'direct' THEN '__direct__'
               WHEN COALESCE(d.team_id, v.team_id) IS NOT NULL THEN COALESCE(d.team_id, v.team_id)
               ELSE '__general__'
             END AS channel_key,
             d.agent_id,
             a.name AS agent_name,
             a.phone AS agent_phone,
             a.active AS agent_active,
             a.deleted AS agent_deleted,
             a.team_id AS agent_team_id,
             COUNT(d.id) AS deliveries,
             COALESCE(SUM(d.first_delivery), 0) AS new_clients,
             COALESCE(SUM(CASE WHEN d.first_delivery=1 AND COALESCE(NULLIF(d.client_phone,''), v.client_phone) IS NOT NULL THEN 1 ELSE 0 END), 0) AS identified_leads,
             COALESCE(SUM(CASE WHEN d.first_delivery=1 AND d.copied_at IS NULL THEN 1 ELSE 0 END), 0) AS uncopied_leads
           FROM deliveries d
           JOIN agents a ON a.id=d.agent_id
           LEFT JOIN visitors v ON v.id=d.visitor_id
           WHERE d.created_at>=? AND d.created_at<?
           GROUP BY channel_key, d.agent_id
           ORDER BY a.position, a.id`,
          activeWin.start,
          activeWin.end,
        ),
      );
      const res = await db.batch(statements);
      const settingsRow = res[7].results[0] || { batch_size: 1, cursor_agent: null, used: 0 };
      const teamRows = res[8].results || [];
      const liveAgents = res[9].results || [];
      const customTotal = Number(res[10].results?.[0]?.custom_total ?? 0);
      const recentLeads = res[11].results || [];
      const leadsTotal = Number(res[12].results?.[0]?.leads_total ?? 0);
      const channelAgentStats = (res[13]?.results || []).map((row) => ({
        ...row,
        deliveries: Number(row.deliveries || 0),
        new_clients: Number(row.new_clients || 0),
        identified_leads: Number(row.identified_leads || 0),
        uncopied_leads: Number(row.uncopied_leads || 0),
      }));

      const todayMap = new Map();
      for (const a of liveAgents) {
        todayMap.set(a.id, Number(a.today_deliveries || 0));
      }

      const generalScope = liveAgents.filter((a) => !a.team_id);
      const generalActivePool = generalScope.filter((a) => a.active);
      const generalQueue = computeQueuePreview({
        pool: generalActivePool,
        batchSize: settingsRow.batch_size,
        cursorAgentId: settingsRow.cursor_agent,
        used: settingsRow.used,
        reverse: false,
        allAgentsInScope: generalScope,
        todayCounts: todayMap,
      });

      const teamQueues = {};
      for (const t of teamRows) {
        const sm = normalizeSyncMode(t.sync_mode);
        const isMirrored = sm === "general_same" || sm === "general_reverse";
        const scope = isMirrored
          ? generalScope
          : liveAgents.filter((a) => a.team_id === t.id);
        const pool = !t.active ? [] : scope.filter((a) => a.active);
        teamQueues[t.id] = computeQueuePreview({
          pool,
          batchSize: t.batch_size,
          cursorAgentId: t.cursor_agent,
          used: t.used,
          reverse: sm === "general_reverse",
          allAgentsInScope: scope,
          todayCounts: todayMap,
        });
      }

      const agentsWithToday = (res[6].results || []).map((a) => ({
        ...a,
        today_deliveries: todayMap.get(a.id) ?? 0,
      }));

      return json(
        {
          totals: Object.fromEntries(
            periods.map((item, i) => [item[0], res[i].results[0]?.unique_clients ?? 0]),
          ),
          customTotal,
          agents: agentsWithToday,
          channelAgentStats,
          leads: recentLeads,
          leadsTotal,
          queues: {
            general: generalQueue,
            teams: teamQueues,
          },
          period: activeWin.key,
          startDate: activeWin.startDate,
          endDate: activeWin.endDate,
          timeZone: "America/Sao_Paulo",
          generatedAt: statsNow,
        },
        200,
        slideCookieHeaders,
      );
    }
  }
  return json({ error: "Página não encontrada." }, 404);
}
export async function onRequest(context) {
  try {
    return await handle(context);
  } catch (e) {
    if (
      String(e).includes("UNIQUE constraint failed: agents.phone") ||
      String(e).includes("UNIQUE constraint failed: index 'agents_phone'")
    )
      return json({ error: "Esse telefone já está cadastrado nessa equipe." }, 409);
    if (String(e).includes("UNIQUE constraint failed: teams.slug") || String(e).includes("UNIQUE constraint failed: teams"))
      return json({ error: "Já existe uma equipe com essa URL." }, 409);
    if (e.status) return json({ error: e.message }, e.status);
    console.error("Falha na API de atendimento");
    return json(
      { error: "Serviço indisponível. Tente novamente em instantes." },
      503,
    );
  }
}
