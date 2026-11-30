import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../utils/atendimento";
import "./panel.css";

type Agent = {
  id: string;
  name: string;
  phone: string;
  position: number;
  active: number;
  deleted: number;
  team_id?: string | null;
};

type SyncMode = "independent" | "general_same" | "general_reverse";

type Team = {
  id: string;
  slug: string;
  name: string;
  batch_size: number;
  active: number;
  sync_mode?: SyncMode;
  created_at?: number;
};

type Snapshot = {
  batchSize: number;
  teams: Team[];
  agents: Agent[];
};

type QueuePreview = {
  activeCount: number;
  batchSize: number;
  maxToday: number;
  receivingNow: {
    id: string;
    name: string;
    phone: string;
    todayCount: number;
    usedInBatch: number;
    batchSize: number;
    remainingToSwitch: number | null;
    equalizing: boolean;
    missingToEqualize: number;
  } | null;
  nextUp: {
    id: string;
    name: string;
    todayCount: number;
    equalizing: boolean;
    missingToEqualize: number;
  } | null;
};

const periods = [
  ["today", "Hoje"],
  ["yesterday", "Ontem"],
  ["7", "7 dias"],
  ["15", "15 dias"],
  ["30", "30 dias"],
  ["total", "Total"],
];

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

function formatDisplayPhone(p: string) {
  const digits = String(p || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("55")) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  if (digits.length === 13 && digits.startsWith("55")) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  return p ? `+${digits}` : "";
}

function suggestTeamSlug(name: string) {
  const clean = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  if (/^equipe\s+\d+$/i.test(clean)) {
    return clean.replace(/\s+/g, "");
  }
  return clean
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function normalizeTeamSlugClient(input: string): string {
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
    throw new Error(
      "URL da equipe inválida ou reservada. Use letras minúsculas, números, '-' ou '_' (ex: equipe2, vendas).",
    );
  }
  return s;
}

function suggestDuplicateTeamInfo(sourceTeam: Team | null, existingTeams: Team[]) {
  const takenSlugs = new Set(existingTeams.map((t) => t.slug.toLowerCase()));
  const takenNames = new Set(existingTeams.map((t) => t.name.trim().toLowerCase()));

  if (!sourceTeam) {
    let n = 2;
    while (
      takenSlugs.has(`equipe${n}`) ||
      takenNames.has(`equipe ${n}`) ||
      RESERVED_TEAM_SLUGS.has(`equipe${n}`)
    ) {
      n++;
    }
    return { name: `Equipe ${n}`, slug: `equipe${n}` };
  }

  const slugMatch = sourceTeam.slug.match(/^(.*?)(\d+)$/);
  const nameMatch = sourceTeam.name.trim().match(/^(.*?)(\d+)$/);
  let n = slugMatch ? Number(slugMatch[2]) + 1 : 2;
  while (true) {
    const candidateSlug = (
      slugMatch ? `${slugMatch[1]}${n}` : `${sourceTeam.slug.slice(0, 44)}-${n}`
    )
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "")
      .slice(0, 49);
    const candidateName = (
      nameMatch ? `${nameMatch[1]}${n}` : `${sourceTeam.name.trim()} ${n}`
    ).slice(0, 80);
    if (
      candidateSlug &&
      !takenSlugs.has(candidateSlug) &&
      !RESERVED_TEAM_SLUGS.has(candidateSlug) &&
      !takenNames.has(candidateName.toLowerCase())
    ) {
      return { name: candidateName, slug: candidateSlug };
    }
    n++;
  }
}

function normalizePhoneClient(input: string): string {
  let n = String(input || "").replace(/\D/g, "").replace(/^0+/, "");
  if (n.length === 10 || n.length === 11) {
    n = "55" + n;
  }
  if (!/^55[1-9][0-9]\d{8,9}$/.test(n)) {
    throw new Error("Informe um telefone brasileiro válido com DDD.");
  }
  return n;
}

function serializeSnapshot(batchSize: number, teams: Team[], agents: Agent[]) {
  return JSON.stringify({
    batchSize: Number(batchSize) || 1,
    teams: teams.map((t) => ({
      id: t.id,
      slug: t.slug,
      name: t.name,
      batch_size: Number(t.batch_size) || 1,
      active: t.active ? 1 : 0,
      sync_mode: t.sync_mode || "independent",
    })),
    agents: agents.map((a) => ({
      id: a.id,
      name: a.name,
      phone: a.phone,
      position: a.position,
      active: a.active ? 1 : 0,
      team_id: a.team_id || null,
    })),
  });
}

export default function AttendantPanel() {
  const [token, setToken] = useState(""),
    [authed, setAuthed] = useState(false),
    [authChecked, setAuthChecked] = useState(false),
    [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);

  const [savedSnapshot, setSavedSnapshot] = useState<Snapshot>({
    batchSize: 1,
    teams: [],
    agents: [],
  });

  const [agents, setAgents] = useState<Agent[]>([]),
    [teams, setTeams] = useState<Team[]>([]),
    [batch, setBatch] = useState(1),
    [period, setPeriod] = useState("today"),
    [stats, setStats] = useState<any>(null),
    [copiedLink, setCopiedLink] = useState<string | null>(null),
    [verifiedTeams, setVerifiedTeams] = useState<Record<string, { online: boolean; agentCount: number }>>({}),
    [autoRefresh, setAutoRefresh] = useState(true),
    [refreshingStats, setRefreshingStats] = useState(false),
    [lastStatsAt, setLastStatsAt] = useState<number | null>(null);

  // Team navigation & drawer state
  const [activeTeamTab, setActiveTeamTab] = useState<string>("all");
  const [teamEditorOpen, setTeamEditorOpen] = useState(false);

  // Per-team quick-add draft map keyed by "__general__" or team id
  const [quickAddDrafts, setQuickAddDrafts] = useState<Record<string, { name: string; phone: string }>>({});

  // Inline agent edit state
  const [editing, setEditing] = useState<Agent | null>(null),
    [editName, setEditName] = useState(""),
    [editPhone, setEditPhone] = useState(""),
    [editTeamId, setEditTeamId] = useState<string>("");

  // Team form state
  const [editingTeam, setEditingTeam] = useState<Team | null>(null),
    [teamName, setTeamName] = useState(""),
    [teamSlug, setTeamSlug] = useState(""),
    [teamSlugTouched, setTeamSlugTouched] = useState(false),
    [teamBatch, setTeamBatch] = useState(1),
    [teamSyncMode, setTeamSyncMode] = useState<SyncMode>("independent");

  // Drag-and-drop state
  const [draggingAgentId, setDraggingAgentId] = useState<string | null>(null),
    [dragOverTarget, setDragOverTarget] = useState<string | null>(null),
    [dragOverCard, setDragOverCard] = useState<{ id: string; placement: "before" | "after" } | null>(null);

  const refreshInFlightRef = useRef(false);
  const skipNextStatsEffectRef = useRef(false);
  const tokenRef = useRef(token);
  tokenRef.current = token;

  const origin = typeof window !== "undefined" ? window.location.origin : "https://zmscd.online";

  const isDirty = useMemo(() => {
    return (
      serializeSnapshot(batch, teams, agents) !==
      serializeSnapshot(savedSnapshot.batchSize, savedSnapshot.teams, savedSnapshot.agents)
    );
  }, [batch, teams, agents, savedSnapshot]);

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  const savedTeamMap = useMemo(() => {
    const map = new Map<string, Team>();
    for (const t of savedSnapshot.teams) map.set(t.id, t);
    return map;
  }, [savedSnapshot.teams]);

  const phoneScopeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of agents) {
      counts.set(a.phone, (counts.get(a.phone) || 0) + 1);
    }
    return counts;
  }, [agents]);

  const copyLink = (url: string, id: string) => {
    try {
      navigator.clipboard.writeText(url);
      setCopiedLink(id);
      setTimeout(() => setCopiedLink(null), 2500);
    } catch {
      // fallback
    }
  };

  const request = useCallback(async (path: string, method = "GET", data?: unknown) => {
    try {
      return await api("admin/" + path, method, data, tokenRef.current || undefined);
    } catch (e: any) {
      if (e.status === 401) {
        setToken("");
        setAuthed(false);
        setStats(null);
        setAgents([]);
        setTeams([]);
      }
      throw e;
    }
  }, []);

  const sortAgentsByPosition = (list: Agent[]) =>
    [...list].sort((a, b) => (a.position - b.position) || a.id.localeCompare(b.id));

  const applyServerSnapshot = (config: { batchSize: number; agents: Agent[]; teams: Team[] }) => {
    const loadedAgents = sortAgentsByPosition(config.agents || []);
    const loadedTeams = (config.teams || []).map((t) => ({
      ...t,
      sync_mode: (t.sync_mode || "independent") as SyncMode,
    }));
    const loadedBatch = Number(config.batchSize) || 1;
    setSavedSnapshot({
      batchSize: loadedBatch,
      teams: loadedTeams,
      agents: loadedAgents,
    });
    setAgents(loadedAgents);
    setTeams(loadedTeams);
    setBatch(loadedBatch);
    try {
      localStorage.setItem("oncred_local_agents", JSON.stringify(loadedAgents));
      localStorage.setItem("oncred_local_teams", JSON.stringify(loadedTeams));
    } catch {}
  };

  const verifyTeamsOnServer = async (loadedTeams: Team[]) => {
    if (!loadedTeams.length) {
      setVerifiedTeams({});
      return;
    }
    const entries = await Promise.all(
      loadedTeams.map(async (t) => {
        try {
          const res = await fetch(`/api/team?slug=${encodeURIComponent(t.slug)}&_t=${Date.now()}`, {
            cache: "no-store",
          });
          if (!res.ok) return [t.id, { online: false, agentCount: 0 }] as const;
          const info = await res.json();
          return [t.id, { online: !!info.online, agentCount: Number(info.agentCount || 0) }] as const;
        } catch {
          return [t.id, { online: false, agentCount: 0 }] as const;
        }
      }),
    );
    setVerifiedTeams(Object.fromEntries(entries));
  };

  const refresh = async () => {
    const [config, totals] = await Promise.all([
      request("config"),
      request("stats?period=" + period),
    ]);
    applyServerSnapshot(config);
    setStats(totals);
    setLastStatsAt(Date.now());
    verifyTeamsOnServer(config.teams || []).catch(() => {});
  };

  const refreshLiveStats = useCallback(
    async (manual = false) => {
      if (!authed || refreshInFlightRef.current) return;
      refreshInFlightRef.current = true;
      setRefreshingStats(true);
      try {
        if (manual && !isDirtyRef.current) {
          const [config, totals] = await Promise.all([
            request("config"),
            request("stats?period=" + period),
          ]);
          if (!isDirtyRef.current) {
            applyServerSnapshot(config);
          }
          setStats(totals);
          setLastStatsAt(Date.now());
          verifyTeamsOnServer(config.teams || []).catch(() => {});
          setNotice("Contadores e fila atualizados em tempo real.");
        } else {
          const totals = await request("stats?period=" + period);
          setStats(totals);
          setLastStatsAt(Date.now());
          if (manual) {
            setNotice("Contadores ao vivo atualizados (seu rascunho não salvo foi preservado).");
          }
        }
      } catch (e: any) {
        if (manual) setError(e.message);
      } finally {
        refreshInFlightRef.current = false;
        setRefreshingStats(false);
      }
    },
    [authed, period, request],
  );

  useEffect(() => {
    document.title = "Painel de atendentes | ZM SCD";
    document
      .querySelector('meta[name="robots"]')
      ?.setAttribute("content", "noindex,nofollow");
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const config = await api("admin/config", "GET");
        if (!alive) return;
        const totals = await api("admin/stats?period=" + period, "GET");
        if (!alive) return;
        applyServerSnapshot(config);
        setStats(totals);
        setLastStatsAt(Date.now());
        skipNextStatsEffectRef.current = true;
        setAuthed(true);
        verifyTeamsOnServer(config.teams || []).catch(() => {});
      } catch (e: any) {
        if (!alive) return;
        if (e?.status !== 401 && e?.message) {
          setError(e.message || "Erro ao verificar sessão.");
        }
        setAuthed(false);
      } finally {
        if (alive) setAuthChecked(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  useEffect(() => {
    if (!authed) return;
    if (skipNextStatsEffectRef.current) {
      skipNextStatsEffectRef.current = false;
      return;
    }
    let alive = true;
    request("stats?period=" + period)
      .then((s) => {
        if (alive) {
          setStats(s);
          setLastStatsAt(Date.now());
        }
      })
      .catch((e) => setError(e.message));
    return () => {
      alive = false;
    };
  }, [authed, period, request]);

  useEffect(() => {
    if (!authed || !autoRefresh) return;
    const interval = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      refreshLiveStats(false);
    }, 5000);
    const onVis = () => {
      if (!document.hidden) refreshLiveStats(false);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [authed, autoRefresh, refreshLiveStats]);

  // Keep activeTeamTab valid if a team is deleted
  useEffect(() => {
    if (activeTeamTab === "all" || activeTeamTab === "__general__") return;
    if (!teams.some((t) => t.id === activeTeamTab)) {
      setActiveTeamTab("all");
    }
  }, [teams, activeTeamTab]);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const resetEditAgent = () => {
    setEditing(null);
    setEditName("");
    setEditPhone("");
    setEditTeamId("");
  };

  const resetTeamForm = () => {
    setEditingTeam(null);
    setTeamName("");
    setTeamSlug("");
    setTeamSlugTouched(false);
    setTeamBatch(1);
    setTeamSyncMode("independent");
    setTeamEditorOpen(false);
  };

  const startQuickEdit = (a: Agent) => {
    setEditing(a);
    setEditName(a.name);
    setEditPhone(a.phone);
    setEditTeamId(a.team_id || "");
  };

  const stageSaveEditedAgent = () => {
    if (!editing) return;
    setError("");
    setNotice("");
    try {
      const cleanName = String(editName || "").trim();
      if (!cleanName || cleanName.length > 80) {
        throw new Error("Informe um nome de até 80 caracteres.");
      }
      const normalizedPhone = normalizePhoneClient(editPhone);
      const targetTeam = editTeamId || null;
      const duplicate = agents.find(
        (a) =>
          a.phone === normalizedPhone &&
          (a.team_id || null) === targetTeam &&
          a.id !== editing.id,
      );
      if (duplicate) {
        const scopeLabel = targetTeam
          ? teams.find((t) => t.id === targetTeam)?.name || "mesma equipe"
          : "Site Principal";
        throw new Error(
          `Esse telefone já está cadastrado em "${scopeLabel}" (${duplicate.name}).`,
        );
      }
      setAgents((prev) =>
        prev.map((a) =>
          a.id === editing.id
            ? { ...a, name: cleanName, phone: normalizedPhone, team_id: targetTeam }
            : a,
        ),
      );
      setNotice(`Atendente "${cleanName}" atualizado no rascunho. Clique em "Salvar alterações" para publicar online.`);
      resetEditAgent();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const stageQuickAddAgent = (scopeKey: string, targetTeamId: string | null) => {
    setError("");
    setNotice("");
    try {
      const draft = quickAddDrafts[scopeKey] || { name: "", phone: "" };
      const cleanName = String(draft.name || "").trim();
      if (!cleanName || cleanName.length > 80) {
        throw new Error("Informe um nome de até 80 caracteres.");
      }
      const normalizedPhone = normalizePhoneClient(draft.phone);
      const duplicate = agents.find(
        (a) => a.phone === normalizedPhone && (a.team_id || null) === targetTeamId,
      );
      if (duplicate) {
        const scopeLabel = targetTeamId
          ? teams.find((t) => t.id === targetTeamId)?.name || "mesma equipe"
          : "Site Principal (/)";
        throw new Error(
          `Esse telefone já está cadastrado em "${scopeLabel}" (${duplicate.name}).`,
        );
      }
      const nextPos = agents.reduce((m, a) => Math.max(m, a.position || 0), 0) + 1;
      const tempId = "temp-agent-" + crypto.randomUUID();
      setAgents((prev) => [
        ...prev,
        {
          id: tempId,
          name: cleanName,
          phone: normalizedPhone,
          position: nextPos,
          active: 1,
          deleted: 0,
          team_id: targetTeamId,
        },
      ]);
      setQuickAddDrafts((prev) => ({
        ...prev,
        [scopeKey]: { name: "", phone: "" },
      }));
      const targetName = targetTeamId
        ? teams.find((t) => t.id === targetTeamId)?.name || "equipe"
        : "Site Principal (/)";
      setNotice(
        `Atendente "${cleanName}" adicionado em ${targetName}! Clique em "Salvar alterações" para publicar online.`,
      );
    } catch (e: any) {
      setError(e.message);
    }
  };

  const stageSaveTeam = () => {
    setError("");
    setNotice("");
    try {
      const cleanName = String(teamName || "").trim();
      if (!cleanName || cleanName.length > 80) {
        throw new Error("Informe um nome de equipe de até 80 caracteres.");
      }
      const slugToUse = normalizeTeamSlugClient(teamSlug || suggestTeamSlug(cleanName));
      const cleanBatch = Math.max(1, Math.min(1000, Math.round(Number(teamBatch) || 1)));
      const duplicate = teams.find(
        (t) =>
          t.slug.toLowerCase() === slugToUse.toLowerCase() &&
          (!editingTeam || t.id !== editingTeam.id),
      );
      if (duplicate) {
        throw new Error(`Já existe uma equipe usando a URL /${slugToUse}.`);
      }

      const migrateTeamAgentsToGeneral = (tid: string) => {
        setAgents((prev) => {
          const generalPhones = new Set(prev.filter((a) => !a.team_id).map((a) => a.phone));
          const result: Agent[] = [];
          for (const a of prev) {
            if (a.team_id !== tid) {
              result.push(a);
              continue;
            }
            if (generalPhones.has(a.phone)) continue;
            generalPhones.add(a.phone);
            result.push({ ...a, team_id: null });
          }
          return sortAgentsByPosition(result);
        });
      };

      if (editingTeam) {
        if (teamSyncMode !== "independent") {
          migrateTeamAgentsToGeneral(editingTeam.id);
        }
        setTeams((prev) =>
          prev.map((t) =>
            t.id === editingTeam.id
              ? { ...t, name: cleanName, slug: slugToUse, batch_size: cleanBatch, sync_mode: teamSyncMode }
              : t,
          ),
        );
        setNotice(`Equipe "${cleanName}" atualizada no rascunho. Clique em "Salvar alterações" para publicar online.`);
      } else {
        const tempTeamId = "temp-team-" + crypto.randomUUID();
        setTeams((prev) => [
          ...prev,
          {
            id: tempTeamId,
            name: cleanName,
            slug: slugToUse,
            batch_size: cleanBatch,
            active: 1,
            sync_mode: teamSyncMode,
            created_at: Date.now(),
          },
        ]);
        setActiveTeamTab(tempTeamId);
        setNotice(
          teamSyncMode === "independent"
            ? `Equipe "${cleanName}" criada (/${slugToUse})! Adicione os atendentes dela e clique em "Salvar alterações" para ficar online.`
            : `Equipe "${cleanName}" criada (/${slugToUse}) espelhando o Site Principal! Clique em "Salvar alterações" para ficar online.`,
        );
      }
      resetTeamForm();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const moveOrReorderAgent = (
    agentId: string,
    targetTeamId: string | null,
    targetAgentId?: string,
    placement: "before" | "after" = "before",
  ) => {
    if (targetAgentId === agentId) return;
    const moving = agents.find((a) => a.id === agentId);
    if (!moving) return;

    if (targetTeamId) {
      const destTeam = teams.find((t) => t.id === targetTeamId);
      if (destTeam && (destTeam.sync_mode === "general_same" || destTeam.sync_mode === "general_reverse")) {
        setError(
          `A equipe "${destTeam.name}" espelha o Site Principal automaticamente — gerencie os números no Site Principal.`,
        );
        return;
      }
    }

    const sourceTeamId = moving.team_id || null;
    const isSameColumn = sourceTeamId === targetTeamId;

    if (!isSameColumn) {
      const phoneConflict = agents.find(
        (a) =>
          (a.team_id || null) === targetTeamId &&
          a.phone === moving.phone &&
          a.id !== agentId,
      );
      if (phoneConflict) {
        const destName = targetTeamId
          ? teams.find((t) => t.id === targetTeamId)?.name || "essa equipe"
          : "Site Principal (/)";
        setError(
          `O número ${formatDisplayPhone(moving.phone)} já está em "${destName}". Para usar o mesmo WhatsApp nos dois links, use "+ Copiar".`,
        );
        return;
      }
    }

    const currentDestSorted = sortAgentsByPosition(
      agents.filter((a) => (a.team_id || null) === targetTeamId),
    );
    if (isSameColumn && !targetAgentId && currentDestSorted[currentDestSorted.length - 1]?.id === agentId) {
      return;
    }

    const destWithoutMoving = currentDestSorted.filter((a) => a.id !== agentId);
    let insertIdx = destWithoutMoving.length;
    if (targetAgentId) {
      const idx = destWithoutMoving.findIndex((a) => a.id === targetAgentId);
      if (idx !== -1) {
        insertIdx = placement === "after" ? idx + 1 : idx;
      }
    }

    const updatedDest = [...destWithoutMoving];
    const movedEntry: Agent = { ...moving, team_id: targetTeamId };
    updatedDest.splice(insertIdx, 0, movedEntry);

    const nextPositions = new Map<string, number>();
    if (isSameColumn) {
      const slots = currentDestSorted.map((a) => a.position).sort((x, y) => x - y);
      updatedDest.forEach((a, i) => {
        nextPositions.set(a.id, slots[i] ?? i + 1);
      });
    } else if (!targetAgentId) {
      const maxPos = agents.reduce((m, a) => Math.max(m, a.position || 0), 0);
      nextPositions.set(agentId, maxPos + 1);
    } else {
      const combinedSlots = [...currentDestSorted.map((a) => a.position), moving.position].sort(
        (x, y) => x - y,
      );
      updatedDest.forEach((a, i) => {
        nextPositions.set(a.id, combinedSlots[i] ?? i + 1);
      });
    }

    const nextAgents = sortAgentsByPosition(
      agents.map((a) => {
        if (a.id === agentId) {
          return {
            ...a,
            team_id: targetTeamId,
            position: nextPositions.get(a.id) ?? a.position,
          };
        }
        if (nextPositions.has(a.id)) {
          return { ...a, position: nextPositions.get(a.id)! };
        }
        return a;
      }),
    );

    setError("");
    setAgents(nextAgents);

    const targetName = targetTeamId
      ? teams.find((t) => t.id === targetTeamId)?.name || "equipe"
      : "Site Principal (/)";
    const newRank = updatedDest.findIndex((a) => a.id === agentId) + 1;
    setNotice(
      isSameColumn
        ? `Ordem em ${targetName} atualizada (${moving.name} agora é ${newRank}º). Clique em "Salvar alterações" para aplicar online.`
        : `${moving.name} movido para ${targetName} (${newRank}º). Clique em "Salvar alterações" para publicar online.`,
    );
  };

  const nudgeAgentOrder = (agentId: string, direction: -1 | 1) => {
    const target = agents.find((a) => a.id === agentId);
    if (!target) return;
    const teamScope = target.team_id || null;
    const colAgents = sortAgentsByPosition(
      agents.filter((a) => (a.team_id || null) === teamScope),
    );
    const idx = colAgents.findIndex((a) => a.id === agentId);
    const swapIdx = idx + direction;
    if (idx === -1 || swapIdx < 0 || swapIdx >= colAgents.length) return;

    const currentAgent = colAgents[idx];
    const neighbor = colAgents[swapIdx];

    const nextAgents = sortAgentsByPosition(
      agents.map((a) => {
        if (a.id === currentAgent.id) return { ...a, position: neighbor.position };
        if (a.id === neighbor.id) return { ...a, position: currentAgent.position };
        return a;
      }),
    );

    setError("");
    setAgents(nextAgents);
    const scopeName = teamScope
      ? teams.find((t) => t.id === teamScope)?.name || "equipe"
      : "Site Principal (/)";
    setNotice(
      `Ordem em ${scopeName} atualizada (${target.name} agora é ${swapIdx + 1}º). Clique em "Salvar alterações" para publicar online.`,
    );
  };

  const moveAgentToTeam = (agentId: string, targetTeamId: string | null) => {
    const agent = agents.find((a) => a.id === agentId);
    if (!agent || (agent.team_id || null) === targetTeamId) return;
    moveOrReorderAgent(agentId, targetTeamId);
  };

  const copyAgentToTeam = (agentId: string, targetTeamId: string | null) => {
    const agent = agents.find((a) => a.id === agentId);
    if (!agent) return;
    const existsInTarget = agents.some(
      (a) => (a.team_id || null) === targetTeamId && a.phone === agent.phone,
    );
    const destName = targetTeamId
      ? teams.find((t) => t.id === targetTeamId)?.name || "equipe"
      : "Site Principal (/)";
    if (existsInTarget) {
      setError(`O número ${formatDisplayPhone(agent.phone)} já está em "${destName}".`);
      return;
    }
    const maxPos = agents.reduce((m, a) => Math.max(m, a.position || 0), 0);
    const cloned: Agent = {
      id: "temp-agent-" + crypto.randomUUID(),
      name: agent.name,
      phone: agent.phone,
      position: maxPos + 1,
      active: agent.active,
      deleted: 0,
      team_id: targetTeamId,
    };
    setError("");
    setAgents((prev) => sortAgentsByPosition([...prev, cloned]));
    setNotice(
      `${agent.name} copiado para ${destName}! Clique em "Salvar alterações" para publicar online.`,
    );
  };

  const duplicateColumnAsTeam = (sourceTeamId: string | null, syncMode: SyncMode = "independent") => {
    const sourceTeam = sourceTeamId ? teams.find((t) => t.id === sourceTeamId) || null : null;
    const { name: nextName, slug: nextSlug } = suggestDuplicateTeamInfo(sourceTeam, teams);
    const isMirrored = syncMode === "general_same" || syncMode === "general_reverse";
    const sourceAgents = isMirrored
      ? []
      : sortAgentsByPosition(agents.filter((a) => (a.team_id || null) === sourceTeamId));
    const newTeamId = "temp-team-" + crypto.randomUUID();
    const newTeam: Team = {
      id: newTeamId,
      name: nextName,
      slug: nextSlug,
      batch_size: sourceTeam ? sourceTeam.batch_size : Math.max(1, Math.min(1000, Math.round(Number(batch) || 1))),
      active: 1,
      sync_mode: syncMode,
      created_at: Date.now(),
    };
    let nextPos = agents.reduce((m, a) => Math.max(m, a.position || 0), 0);
    const clonedAgents: Agent[] = sourceAgents.map((src) => ({
      id: "temp-agent-" + crypto.randomUUID(),
      name: src.name,
      phone: src.phone,
      position: ++nextPos,
      active: src.active,
      deleted: 0,
      team_id: newTeamId,
    }));

    setError("");
    setTeams((prev) => [...prev, newTeam]);
    if (clonedAgents.length > 0) {
      setAgents((prev) => sortAgentsByPosition([...prev, ...clonedAgents]));
    }
    setActiveTeamTab(newTeamId);
    setNotice(
      isMirrored
        ? `Link espelhado "${newTeam.name}" (/${newTeam.slug}) criado! Pausas e adições no Site Principal refletem aqui${syncMode === "general_reverse" ? " de trás pra frente" : ""}. Clique em "Salvar alterações" para publicar.`
        : `Equipe "${newTeam.name}" (/${newTeam.slug}) duplicada com ${clonedAgents.length} número(s)! Clique em "Salvar alterações" para publicar.`,
    );
  };

  const toggleAgentActive = (agent: Agent) => {
    setError("");
    setAgents((prev) =>
      prev.map((a) => (a.id === agent.id ? { ...a, active: a.active ? 0 : 1 } : a)),
    );
    setNotice(
      `Status de ${agent.name} alterado no rascunho. Ao reativar, ele aguarda a vez normal no rodízio. Clique em "Salvar alterações" para publicar online.`,
    );
  };

  const deleteAgentStage = (agent: Agent) => {
    if (
      !confirm(
        `Remover ${agent.name} desta equipe/distribuição? O histórico anterior será preservado após salvar.`,
      )
    )
      return;
    setError("");
    setAgents((prev) => prev.filter((a) => a.id !== agent.id));
    if (editing?.id === agent.id) resetEditAgent();
    setNotice(`${agent.name} marcado para remoção. Clique em "Salvar alterações" para confirmar online.`);
  };

  const toggleTeamActive = (t: Team) => {
    setError("");
    setTeams((prev) =>
      prev.map((item) => (item.id === t.id ? { ...item, active: item.active ? 0 : 1 } : item)),
    );
    setNotice(
      `Equipe "${t.name}" alterada no rascunho. Clique em "Salvar alterações" para publicar online.`,
    );
  };

  const deleteTeamStage = (t: Team) => {
    if (
      !confirm(
        `Excluir a equipe "${t.name}"? Números exclusivos dela voltarão para o Site Principal; cópias já existentes no Site Principal serão apenas removidas desta equipe.`,
      )
    )
      return;
    setError("");
    setTeams((prev) => prev.filter((item) => item.id !== t.id));
    setAgents((prev) => {
      const generalPhones = new Set(
        prev.filter((a) => !a.team_id).map((a) => a.phone),
      );
      const result: Agent[] = [];
      for (const a of prev) {
        if (a.team_id !== t.id) {
          result.push(a);
          continue;
        }
        if (generalPhones.has(a.phone)) {
          continue;
        }
        generalPhones.add(a.phone);
        result.push({ ...a, team_id: null });
      }
      return result;
    });
    if (editingTeam?.id === t.id) resetTeamForm();
    setNotice(`Equipe "${t.name}" removida no rascunho. Clique em "Salvar alterações" para aplicar online.`);
  };

  const updateTeamBatchStage = (teamId: string, nextVal: number) => {
    const cleanVal = Math.max(1, Math.min(1000, Math.round(Number(nextVal) || 1)));
    setTeams((prev) =>
      prev.map((t) => (t.id === teamId ? { ...t, batch_size: cleanVal } : t)),
    );
  };

  const updateTeamSyncModeStage = (teamId: string, nextMode: SyncMode) => {
    const target = teams.find((t) => t.id === teamId);
    if (!target || (target.sync_mode || "independent") === nextMode) return;
    setError("");
    if (nextMode !== "independent") {
      setAgents((prev) => {
        const generalPhones = new Set(prev.filter((a) => !a.team_id).map((a) => a.phone));
        const result: Agent[] = [];
        for (const a of prev) {
          if (a.team_id !== teamId) {
            result.push(a);
            continue;
          }
          if (generalPhones.has(a.phone)) continue;
          generalPhones.add(a.phone);
          result.push({ ...a, team_id: null });
        }
        return sortAgentsByPosition(result);
      });
    }
    setTeams((prev) =>
      prev.map((t) => (t.id === teamId ? { ...t, sync_mode: nextMode } : t)),
    );
    setNotice(
      nextMode === "independent"
        ? `Equipe "${target.name}" mudou para lista própria. Adicione ou mova números para ela e clique em "Salvar alterações".`
        : `Equipe "${target.name}" agora espelha o Site Principal (${nextMode === "general_reverse" ? "de trás pra frente" : "mesma ordem"})! Clique em "Salvar alterações" para aplicar online.`,
    );
  };

  const discardChanges = () => {
    setError("");
    setBatch(savedSnapshot.batchSize);
    setTeams(savedSnapshot.teams);
    setAgents(savedSnapshot.agents);
    resetEditAgent();
    resetTeamForm();
    setNotice("Alterações não salvas foram descartadas.");
  };

  const publishAllChanges = () =>
    run(async () => {
      const cleanBatch = Math.max(1, Math.min(1000, Math.round(Number(batch) || 1)));
      const saved = await request("save", "POST", {
        batchSize: cleanBatch,
        teams: teams.map((t) => ({
          id: t.id,
          name: t.name,
          slug: t.slug,
          batch_size: Math.max(1, Math.min(1000, Math.round(Number(t.batch_size) || 1))),
          active: !!t.active,
          sync_mode: t.sync_mode || "independent",
        })),
        agents: agents.map((a) => ({
          id: a.id,
          name: a.name,
          phone: a.phone,
          position: a.position,
          active: !!a.active,
          team_id: a.team_id || null,
        })),
      });
      applyServerSnapshot({
        batchSize: saved.batchSize,
        agents: saved.agents,
        teams: saved.teams,
      });
      const [totals] = await Promise.all([request("stats?period=" + period)]);
      setStats(totals);
      setLastStatsAt(Date.now());
      await verifyTeamsOnServer(saved.teams || []);

      const hasGeneralActive = (saved.agents || []).some((a: Agent) => a.active && !a.team_id);
      const emptyTeams = (saved.teams || []).filter((t: Team) => {
        if (!t.active) return false;
        const isMirrored = t.sync_mode === "general_same" || t.sync_mode === "general_reverse";
        return isMirrored
          ? !hasGeneralActive
          : !(saved.agents || []).some((a: Agent) => a.active && a.team_id === t.id);
      });
      if (emptyTeams.length > 0) {
        setNotice(
          `Alterações salvas online! Atenção: a equipe "${emptyTeams.map((t: Team) => t.name).join('", "')}" ainda está sem atendentes ativos.`,
        );
      } else {
        setNotice("Todas as alterações foram salvas e confirmadas online.");
      }
    });

  const clearHistory = () => {
    if (
      !confirm(
        "Tem certeza que deseja limpar todo o histórico? Todos os atendimentos, encaminhamentos e contadores do painel serão zerados permanentemente.",
      )
    )
      return;
    run(async () => {
      await request("clear-history", "POST", {});
      await refresh();
      setNotice("Histórico limpo com sucesso! Nenhum registro restante no painel.");
    });
  };

  const handleDragStart = (e: React.DragEvent, agentId: string) => {
    setDraggingAgentId(agentId);
    e.dataTransfer.setData("text/plain", agentId);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDragEnd = () => {
    setDraggingAgentId(null);
    setDragOverTarget(null);
    setDragOverCard(null);
  };

  const handleDragOverWorkspace = (e: React.DragEvent, targetKey: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverCard) setDragOverCard(null);
    if (dragOverTarget !== targetKey) {
      setDragOverTarget(targetKey);
    }
  };

  const handleDropOnWorkspace = (e: React.DragEvent, targetTeamId: string | null) => {
    e.preventDefault();
    const droppedAgentId = e.dataTransfer.getData("text/plain") || draggingAgentId;
    setDraggingAgentId(null);
    setDragOverTarget(null);
    setDragOverCard(null);
    if (droppedAgentId) {
      moveOrReorderAgent(droppedAgentId, targetTeamId);
    }
  };

  const handleDragOverRow = (e: React.DragEvent<HTMLTableRowElement>, targetAgentId: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (draggingAgentId === targetAgentId) return;
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    const placement: "before" | "after" = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
    if (dragOverTarget) setDragOverTarget(null);
    if (!dragOverCard || dragOverCard.id !== targetAgentId || dragOverCard.placement !== placement) {
      setDragOverCard({ id: targetAgentId, placement });
    }
  };

  const handleDropOnRow = (
    e: React.DragEvent<HTMLTableRowElement>,
    targetTeamId: string | null,
    targetAgentId: string,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const droppedAgentId = e.dataTransfer.getData("text/plain") || draggingAgentId;
    const rect = e.currentTarget.getBoundingClientRect();
    const placement: "before" | "after" =
      dragOverCard?.id === targetAgentId
        ? dragOverCard.placement
        : e.clientY < rect.top + rect.height / 2
        ? "before"
        : "after";
    setDraggingAgentId(null);
    setDragOverTarget(null);
    setDragOverCard(null);
    if (droppedAgentId && droppedAgentId !== targetAgentId) {
      moveOrReorderAgent(droppedAgentId, targetTeamId, targetAgentId, placement);
    }
  };

  const formattedLastSync = useMemo(() => {
    if (!lastStatsAt) return "";
    return new Intl.DateTimeFormat("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(lastStatsAt);
  }, [lastStatsAt]);

  const sortedAgents = sortAgentsByPosition(agents);
  const generalAgents = sortedAgents.filter((a) => !a.team_id);
  const generalActiveCount = generalAgents.filter((a) => a.active).length;
  const generalQueue: QueuePreview | undefined = stats?.queues?.general;

  const renderQueueBar = (queueInfo: QueuePreview | undefined, isUnsaved: boolean) => {
    if (!queueInfo || !queueInfo.receivingNow) return null;
    const nowInfo = queueInfo.receivingNow;
    const nextInfo = queueInfo.nextUp;
    return (
      <div className="team-queue-bar">
        <div className="team-queue-left">
          <span className="queue-tag-now">Chegando agora</span>
          <span className="queue-now-name">{nowInfo.name}</span>
          <span className="queue-batch-progress">
            {nowInfo.batchSize > 1
              ? `Lote ${nowInfo.usedInBatch}/${nowInfo.batchSize} (${nowInfo.remainingToSwitch ?? nowInfo.batchSize} p/ trocar)`
              : "Rodízio 1 por vez"}
          </span>
        </div>
        <div className="team-queue-right">
          <span>Hoje: <strong style={{ color: "#f8fafc" }}>{nowInfo.todayCount}</strong></span>
          <span>
            Próximo:{" "}
            {nextInfo ? (
              <span className="queue-next-name">{nextInfo.name} (Hoje: {nextInfo.todayCount})</span>
            ) : (
              "Único ativo na fila"
            )}
          </span>
        </div>
        {(isUnsaved || isDirty) && (
          <div className="queue-unsaved-note">
            Prévia ao vivo do servidor — clique em &quot;Salvar alterações&quot; para publicar o rascunho.
          </div>
        )}
      </div>
    );
  };

  const renderTeamWorkspace = (opts: {
    scopeKey: string;
    teamId: string | null;
    title: string;
    urlPath: string;
    fullUrl: string;
    batchValue: number;
    onBatchChange: (v: number) => void;
    statusLabel: string;
    statusClass: "online" | "pending" | "empty" | "paused";
    syncMode: SyncMode;
    isMirrored: boolean;
    isTeamPaused: boolean;
    isTeamSavedOnServer: boolean;
    isUnsaved: boolean;
    list: Agent[];
    queueInfo: QueuePreview | undefined;
    teamObj?: Team;
  }) => {
    const {
      scopeKey,
      teamId,
      title,
      urlPath,
      fullUrl,
      batchValue,
      onBatchChange,
      statusLabel,
      statusClass,
      syncMode,
      isMirrored,
      isTeamPaused,
      isTeamSavedOnServer,
      isUnsaved,
      list,
      queueInfo,
      teamObj,
    } = opts;
    const draft = quickAddDrafts[scopeKey] || { name: "", phone: "" };
    const isCopiedUrl = copiedLink === `ws-${scopeKey}`;

    return (
      <section
        key={scopeKey}
        className={`team-workspace ${isTeamPaused ? "is-paused" : ""} ${dragOverTarget === scopeKey ? "drag-over" : ""}`}
        onDragOver={(e) => {
          if (!isMirrored) handleDragOverWorkspace(e, scopeKey);
        }}
        onDragLeave={() => {
          if (dragOverTarget === scopeKey) setDragOverTarget(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (isMirrored) {
            setDraggingAgentId(null);
            setDragOverTarget(null);
            setDragOverCard(null);
            setError(
              `A equipe "${title}" espelha o Site Principal automaticamente — gerencie os números no Site Principal.`,
            );
            return;
          }
          handleDropOnWorkspace(e, teamId);
        }}
      >
        <div className="team-workspace-header">
          <div className="team-workspace-top">
            <div className="team-title-block">
              <div className="team-title-line">
                <h2>{title}</h2>
                <span className={`team-status-text ${statusClass}`}>{statusLabel}</span>
              </div>
              <div className="team-url-strip">
                <code className="team-url-code">{fullUrl}</code>
                <button
                  type="button"
                  className={`btn-sm ${isCopiedUrl ? "btn-copied" : ""}`}
                  onClick={() => copyLink(fullUrl, `ws-${scopeKey}`)}
                >
                  {isCopiedUrl ? "Copiado" : "Copiar link"}
                </button>
                {isTeamSavedOnServer ? (
                  <a
                    href={urlPath}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="panel-link-btn btn-sm"
                  >
                    Abrir ↗
                  </a>
                ) : (
                  <button
                    type="button"
                    className="btn-sm ghost"
                    onClick={() =>
                      setError(`Clique primeiro em "Salvar alterações" para publicar ${fullUrl} online.`)
                    }
                  >
                    Salve p/ abrir
                  </button>
                )}
              </div>
            </div>

            <div className="team-controls-group">
              <div className="team-batch-field">
                <span>Lote:</span>
                <input
                  type="number"
                  aria-label={`Cliques por atendente em ${title}`}
                  min={1}
                  max={1000}
                  value={batchValue}
                  onChange={(e) => onBatchChange(Number(e.target.value))}
                />
                <span>por vez</span>
              </div>

              {teamObj ? (
                <>
                  <select
                    className="team-sync-select"
                    aria-label={`Modo de lista da ${title}`}
                    value={syncMode}
                    onChange={(e) => updateTeamSyncModeStage(teamObj.id, e.target.value as SyncMode)}
                  >
                    <option value="independent">Lista própria (manual)</option>
                    <option value="general_reverse">Espelho do Site Principal (de trás pra frente)</option>
                    <option value="general_same">Espelho do Site Principal (mesma ordem)</option>
                  </select>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => duplicateColumnAsTeam(isMirrored ? null : teamObj.id, "independent")}
                  >
                    Duplicar
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => {
                      setEditingTeam(teamObj);
                      setTeamName(teamObj.name);
                      setTeamSlug(teamObj.slug);
                      setTeamSlugTouched(true);
                      setTeamBatch(teamObj.batch_size);
                      setTeamSyncMode(syncMode);
                      setTeamEditorOpen(true);
                    }}
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => toggleTeamActive(teamObj)}
                  >
                    {teamObj.active ? "Pausar" : "Ativar"}
                  </button>
                  <button
                    type="button"
                    className="btn-sm danger"
                    onClick={() => deleteTeamStage(teamObj)}
                  >
                    Excluir
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => duplicateColumnAsTeam(null, "independent")}
                  >
                    Duplicar equipe
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => duplicateColumnAsTeam(null, "general_reverse")}
                  >
                    Espelhar invertido
                  </button>
                </>
              )}
            </div>
          </div>

          {renderQueueBar(queueInfo, isUnsaved)}
        </div>

        {isMirrored && (
          <div className="team-mirror-strip">
            <span>
              {syncMode === "general_reverse"
                ? "Espelho do Site Principal (de trás pra frente): novos números e pausas do Site Principal acompanham automaticamente em ordem inversa e aguardam a vez no rodízio."
                : "Espelho do Site Principal (mesma ordem): novos números e pausas do Site Principal acompanham automaticamente e aguardam a vez no rodízio."}
            </span>
            <button
              type="button"
              className="btn-sm"
              onClick={() => setActiveTeamTab("__general__")}
            >
              Gerenciar números no Site Principal
            </button>
          </div>
        )}

        {list.length === 0 ? (
          <div className="team-empty-state">
            {isMirrored
              ? "Nenhum número cadastrado no Site Principal ainda. Adicione números no Site Principal para refletir aqui."
              : `Nenhum atendente cadastrado em ${title}. Adicione um número abaixo para iniciar o rodízio.`}
          </div>
        ) : (
          <div className="team-table-wrap">
            <table className="team-table">
              <thead>
                <tr>
                  <th>Ordem</th>
                  <th>Atendente / WhatsApp</th>
                  <th>Link individual</th>
                  <th>Hoje / Período</th>
                  <th>Status</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                {list.map((a, idx) => {
                  const counts = stats?.agents?.find((v: any) => v.id === a.id);
                  const todayTotal = counts?.today_deliveries ?? counts?.deliveries ?? 0;
                  const isReceivingNow = queueInfo?.receivingNow?.id === a.id;
                  const isNextUp = !isReceivingNow && queueInfo?.nextUp?.id === a.id;
                  const isDragging = draggingAgentId === a.id;
                  const isNewUnsaved = a.id.startsWith("temp-");
                  const shareCount = phoneScopeCounts.get(a.phone) || 1;
                  const agentLink = `${origin}/atendimento${a.position}`;
                  const isCopiedAgent = copiedLink === `ag-${scopeKey}-${a.id}`;
                  const dropIndicator =
                    dragOverCard?.id === a.id
                      ? dragOverCard.placement === "before"
                        ? "drop-before"
                        : "drop-after"
                      : "";

                  const copyTargets = !isMirrored
                    ? [
                        ...((a.team_id || null) !== null &&
                        !agents.some((x) => !x.team_id && x.phone === a.phone)
                          ? [{ id: "__general__", label: "Site Principal (/)" }]
                          : []),
                        ...teams
                          .filter(
                            (t) =>
                              (!t.sync_mode || t.sync_mode === "independent") &&
                              t.id !== (a.team_id || null) &&
                              !agents.some((x) => x.team_id === t.id && x.phone === a.phone),
                          )
                          .map((t) => ({ id: t.id, label: `${t.name} (/${t.slug})` })),
                      ]
                    : [];

                  const isBeingEditedHere = !isMirrored && editing?.id === a.id;

                  return (
                    <React.Fragment key={`${scopeKey}-${a.id}`}>
                      <tr
                        draggable={!isMirrored}
                        onDragStart={!isMirrored ? (e) => handleDragStart(e, a.id) : undefined}
                        onDragEnd={!isMirrored ? handleDragEnd : undefined}
                        onDragOver={!isMirrored ? (e) => handleDragOverRow(e, a.id) : undefined}
                        onDrop={!isMirrored ? (e) => handleDropOnRow(e, teamId, a.id) : undefined}
                        className={`team-agent-row ${!isMirrored ? "is-draggable" : ""} ${isDragging ? "dragging" : ""} ${dropIndicator} ${isReceivingNow ? "is-receiving-now" : ""} ${!a.active ? "is-paused-row" : ""}`}
                      >
                        <td>
                          <div className="order-cell">
                            {!isMirrored && <span className="drag-grip" aria-hidden="true">⋮⋮</span>}
                            <span className={`order-rank ${idx === 0 ? "is-first" : ""}`}>
                              {idx + 1}º
                            </span>
                            {!isMirrored && (
                              <div className="order-step-group">
                                <button
                                  type="button"
                                  className="order-step-btn"
                                  disabled={idx === 0}
                                  onClick={() => nudgeAgentOrder(a.id, -1)}
                                  title="Subir na ordem"
                                  aria-label={`Subir ${a.name} na ordem`}
                                >
                                  ↑
                                </button>
                                <button
                                  type="button"
                                  className="order-step-btn"
                                  disabled={idx === list.length - 1}
                                  onClick={() => nudgeAgentOrder(a.id, 1)}
                                  title="Descer na ordem"
                                  aria-label={`Descer ${a.name} na ordem`}
                                >
                                  ↓
                                </button>
                              </div>
                            )}
                          </div>
                        </td>

                        <td>
                          <div className="agent-primary-name">
                            <span>{a.name}</span>
                            {isReceivingNow && queueInfo?.receivingNow && (
                              <span className="agent-turn-tag">
                                {queueInfo.batchSize > 1
                                  ? `Na vez (${queueInfo.receivingNow.usedInBatch}/${queueInfo.batchSize})`
                                  : "Na vez"}
                              </span>
                            )}
                            {isNextUp && <span className="agent-next-tag">Próximo</span>}
                            {isNewUnsaved && <span className="agent-unsaved-note">(Novo — salve)</span>}
                          </div>
                          <div className="agent-phone-mono">{formatDisplayPhone(a.phone)}</div>
                          {shareCount > 1 && (
                            <div className="agent-shared-note">Ativo em {shareCount} equipes/links</div>
                          )}
                        </td>

                        <td>
                          <div className="agent-link-cell">
                            <code className="agent-link-code">/atendimento{a.position}</code>
                            <button
                              type="button"
                              className={`btn-sm ${isCopiedAgent ? "btn-copied" : ""}`}
                              onClick={() => copyLink(agentLink, `ag-${scopeKey}-${a.id}`)}
                            >
                              {isCopiedAgent ? "Copiado" : "Copiar"}
                            </button>
                            <a
                              href={`/atendimento${a.position}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="panel-link-btn btn-sm"
                            >
                              Abrir ↗
                            </a>
                          </div>
                        </td>

                        <td className="agent-counts-cell">
                          <div className="agent-counts-today">Hoje: {todayTotal}</div>
                          <div className="agent-counts-period">
                            {counts?.new_clients ?? 0} atend. · {counts?.deliveries ?? 0} encam.
                          </div>
                        </td>

                        <td>
                          <span className={a.active ? "status-label-active" : "status-label-paused"}>
                            {a.active ? "Ativo" : "Pausado"}
                          </span>
                        </td>

                        <td>
                          {isMirrored ? (
                            <span style={{ fontSize: 12, color: "#94a3b8" }}>
                              Espelhado do Site Principal
                            </span>
                          ) : (
                            <div className="agent-actions-cell">
                              {teams.some((t) => !t.sync_mode || t.sync_mode === "independent") && (
                                <select
                                  aria-label={`Mover ${a.name} para equipe`}
                                  value={a.team_id || ""}
                                  onChange={(e) => moveAgentToTeam(a.id, e.target.value || null)}
                                >
                                  <option value="">Site Principal (/)</option>
                                  {teams
                                    .filter((t) => !t.sync_mode || t.sync_mode === "independent" || t.id === a.team_id)
                                    .map((t) => (
                                      <option key={t.id} value={t.id}>
                                        Mover p/ {t.name}
                                      </option>
                                    ))}
                                </select>
                              )}
                              {copyTargets.length > 0 && (
                                <select
                                  aria-label={`Copiar ${a.name} para outra equipe`}
                                  value=""
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    if (!val) return;
                                    copyAgentToTeam(a.id, val === "__general__" ? null : val);
                                  }}
                                >
                                  <option value="" disabled>
                                    + Copiar p/…
                                  </option>
                                  {copyTargets.map((ct) => (
                                    <option key={ct.id} value={ct.id}>
                                      {ct.label}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <button
                                type="button"
                                className="btn-sm"
                                onClick={() => startQuickEdit(a)}
                              >
                                Editar
                              </button>
                              <button
                                type="button"
                                className="btn-sm"
                                onClick={() => toggleAgentActive(a)}
                              >
                                {a.active ? "Pausar" : "Ativar"}
                              </button>
                              <button
                                type="button"
                                className="btn-sm danger"
                                onClick={() => deleteAgentStage(a)}
                              >
                                Excluir
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                      {isBeingEditedHere && (
                        <tr className="team-inline-edit-row">
                          <td colSpan={6}>
                            <form
                              className="team-inline-edit-fields"
                              onSubmit={(e) => {
                                e.preventDefault();
                                stageSaveEditedAgent();
                              }}
                            >
                              <input
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                placeholder="Nome do atendente"
                                required
                                maxLength={80}
                              />
                              <input
                                inputMode="tel"
                                value={editPhone}
                                onChange={(e) => setEditPhone(e.target.value)}
                                placeholder="WhatsApp com DDD"
                                required
                                maxLength={30}
                              />
                              <select
                                value={editTeamId}
                                onChange={(e) => setEditTeamId(e.target.value)}
                              >
                                <option value="">Site Principal (/)</option>
                                {teams
                                  .filter((t) => !t.sync_mode || t.sync_mode === "independent")
                                  .map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {t.name} (/{t.slug})
                                    </option>
                                  ))}
                              </select>
                              <button type="submit" className="btn-sm primary">
                                Aplicar
                              </button>
                              <button type="button" className="btn-sm ghost" onClick={resetEditAgent}>
                                Cancelar
                              </button>
                            </form>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {!isMirrored && (
          <form
            className="team-inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              stageQuickAddAgent(scopeKey, teamId);
            }}
          >
            <span className="team-inline-form-label">+ Adicionar em {title}:</span>
            <input
              placeholder="Nome do atendente"
              value={draft.name}
              onChange={(e) =>
                setQuickAddDrafts((prev) => ({
                  ...prev,
                  [scopeKey]: { ...draft, name: e.target.value },
                }))
              }
              required
              maxLength={80}
            />
            <input
              inputMode="tel"
              placeholder="WhatsApp com DDD (ex: 11999998888)"
              value={draft.phone}
              onChange={(e) =>
                setQuickAddDrafts((prev) => ({
                  ...prev,
                  [scopeKey]: { ...draft, phone: e.target.value },
                }))
              }
              required
              maxLength={30}
            />
            <button type="submit" className="primary btn-sm">
              Adicionar número
            </button>
          </form>
        )}
      </section>
    );
  };

  const renderGeneralWorkspace = () => {
    const savedGeneralKey = sortAgentsByPosition(
      savedSnapshot.agents.filter((a) => !a.team_id),
    )
      .map((a) => `${a.id}:${a.active}:${a.position}`)
      .join("|");
    const currGeneralKey = generalAgents
      .map((a) => `${a.id}:${a.active}:${a.position}`)
      .join("|");
    const isGeneralUnsaved =
      savedSnapshot.batchSize !== batch || savedGeneralKey !== currGeneralKey;

    return renderTeamWorkspace({
      scopeKey: "__general__",
      teamId: null,
      title: "Site Principal (/)",
      urlPath: "/",
      fullUrl: `${origin}/`,
      batchValue: batch,
      onBatchChange: (v) => setBatch(Math.max(1, Math.min(1000, Math.round(v || 1)))),
      statusLabel:
        generalActiveCount > 0
          ? `Online · ${generalActiveCount} ativo${generalActiveCount > 1 ? "s" : ""}`
          : "Sem atendentes ativos",
      statusClass: generalActiveCount > 0 ? "online" : "empty",
      syncMode: "independent",
      isMirrored: false,
      isTeamPaused: false,
      isTeamSavedOnServer: true,
      isUnsaved: isGeneralUnsaved,
      list: generalAgents,
      queueInfo: generalQueue,
    });
  };

  const renderCreatedTeamWorkspace = (t: Team) => {
    const syncMode: SyncMode = t.sync_mode || "independent";
    const isMirrored = syncMode === "general_same" || syncMode === "general_reverse";
    const rawTeamAgents = sortedAgents.filter((a) => a.team_id === t.id);
    const displayAgents =
      syncMode === "general_reverse"
        ? [...generalAgents].reverse()
        : syncMode === "general_same"
        ? generalAgents
        : rawTeamAgents;
    const teamActiveCount = isMirrored
      ? generalActiveCount
      : rawTeamAgents.filter((a) => a.active).length;

    const savedT = savedTeamMap.get(t.id);
    const isTeamSavedOnServer = !!savedT && savedT.slug === t.slug;
    const prevSyncMode: SyncMode = savedT?.sync_mode || "independent";
    const prevTeamKey = sortAgentsByPosition(
      savedSnapshot.agents.filter((sa) =>
        prevSyncMode === "independent" ? sa.team_id === t.id : !sa.team_id,
      ),
    )
      .map((sa) => `${sa.id}:${sa.active}:${sa.position}`)
      .join("|");
    const currTeamKey = sortAgentsByPosition(isMirrored ? generalAgents : rawTeamAgents)
      .map((a) => `${a.id}:${a.active}:${a.position}`)
      .join("|");
    const isTeamUnsaved =
      !savedT ||
      savedT.slug !== t.slug ||
      savedT.name !== t.name ||
      savedT.batch_size !== t.batch_size ||
      savedT.active !== t.active ||
      prevSyncMode !== syncMode ||
      prevTeamKey !== currTeamKey;

    const serverStatus = verifiedTeams[t.id];
    let statusLabel = "";
    let statusClass: "online" | "pending" | "empty" | "paused" = "online";
    if (isTeamUnsaved) {
      statusLabel = "Pendente de salvar";
      statusClass = "pending";
    } else if (!t.active) {
      statusLabel = "Pausada";
      statusClass = "paused";
    } else if (teamActiveCount === 0) {
      statusLabel = "Sem atendentes ativos";
      statusClass = "empty";
    } else {
      statusLabel = serverStatus?.online
        ? `Online · ${teamActiveCount} ativo${teamActiveCount > 1 ? "s" : ""}`
        : `Online · ${teamActiveCount} ativo${teamActiveCount > 1 ? "s" : ""}`;
      statusClass = "online";
    }

    return renderTeamWorkspace({
      scopeKey: t.id,
      teamId: t.id,
      title: `${t.name} (/${t.slug})`,
      urlPath: `/${t.slug}`,
      fullUrl: `${origin}/${t.slug}`,
      batchValue: t.batch_size,
      onBatchChange: (v) => updateTeamBatchStage(t.id, v),
      statusLabel,
      statusClass,
      syncMode,
      isMirrored,
      isTeamPaused: !t.active,
      isTeamSavedOnServer,
      isUnsaved: isTeamUnsaved,
      list: displayAgents,
      queueInfo: stats?.queues?.teams?.[t.id] as QueuePreview | undefined,
      teamObj: t,
    });
  };

  return (
    <main className="attendant-panel">
      <div className="panel-wrap">
        <header className="panel-topbar">
          <div>
            <div className="panel-brand-row">
              <div className="panel-brand">
                ZM <span>SCD</span>
              </div>
            </div>
            <h1>Painel de Atendentes e Equipes</h1>
            <p className="panel-subtitle">
              Números separados por equipe, rodízio ordenado por lote e fila em tempo real
            </p>
          </div>

          {authed && (
            <div className="panel-header-actions">
              <div className="panel-live-controls">
                <button
                  type="button"
                  disabled={refreshingStats || busy}
                  onClick={() => refreshLiveStats(true)}
                  title="Atualizar contadores e quem está na vez agora"
                >
                  {refreshingStats ? "Atualizando…" : "↻ Atualizar"}
                </button>
                <label className="live-toggle-label">
                  <input
                    type="checkbox"
                    checked={autoRefresh}
                    onChange={(e) => setAutoRefresh(e.target.checked)}
                  />
                  <span>Tempo real (5s)</span>
                </label>
                {formattedLastSync && (
                  <span className="live-updated-at">{formattedLastSync}</span>
                )}
              </div>
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={clearHistory}
              >
                Limpar histórico
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() =>
                  run(async () => {
                    await request("logout", "POST", {});
                    setToken("");
                    setAuthed(false);
                    setStats(null);
                    setAgents([]);
                    setTeams([]);
                    resetEditAgent();
                    resetTeamForm();
                  })
                }
              >
                Sair
              </button>
            </div>
          )}
        </header>

        {error && (
          <div role="alert" className="panel-alert">
            {error}
          </div>
        )}
        {notice && (
          <div role="status" className="panel-success">
            {notice}
          </div>
        )}

        {!authChecked ? (
          <div className="panel-card panel-login">
            <h2>Verificando acesso…</h2>
            <p>Conferindo sessão salva neste navegador.</p>
          </div>
        ) : !authed ? (
          <form
            className="panel-card panel-login"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const data = await api("login", "POST", { password });
                const nextToken = data.token || "";
                const config = await api("admin/config", "GET", undefined, nextToken || undefined);
                const totals = await api("admin/stats?period=" + period, "GET", undefined, nextToken || undefined);
                setPassword("");
                tokenRef.current = nextToken;
                setToken(nextToken);
                applyServerSnapshot(config);
                setStats(totals);
                setLastStatsAt(Date.now());
                skipNextStatsEffectRef.current = true;
                setAuthed(true);
                verifyTeamsOnServer(config.teams || []).catch(() => {});
              });
            }}
          >
            <h2>Acesso restrito</h2>
            <p>
              Informe a senha para entrar. Sua sessão ficará salva neste navegador até você clicar em Sair.
            </p>
            <label>
              Senha
              <input
                autoComplete="current-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                maxLength={128}
              />
            </label>
            <button className="primary" disabled={busy}>
              {busy ? "Entrando…" : "Entrar"}
            </button>
          </form>
        ) : (
          <>
            <div
              className={`panel-save-bar ${isDirty ? "is-dirty" : ""}`}
              role="region"
              aria-label="Publicação de alterações"
            >
              <div className="panel-save-status">
                <span className="panel-save-dot" aria-hidden="true" />
                <span>
                  {isDirty
                    ? "Você tem alterações no rascunho — clique em \"Salvar alterações\" para publicar online."
                    : "Tudo salvo e online no momento."}
                </span>
              </div>
              <div className="panel-save-actions">
                {isDirty && (
                  <button type="button" className="ghost" disabled={busy} onClick={discardChanges}>
                    Descartar
                  </button>
                )}
                <button
                  type="button"
                  className={`save-online-btn ${isDirty ? "needs-save" : ""}`}
                  disabled={busy}
                  onClick={publishAllChanges}
                >
                  {busy
                    ? "Salvando…"
                    : isDirty
                    ? "Salvar alterações (Publicar online)"
                    : "Salvar alterações"}
                </button>
              </div>
            </div>

            <div className="panel-metrics">
              {periods.map(([key, label]) => (
                <button
                  type="button"
                  className={`metric-card ${period === key ? "selected" : ""}`}
                  key={key}
                  onClick={() => setPeriod(key)}
                >
                  <span className="metric-card-label">{label}</span>
                  <strong className="metric-card-value">{stats?.totals?.[key] ?? "—"}</strong>
                  <span className="metric-card-sub">atendimentos</span>
                </button>
              ))}
            </div>
            <p className="panel-note">
              Horário de Brasília (São Paulo). Os períodos de 7, 15 e 30 dias incluem hoje. Rodízio em ordem contínua por equipe: números pausados ou recém-adicionados aguardam a vez normal na fila.
            </p>

            {/* Navegação de equipes */}
            <div className="team-nav-bar">
              <div className="team-tabs" role="tablist" aria-label="Filtrar por equipe">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTeamTab === "all"}
                  className={`team-tab-btn ${activeTeamTab === "all" ? "is-active" : ""}`}
                  onClick={() => setActiveTeamTab("all")}
                >
                  Todas as equipes{" "}
                  <span className="team-tab-count">({1 + teams.length})</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTeamTab === "__general__"}
                  className={`team-tab-btn ${activeTeamTab === "__general__" ? "is-active" : ""}`}
                  onClick={() => setActiveTeamTab("__general__")}
                >
                  Site Principal (/){" "}
                  <span className="team-tab-count">
                    {generalActiveCount}/{generalAgents.length}
                  </span>
                </button>
                {teams.map((t) => {
                  const sm: SyncMode = t.sync_mode || "independent";
                  const mirrored = sm === "general_same" || sm === "general_reverse";
                  const countPool = mirrored
                    ? generalAgents
                    : sortedAgents.filter((a) => a.team_id === t.id);
                  const activeCnt = countPool.filter((a) => a.active).length;
                  return (
                    <button
                      type="button"
                      key={t.id}
                      role="tab"
                      aria-selected={activeTeamTab === t.id}
                      className={`team-tab-btn ${activeTeamTab === t.id ? "is-active" : ""}`}
                      onClick={() => setActiveTeamTab(t.id)}
                    >
                      {t.name}{" "}
                      <span className="team-tab-count">
                        {activeCnt}/{countPool.length}
                      </span>
                      {sm === "general_reverse" && (
                        <span className="team-tab-mode"> ⇄ Inverso</span>
                      )}
                      {sm === "general_same" && (
                        <span className="team-tab-mode"> = Espelho</span>
                      )}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                className="primary"
                onClick={() => {
                  if (teamEditorOpen && !editingTeam) {
                    resetTeamForm();
                  } else {
                    setEditingTeam(null);
                    setTeamName("");
                    setTeamSlug("");
                    setTeamSlugTouched(false);
                    setTeamBatch(1);
                    setTeamSyncMode("independent");
                    setTeamEditorOpen(true);
                  }
                }}
              >
                {teamEditorOpen && !editingTeam ? "Fechar formulário" : "+ Nova equipe"}
              </button>
            </div>

            {teamEditorOpen && (
              <section className="team-editor-card">
                <div className="team-editor-header">
                  <h2>{editingTeam ? `Editar equipe: ${editingTeam.name}` : "Criar nova equipe"}</h2>
                  <button type="button" className="btn-sm ghost" onClick={resetTeamForm}>
                    Fechar
                  </button>
                </div>
                <form
                  className="team-editor-grid"
                  onSubmit={(e) => {
                    e.preventDefault();
                    stageSaveTeam();
                  }}
                >
                  <label>
                    Nome da equipe
                    <input
                      placeholder="Ex: Equipe 2, Equipe 3, Consignado"
                      value={teamName}
                      onChange={(e) => {
                        const val = e.target.value;
                        setTeamName(val);
                        if (!teamSlugTouched && !editingTeam) {
                          setTeamSlug(suggestTeamSlug(val));
                        }
                      }}
                      required
                      maxLength={80}
                    />
                  </label>
                  <label>
                    URL ({origin}/{teamSlug || "equipe2"})
                    <input
                      placeholder="equipe2"
                      value={teamSlug}
                      onChange={(e) => {
                        setTeamSlugTouched(true);
                        setTeamSlug(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ""));
                      }}
                      required
                      maxLength={49}
                    />
                  </label>
                  <label>
                    Lote (por vez)
                    <input
                      type="number"
                      min={1}
                      max={1000}
                      value={teamBatch}
                      onChange={(e) => setTeamBatch(Number(e.target.value))}
                    />
                  </label>
                  <label>
                    Origem dos números
                    <select
                      value={teamSyncMode}
                      onChange={(e) => setTeamSyncMode(e.target.value as SyncMode)}
                    >
                      <option value="independent">Lista própria (manual)</option>
                      <option value="general_reverse">Espelho do Site Principal (de trás pra frente)</option>
                      <option value="general_same">Espelho do Site Principal (mesma ordem)</option>
                    </select>
                  </label>
                  <div className="team-editor-actions">
                    <button type="submit" className="primary">
                      {editingTeam ? "Aplicar" : "Criar equipe"}
                    </button>
                  </div>
                </form>
              </section>
            )}

            {/* Equipes estritamente separadas */}
            <div className="team-workspaces">
              {(activeTeamTab === "all" || activeTeamTab === "__general__") && renderGeneralWorkspace()}
              {teams
                .filter((t) => activeTeamTab === "all" || activeTeamTab === t.id)
                .map((t) => renderCreatedTeamWorkspace(t))}
            </div>

            {!!stats?.agents?.some((a: any) => a.deleted) && (
              <section className="panel-card" style={{ marginTop: 22 }}>
                <h2 style={{ fontSize: 15, margin: "0 0 10px", color: "#f8fafc" }}>
                  Histórico de atendentes excluídos
                </h2>
                {stats.agents
                  .filter((a: any) => a.deleted)
                  .map((a: any) => (
                    <p key={a.id} style={{ fontSize: 12, color: "#94a3b8", margin: "4px 0" }}>
                      {a.name}: {a.new_clients} atendimentos iniciados · {a.deliveries}{" "}
                      encaminhamentos no período.
                    </p>
                  ))}
              </section>
            )}
          </>
        )}
      </div>
    </main>
  );
}
