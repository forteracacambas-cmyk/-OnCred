import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type ApiRequestOptions } from "../utils/atendimento";
import { INSTITUTIONAL_DATA } from "../config/creditConfig";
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

type LeadRecord = {
  id: string;
  visitor_id: string;
  agent_id: string;
  created_at: number;
  first_delivery: number;
  copied_at: number | null;
  client_name: string | null;
  client_phone: string | null;
  client_profile: string | null;
  sim_amount: number | null;
  sim_term: number | null;
  sim_installment: number | null;
  team_id: string | null;
  route_source: string | null;
  agent_name: string;
  agent_phone: string;
  agent_deleted?: number;
  team_name?: string | null;
  team_slug?: string | null;
};

const periods = [
  ["today", "Hoje"],
  ["yesterday", "Ontem"],
  ["7", "7 dias"],
  ["15", "15 dias"],
  ["30", "30 dias"],
  ["total", "Total"],
  ["custom", "Personalizado"],
] as const;

const SP_TODAY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const LEAD_DATETIME_FORMATTER = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

const LEAD_SHORTTIME_FORMATTER = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

const LAST_SYNC_FORMATTER = new Intl.DateTimeFormat("pt-BR", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

const BRL_CURRENCY_FORMATTER = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function isAbortError(err: any): boolean {
  return Boolean(err && (err.isAbort === true || err.name === "AbortError"));
}

function spTodayIso(): string {
  try {
    return SP_TODAY_FORMATTER.format(Date.now());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatBrDate(iso: string | null | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function formatLeadDateTime(ts: number): string {
  if (!ts) return "—";
  try {
    return LEAD_DATETIME_FORMATTER.format(ts);
  } catch {
    return new Date(ts).toLocaleString("pt-BR");
  }
}

function escapeCsvCell(val: unknown): string {
  let s = String(val ?? "");
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

function formatCurrencyBrl(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "";
  return BRL_CURRENCY_FORMATTER.format(value);
}

function formatLeadShortTime(ts: number | null | undefined): string {
  if (!ts) return "";
  try {
    return LEAD_SHORTTIME_FORMATTER.format(ts);
  } catch {
    return new Date(ts).toLocaleString("pt-BR");
  }
}

async function copyTextReliable(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== "undefined") {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      ta.style.top = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    return false;
  }
  return false;
}

function formatLeadsListForWhatsApp(
  rows: LeadRecord[],
  opts?: { agentName?: string; teamLabel?: string; periodLabel?: string },
): string {
  const headerTeam = opts?.teamLabel ? ` · ${opts.teamLabel}` : "";
  const headerTarget = opts?.agentName ? ` — ${opts.agentName}` : "";
  const headerPeriod = opts?.periodLabel ? ` (${opts.periodLabel})` : "";
  const header = `*Lista de clientes encaminhados${headerTarget}${headerTeam}${headerPeriod}*`;
  const blocks = rows.map((lead, idx) => {
    const name = lead.client_name?.trim() || "Cliente sem cadastro prévio";
    const digits = String(lead.client_phone || "").replace(/\D/g, "");
    const phoneDisplay = digits ? formatDisplayPhone(digits) : "Não informado";
    const amountDisplay = formatCurrencyBrl(lead.sim_amount);
    const instDisplay = formatCurrencyBrl(lead.sim_installment);
    const termDisplay = lead.sim_term ? `${lead.sim_term}x` : "";
    const profileLabel =
      lead.client_profile === "PJ"
        ? "PJ"
        : lead.client_profile === "PF"
        ? "PF"
        : "";

    const lines = [
      `${idx + 1}. *${name}*`,
      `Telefone: ${phoneDisplay}`,
    ];
    if (amountDisplay) {
      lines.push(`Valor: ${amountDisplay}`);
    }
    if (termDisplay && instDisplay) {
      lines.push(`Parcela: ${termDisplay} de ${instDisplay}${profileLabel ? ` (${profileLabel})` : ""}`);
    } else if (instDisplay) {
      lines.push(`Parcela: ${instDisplay}${profileLabel ? ` (${profileLabel})` : ""}`);
    } else if (termDisplay) {
      lines.push(`Prazo: ${termDisplay}${profileLabel ? ` (${profileLabel})` : ""}`);
    } else if (profileLabel) {
      lines.push(`Perfil: ${profileLabel}`);
    }
    lines.push(`Data/Hora: ${formatLeadShortTime(lead.created_at)}`);
    return lines.join("\n");
  });
  return `${header}\n\n${blocks.join("\n\n")}`;
}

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
      "URL da equipe inválida ou reservada. Use letras minúsculas, números, '-' ou '_' (ex: equipe1 até equipe10).",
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

function assignStrictlyIncreasingSlots(rawSlots: number[]): number[] {
  const sorted = [...rawSlots]
    .map((n) => (Number.isInteger(n) && n >= 1 ? n : 1))
    .sort((a, b) => a - b);
  const out: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    out.push(i === 0 ? sorted[i] : Math.max(out[i - 1] + 1, sorted[i]));
  }
  return out;
}

type ConfirmDialogState = {
  title: string;
  message: string;
  confirmLabel: string;
  tone?: "danger" | "primary";
  onConfirm: () => void;
};

function BatchNumberInput({
  value,
  onChange,
  min = 1,
  max = 1000,
  ariaLabel,
  required,
}: {
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  ariaLabel?: string;
  required?: boolean;
}) {
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setText(String(value));
    }
  }, [value, focused]);

  return (
    <input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      aria-label={ariaLabel}
      required={required}
      value={focused ? text : String(value)}
      onFocus={() => {
        setFocused(true);
        setText(String(value));
      }}
      onChange={(e) => {
        const digitsOnly = e.target.value.replace(/\D/g, "").slice(0, 4);
        setText(digitsOnly);
        if (digitsOnly !== "") {
          const parsed = Number(digitsOnly);
          if (Number.isFinite(parsed) && parsed >= min) {
            onChange(Math.max(min, Math.min(max, Math.round(parsed))));
          }
        }
      }}
      onBlur={() => {
        setFocused(false);
        const parsed = Number(text);
        const clamped =
          text !== "" && Number.isFinite(parsed)
            ? Math.max(min, Math.min(max, Math.round(parsed)))
            : min;
        onChange(clamped);
        setText(String(clamped));
      }}
    />
  );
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
    [customStartDate, setCustomStartDate] = useState(() => spTodayIso()),
    [customEndDate, setCustomEndDate] = useState(() => spTodayIso()),
    [appliedCustomRange, setAppliedCustomRange] = useState(() => {
      const today = spTodayIso();
      return { startDate: today, endDate: today };
    }),
    [stats, setStats] = useState<any>(null),
    [copiedLink, setCopiedLink] = useState<string | null>(null),
    [verifiedTeams, setVerifiedTeams] = useState<Record<string, { online: boolean; agentCount: number }>>({}),
    [autoRefresh, setAutoRefresh] = useState(true),
    [refreshingStats, setRefreshingStats] = useState(false),
    [lastStatsAt, setLastStatsAt] = useState<number | null>(null);

  // Top workspace mode & client leads audit state
  const [mainTab, setMainTab] = useState<"teams" | "leads">("teams");
  const [leadsList, setLeadsList] = useState<LeadRecord[]>([]);
  const [leadsTotalCount, setLeadsTotalCount] = useState(0);
  const [leadsLoading, setLeadsLoading] = useState(false);
  const [leadAgentFilter, setLeadAgentFilter] = useState("");
  const [leadTeamFilter, setLeadTeamFilter] = useState("");
  const [leadStatusFilter, setLeadStatusFilter] = useState<"all" | "uncopied" | "copied">("all");
  const [leadSearch, setLeadSearch] = useState("");
  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([]);
  const [markingCopied, setMarkingCopied] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [visibleLeadsCount, setVisibleLeadsCount] = useState(150);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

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

  const mountedRef = useRef(true);
  const refreshInFlightRef = useRef(false);
  const skipNextStatsEffectRef = useRef(false);
  const statsReqIdRef = useRef(0);
  const statsAbortRef = useRef<AbortController | null>(null);
  const leadsReqIdRef = useRef(0);
  const leadsAbortRef = useRef<AbortController | null>(null);
  const verifyReqIdRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const markingCopiedRef = useRef(markingCopied);
  markingCopiedRef.current = markingCopied;
  const confirmDialogRef = useRef(confirmDialog);
  confirmDialogRef.current = confirmDialog;

  const leadFiltersRef = useRef({
    leadAgentFilter,
    leadTeamFilter,
    leadStatusFilter,
    leadSearch,
    mainTab,
  });
  leadFiltersRef.current = {
    leadAgentFilter,
    leadTeamFilter,
    leadStatusFilter,
    leadSearch,
    mainTab,
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      statsAbortRef.current?.abort();
      leadsAbortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!confirmDialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setConfirmDialog(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmDialog]);

  const origin = INSTITUTIONAL_DATA.siteUrl.replace(/\/+$/, "");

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

  const copyLink = async (url: string, id: string) => {
    const ok = await copyTextReliable(url);
    if (!mountedRef.current) return;
    if (!ok) {
      setError("Não foi possível copiar para a área de transferência.");
      return;
    }
    setCopiedLink(id);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCopiedLink(null);
      copyTimerRef.current = null;
    }, 2500);
  };

  const request = useCallback(
    async (
      path: string,
      method = "GET",
      data?: unknown,
      options?: ApiRequestOptions,
    ) => {
      try {
        return await api(
          "admin/" + path,
          method,
          data,
          tokenRef.current || undefined,
          options,
        );
      } catch (e: any) {
        if (e?.status === 401 && mountedRef.current) {
          statsAbortRef.current?.abort();
          leadsAbortRef.current?.abort();
          statsReqIdRef.current++;
          leadsReqIdRef.current++;
          setToken("");
          setAuthed(false);
          setStats(null);
          setAgents([]);
          setTeams([]);
          setLeadsList([]);
          setLeadsTotalCount(0);
          setConfirmDialog(null);
        }
        throw e;
      }
    },
    [],
  );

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
    const reqId = ++verifyReqIdRef.current;
    if (!loadedTeams.length) {
      if (mountedRef.current) setVerifiedTeams({});
      return;
    }
    const entries = await Promise.all(
      loadedTeams.map(async (t) => {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 8000);
        try {
          const res = await fetch(`/api/team?slug=${encodeURIComponent(t.slug)}&_t=${Date.now()}`, {
            cache: "no-store",
            signal: controller.signal,
          });
          if (!res.ok) return [t.id, { online: false, agentCount: 0 }] as const;
          const info = await res.json();
          return [t.id, { online: !!info.online, agentCount: Number(info.agentCount || 0) }] as const;
        } catch {
          return [t.id, { online: false, agentCount: 0 }] as const;
        } finally {
          window.clearTimeout(timer);
        }
      }),
    );
    if (!mountedRef.current || reqId !== verifyReqIdRef.current) return;
    setVerifiedTeams(Object.fromEntries(entries));
  };

  const buildStatsPath = useCallback(
    (p = period, range = appliedCustomRange) => {
      const qs = new URLSearchParams({ period: p });
      if (p === "custom") {
        qs.set("startDate", range.startDate);
        qs.set("endDate", range.endDate);
      }
      return `stats?${qs.toString()}`;
    },
    [period, appliedCustomRange],
  );

  const buildLeadsPath = useCallback(
    (opts?: {
      p?: string;
      range?: { startDate: string; endDate: string };
      agentId?: string;
      teamId?: string;
      status?: "all" | "uncopied" | "copied";
      search?: string;
      limit?: number;
    }) => {
      const p = opts?.p ?? period;
      const range = opts?.range ?? appliedCustomRange;
      const qs = new URLSearchParams({ period: p, limit: String(opts?.limit ?? 1000) });
      if (p === "custom") {
        qs.set("startDate", range.startDate);
        qs.set("endDate", range.endDate);
      }
      const aId = opts?.agentId ?? leadAgentFilter;
      const tId = opts?.teamId ?? leadTeamFilter;
      const st = opts?.status ?? leadStatusFilter;
      const q = (opts?.search ?? leadSearch).trim();
      if (aId) qs.set("agentId", aId);
      if (tId) qs.set("teamId", tId);
      if (st && st !== "all") qs.set("status", st);
      if (q) qs.set("search", q);
      return `leads?${qs.toString()}`;
    },
    [period, appliedCustomRange, leadAgentFilter, leadTeamFilter, leadStatusFilter, leadSearch],
  );

  const fetchFilteredLeads = useCallback(
    async (silent = false) => {
      if (!authed) return;
      leadsAbortRef.current?.abort();
      const controller = new AbortController();
      leadsAbortRef.current = controller;
      const reqId = ++leadsReqIdRef.current;
      const startedToken = tokenRef.current;

      if (!silent) setLeadsLoading(true);
      try {
        const res = await request(buildLeadsPath(), "GET", undefined, {
          signal: controller.signal,
        });
        if (!mountedRef.current || reqId !== leadsReqIdRef.current || tokenRef.current !== startedToken) {
          return;
        }
        setLeadsList(res.leads || []);
        setLeadsTotalCount(Number(res.total || 0));
      } catch (e: any) {
        if (isAbortError(e)) return;
        if (!silent && mountedRef.current && reqId === leadsReqIdRef.current) {
          setError(e.message);
        }
      } finally {
        if (mountedRef.current && reqId === leadsReqIdRef.current) {
          setLeadsLoading(false);
        }
      }
    },
    [authed, buildLeadsPath, request],
  );

  const refresh = async () => {
    statsAbortRef.current?.abort();
    const reqId = ++statsReqIdRef.current;
    const [config, totals] = await Promise.all([
      request("config"),
      request(buildStatsPath()),
    ]);
    if (!mountedRef.current || reqId !== statsReqIdRef.current) return;
    applyServerSnapshot(config);
    setStats(totals);
    setLeadsList(totals.leads || []);
    setLeadsTotalCount(Number(totals.leadsTotal ?? (totals.leads || []).length));
    setLastStatsAt(Date.now());
    verifyTeamsOnServer(config.teams || []).catch(() => {});
  };

  const refreshLiveStats = useCallback(
    async (manual = false) => {
      if (!authed || refreshInFlightRef.current) return;
      if (!manual && (busyRef.current || markingCopiedRef.current || confirmDialogRef.current)) {
        return;
      }
      if (manual) {
        statsAbortRef.current?.abort();
      }
      const controller = new AbortController();
      statsAbortRef.current = controller;
      const reqId = ++statsReqIdRef.current;
      const startedToken = tokenRef.current;
      const snapFilters = leadFiltersRef.current;

      refreshInFlightRef.current = true;
      setRefreshingStats(true);
      try {
        const statsEndpoint = buildStatsPath();
        const shouldFetchConfig = manual && !isDirtyRef.current;
        const shouldFetchLeads = snapFilters.mainTab === "leads";
        const [config, totals, leadsRes] = await Promise.all([
          shouldFetchConfig
            ? request("config", "GET", undefined, { signal: controller.signal })
            : Promise.resolve(null),
          request(statsEndpoint, "GET", undefined, { signal: controller.signal }),
          shouldFetchLeads
            ? request(buildLeadsPath(), "GET", undefined, { signal: controller.signal })
            : Promise.resolve(null),
        ]);
        if (!mountedRef.current || reqId !== statsReqIdRef.current || tokenRef.current !== startedToken) {
          return;
        }
        if (config && !isDirtyRef.current) {
          applyServerSnapshot(config);
          verifyTeamsOnServer(config.teams || []).catch(() => {});
        }
        setStats(totals);
        if (leadsRes) {
          setLeadsList(leadsRes.leads || []);
          setLeadsTotalCount(Number(leadsRes.total || 0));
        } else if (
          !snapFilters.leadAgentFilter &&
          !snapFilters.leadTeamFilter &&
          snapFilters.leadStatusFilter === "all" &&
          !snapFilters.leadSearch.trim()
        ) {
          setLeadsList(totals.leads || []);
          setLeadsTotalCount(Number(totals.leadsTotal ?? (totals.leads || []).length));
        }
        setLastStatsAt(Date.now());
        if (manual) {
          setError("");
          setNotice(
            config
              ? "Contadores e fila atualizados em tempo real."
              : "Contadores ao vivo atualizados (seu rascunho não salvo foi preservado).",
          );
        }
      } catch (e: any) {
        if (!isAbortError(e) && manual && mountedRef.current) {
          setError(e.message);
        }
      } finally {
        refreshInFlightRef.current = false;
        if (mountedRef.current) {
          setRefreshingStats(false);
        }
      }
    },
    [authed, buildStatsPath, buildLeadsPath, request],
  );

  const refreshLiveStatsRef = useRef(refreshLiveStats);
  refreshLiveStatsRef.current = refreshLiveStats;

  useEffect(() => {
    document.title = "Painel de atendentes | ZM SCD";
    document
      .querySelector('meta[name="robots"]')
      ?.setAttribute("content", "noindex,nofollow");
  }, []);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    (async () => {
      try {
        const config = await api("admin/config", "GET", undefined, undefined, {
          signal: controller.signal,
        });
        if (!alive) return;
        const totals = await api("admin/" + buildStatsPath(), "GET", undefined, undefined, {
          signal: controller.signal,
        });
        if (!alive) return;
        applyServerSnapshot(config);
        setStats(totals);
        setLeadsList(totals.leads || []);
        setLeadsTotalCount(Number(totals.leadsTotal ?? (totals.leads || []).length));
        setLastStatsAt(Date.now());
        skipNextStatsEffectRef.current = true;
        setAuthed(true);
        verifyTeamsOnServer(config.teams || []).catch(() => {});
      } catch (e: any) {
        if (!alive || isAbortError(e)) return;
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
      controller.abort();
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
    statsAbortRef.current?.abort();
    const controller = new AbortController();
    statsAbortRef.current = controller;
    const reqId = ++statsReqIdRef.current;
    const startedToken = tokenRef.current;

    request(buildStatsPath(), "GET", undefined, { signal: controller.signal })
      .then((s) => {
        if (!alive || !mountedRef.current || reqId !== statsReqIdRef.current || tokenRef.current !== startedToken) {
          return;
        }
        const cur = leadFiltersRef.current;
        setStats(s);
        if (
          cur.mainTab !== "leads" &&
          !cur.leadAgentFilter &&
          !cur.leadTeamFilter &&
          cur.leadStatusFilter === "all" &&
          !cur.leadSearch.trim()
        ) {
          setLeadsList(s.leads || []);
          setLeadsTotalCount(Number(s.leadsTotal ?? (s.leads || []).length));
        }
        setLastStatsAt(Date.now());
      })
      .catch((e) => {
        if (!alive || !mountedRef.current || isAbortError(e)) return;
        setError(e.message);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [authed, period, appliedCustomRange, buildStatsPath, request]);

  useEffect(() => {
    setVisibleLeadsCount(150);
    if (!authed || mainTab !== "leads") return;
    const timer = window.setTimeout(() => {
      fetchFilteredLeads(false);
    }, leadSearch ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [authed, mainTab, period, appliedCustomRange, leadAgentFilter, leadTeamFilter, leadStatusFilter, leadSearch, fetchFilteredLeads]);

  // Mantém selecionados apenas leads visíveis e ainda não copiados
  useEffect(() => {
    const uncopiedMap = new Set(leadsList.filter((l) => !l.copied_at).map((l) => l.id));
    setSelectedLeadIds((prev) => {
      if (prev.length === 0) return prev;
      const filtered = prev.filter((id) => uncopiedMap.has(id));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [leadsList]);

  useEffect(() => {
    if (!authed || !autoRefresh) return;
    const interval = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      refreshLiveStatsRef.current(false);
    }, 5000);
    const onVis = () => {
      if (!document.hidden) refreshLiveStatsRef.current(false);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [authed, autoRefresh]);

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
      const slots = assignStrictlyIncreasingSlots(currentDestSorted.map((a) => a.position));
      updatedDest.forEach((a, i) => {
        nextPositions.set(a.id, slots[i] ?? i + 1);
      });
    } else if (!targetAgentId) {
      const maxPos = agents.reduce((m, a) => Math.max(m, a.position || 0), 0);
      nextPositions.set(agentId, maxPos + 1);
    } else {
      const existingOtherMax = agents
        .filter((a) => (a.team_id || null) !== targetTeamId && a.id !== agentId)
        .reduce((m, a) => Math.max(m, a.position || 0), 0);
      const rawSlots = [...currentDestSorted.map((a) => a.position), moving.position];
      const slots = assignStrictlyIncreasingSlots(
        rawSlots.map((p) => (p >= 1 ? p : existingOtherMax + 1)),
      );
      updatedDest.forEach((a, i) => {
        nextPositions.set(a.id, slots[i] ?? i + 1);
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

    const reordered = [...colAgents];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(swapIdx, 0, moved);

    const slots = assignStrictlyIncreasingSlots(colAgents.map((a) => a.position));
    const nextPositions = new Map<string, number>();
    reordered.forEach((a, i) => {
      nextPositions.set(a.id, slots[i] ?? i + 1);
    });

    const nextAgents = sortAgentsByPosition(
      agents.map((a) =>
        nextPositions.has(a.id) ? { ...a, position: nextPositions.get(a.id)! } : a,
      ),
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
    setConfirmDialog({
      title: `Remover ${agent.name}?`,
      message: `Remover ${agent.name} desta equipe/distribuição? O histórico anterior será preservado após clicar em "Salvar alterações".`,
      confirmLabel: "Remover do rascunho",
      tone: "danger",
      onConfirm: () => {
        setError("");
        setAgents((prev) => prev.filter((a) => a.id !== agent.id));
        if (editing?.id === agent.id) resetEditAgent();
        setNotice(`${agent.name} marcado para remoção. Clique em "Salvar alterações" para confirmar online.`);
      },
    });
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
    setConfirmDialog({
      title: `Excluir a equipe "${t.name}"?`,
      message: `Excluir a equipe "${t.name}"? Números exclusivos dela voltarão para o Site Principal; cópias já existentes no Site Principal serão apenas removidas desta equipe.`,
      confirmLabel: "Excluir equipe",
      tone: "danger",
      onConfirm: () => {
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
      },
    });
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
      statsAbortRef.current?.abort();
      const reqId = ++statsReqIdRef.current;
      const cleanBatch = Math.max(1, Math.min(1000, Math.round(Number(batch) || 1)));
      const saved = await request(
        "save",
        "POST",
        {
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
        },
        { timeoutMs: 25000 },
      );
      if (!mountedRef.current) return;
      resetEditAgent();
      resetTeamForm();
      applyServerSnapshot({
        batchSize: saved.batchSize,
        agents: saved.agents,
        teams: saved.teams,
      });
      const totals = await request(buildStatsPath());
      if (!mountedRef.current || reqId !== statsReqIdRef.current) return;
      setStats(totals);
      if (leadFiltersRef.current.mainTab === "leads") {
        fetchFilteredLeads(true);
      }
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
    setConfirmDialog({
      title: "Limpar todo o histórico?",
      message:
        "Todos os atendimentos, encaminhamentos, dados de clientes e contadores do painel serão zerados permanentemente.",
      confirmLabel: "Limpar histórico",
      tone: "danger",
      onConfirm: () => {
        run(async () => {
          statsAbortRef.current?.abort();
          leadsAbortRef.current?.abort();
          statsReqIdRef.current++;
          leadsReqIdRef.current++;
          await request("clear-history", "POST", {});
          if (!mountedRef.current) return;
          setSelectedLeadIds([]);
          setLeadAgentFilter("");
          setLeadTeamFilter("");
          setLeadSearch("");
          setLeadsList([]);
          setLeadsTotalCount(0);
          await refresh();
          setNotice("Histórico limpo com sucesso! Nenhum registro restante no painel.");
        });
      },
    });
  };

  const applyCustomPeriod = () => {
    setError("");
    if (!customStartDate || !customEndDate) {
      setError("Escolha a data inicial e a data final.");
      return;
    }
    if (customStartDate > customEndDate) {
      setError("A data inicial não pode ser maior que a data final.");
      return;
    }
    setAppliedCustomRange({ startDate: customStartDate, endDate: customEndDate });
    setPeriod("custom");
  };

  const openAgentLeads = (agentId: string, channelKey?: string) => {
    setSelectedLeadIds([]);
    setLeadAgentFilter(agentId);
    if (channelKey !== undefined) {
      setLeadTeamFilter(channelKey);
    }
    setMainTab("leads");
  };

  const toggleSelectLead = (lead: LeadRecord) => {
    if (lead.copied_at) return;
    setSelectedLeadIds((prev) =>
      prev.includes(lead.id) ? prev.filter((id) => id !== lead.id) : [...prev, lead.id],
    );
  };

  const toggleSelectAllUncopied = () => {
    const selectableIds = leadsList.filter((l) => !l.copied_at).map((l) => l.id);
    if (selectableIds.length === 0) return;
    const selectedSet = new Set(selectedLeadIds);
    const allSelected = selectableIds.every((id) => selectedSet.has(id));
    setSelectedLeadIds(allSelected ? [] : selectableIds);
  };

  const copySelectedLeadsForWhatsApp = async () => {
    if (markingCopied) return;
    const selectedSet = new Set(selectedLeadIds);
    const rowsToCopy = leadsList.filter((l) => selectedSet.has(l.id) && !l.copied_at);
    if (rowsToCopy.length === 0) {
      setError("Selecione pelo menos um cliente ainda não copiado.");
      return;
    }

    setError("");
    setNotice("");
    const activePeriodLabel =
      period === "custom"
        ? `${formatBrDate(appliedCustomRange.startDate)} a ${formatBrDate(appliedCustomRange.endDate)}`
        : periods.find(([k]) => k === period)?.[1] || "Hoje";
    const activeAgentName = leadAgentFilter
      ? stats?.agents?.find((x: any) => x.id === leadAgentFilter)?.name
      : undefined;
    const activeTeamLabel =
      leadTeamFilter === "__general__"
        ? "Site Principal (/)"
        : leadTeamFilter === "__direct__"
        ? "Link direto (/atendimento)"
        : leadTeamFilter
        ? teams.find((t) => t.id === leadTeamFilter)?.name
        : undefined;

    const text = formatLeadsListForWhatsApp(rowsToCopy, {
      agentName: activeAgentName,
      teamLabel: activeTeamLabel,
      periodLabel: activePeriodLabel,
    });

    const copiedOk = await copyTextReliable(text);
    if (!copiedOk) {
      setError("Não foi possível acessar a área de transferência do navegador. Tente novamente.");
      return;
    }

    setMarkingCopied(true);
    try {
      statsAbortRef.current?.abort();
      leadsAbortRef.current?.abort();
      const reqId = ++statsReqIdRef.current;
      leadsReqIdRef.current++;
      const idsToMark = rowsToCopy.map((r) => r.id);
      const res = await request("leads/mark-copied", "POST", {
        leadIds: idsToMark,
        copied: true,
      });
      if (!mountedRef.current) return;
      const markedSet = new Set<string>(res.updatedIds || idsToMark);
      const ts = Number(res.copiedAt || Date.now());
      setLeadsList((prev) => {
        const updated = prev.map((l) =>
          markedSet.has(l.id) ? { ...l, copied_at: l.copied_at ?? ts } : l,
        );
        return leadStatusFilter === "uncopied"
          ? updated.filter((l) => !l.copied_at)
          : updated;
      });
      setSelectedLeadIds([]);
      const totals = await request(buildStatsPath());
      if (!mountedRef.current || reqId !== statsReqIdRef.current) return;
      setStats(totals);
      setNotice(
        `${rowsToCopy.length} cliente${rowsToCopy.length === 1 ? "" : "s"} copiado${rowsToCopy.length === 1 ? "" : "s"} para enviar no WhatsApp! Já marcado${rowsToCopy.length === 1 ? "" : "s"} como copiado${rowsToCopy.length === 1 ? "" : "s"} (não será selecionado novamente).`,
      );
    } catch (e: any) {
      if (mountedRef.current && !isAbortError(e)) {
        setError(
          e.message ||
            "A lista foi copiada, mas houve falha ao registrar como já copiado no servidor.",
        );
      }
    } finally {
      if (mountedRef.current) setMarkingCopied(false);
    }
  };

  const restoreCopiedLead = async (lead: LeadRecord) => {
    if (markingCopied) return;
    setMarkingCopied(true);
    setError("");
    setNotice("");
    try {
      statsAbortRef.current?.abort();
      leadsAbortRef.current?.abort();
      const reqId = ++statsReqIdRef.current;
      leadsReqIdRef.current++;
      await request("leads/mark-copied", "POST", {
        leadIds: [lead.id],
        copied: false,
      });
      if (!mountedRef.current) return;
      setLeadsList((prev) => {
        const updated = prev.map((l) =>
          l.id === lead.id ? { ...l, copied_at: null } : l,
        );
        return leadStatusFilter === "copied"
          ? updated.filter((l) => !!l.copied_at)
          : updated;
      });
      const totals = await request(buildStatsPath());
      if (!mountedRef.current || reqId !== statsReqIdRef.current) return;
      setStats(totals);
      setNotice(`Cliente "${lead.client_name || "sem nome"}" voltou para a fila de seleção.`);
    } catch (e: any) {
      if (mountedRef.current && !isAbortError(e)) {
        setError(e.message || "Erro ao reativar cliente para cópia.");
      }
    } finally {
      if (mountedRef.current) setMarkingCopied(false);
    }
  };

  const exportLeadsCsv = async () => {
    if (exportingCsv) return;
    setExportingCsv(true);
    setError("");
    try {
      const res = await request(buildLeadsPath({ limit: 5000 }), "GET", undefined, {
        timeoutMs: 30000,
      });
      const rows: LeadRecord[] = res.leads || [];
      if (rows.length === 0) {
        setError("Não há clientes para exportar neste filtro/período.");
        return;
      }
      const header = [
        "Data/Hora (Brasilia)",
        "Nome do Cliente",
        "WhatsApp do Cliente",
        "Perfil",
        "Valor Solicitado",
        "Parcelas",
        "Valor da Parcela",
        "Atendente Destino",
        "WhatsApp Atendente",
        "Origem / Equipe",
        "Status Cópia",
      ];
      const lines = [
        header.map(escapeCsvCell).join(";"),
        ...rows.map((r) => {
          const originLabel =
            r.route_source === "direct"
              ? "Link direto"
              : r.team_name
              ? `${r.team_name} (/${r.team_slug || ""})`
              : "Site Principal (/)";
          return [
            formatLeadDateTime(r.created_at),
            r.client_name || "Sem nome (anterior)",
            r.client_phone ? formatDisplayPhone(r.client_phone) : "",
            r.client_profile || "",
            formatCurrencyBrl(r.sim_amount),
            r.sim_term ? `${r.sim_term}x` : "",
            formatCurrencyBrl(r.sim_installment),
            r.agent_name,
            formatDisplayPhone(r.agent_phone),
            originLabel,
            r.copied_at ? `Copiado em ${formatLeadDateTime(r.copied_at)}` : "Pendente",
          ]
            .map(escapeCsvCell)
            .join(";");
        }),
      ];
      const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
        type: "text/csv;charset=utf-8;",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `clientes-zmscd-${spTodayIso()}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setNotice(`Exportação concluída (${rows.length} registros).`);
    } catch (e: any) {
      setError(e.message || "Erro ao exportar CSV.");
    } finally {
      setExportingCsv(false);
    }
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
    try {
      return LAST_SYNC_FORMATTER.format(lastStatsAt);
    } catch {
      return "";
    }
  }, [lastStatsAt]);

  const sortedAgents = useMemo(() => sortAgentsByPosition(agents), [agents]);
  const generalAgents = useMemo(() => sortedAgents.filter((a) => !a.team_id), [sortedAgents]);
  const generalActiveCount = useMemo(
    () => generalAgents.filter((a) => a.active).length,
    [generalAgents],
  );
  const generalQueue: QueuePreview | undefined = stats?.queues?.general;

  type ChannelAgentCard = {
    id: string;
    name: string;
    phone: string;
    active: number;
    deleted: number;
    new_clients: number;
    uncopied_leads: number;
    identified_leads: number;
  };
  type ChannelGroup = {
    key: string;
    title: string;
    shortLabel: string;
    urlPath: string;
    modeNote: string;
    pausedTeam: boolean;
    totalClients: number;
    totalUncopied: number;
    totalIdentified: number;
    agents: ChannelAgentCard[];
  };

  const statsAgents: any[] = stats?.agents || [];
  const leadChannelGroups = useMemo<ChannelGroup[]>(() => {
    const channelRows: any[] = stats?.channelAgentStats || [];
    const channelRowMap = new Map<string, any>();
    for (const row of channelRows) {
      channelRowMap.set(`${row.channel_key}::${row.agent_id}`, row);
    }

    const buildAgentCardsForChannel = (
      channelKey: string,
      basePool: any[],
    ): ChannelAgentCard[] => {
      const seenIds = new Set<string>();
      const result: ChannelAgentCard[] = [];
      for (const base of basePool) {
        if (seenIds.has(base.id)) continue;
        seenIds.add(base.id);
        const row = channelRowMap.get(`${channelKey}::${base.id}`);
        if (base.deleted && !row) continue;
        result.push({
          id: base.id,
          name: base.name,
          phone: base.phone,
          active: Number(base.active ?? 1),
          deleted: Number(base.deleted ?? 0),
          new_clients: Number(row?.new_clients ?? 0),
          uncopied_leads: Number(row?.uncopied_leads ?? 0),
          identified_leads: Number(row?.identified_leads ?? 0),
        });
      }
      for (const row of channelRows) {
        if (row.channel_key !== channelKey) continue;
        if (seenIds.has(row.agent_id)) continue;
        seenIds.add(row.agent_id);
        result.push({
          id: row.agent_id,
          name: row.agent_name || "Atendente",
          phone: row.agent_phone || "",
          active: Number(row.agent_active ?? 0),
          deleted: Number(row.agent_deleted ?? 0),
          new_clients: Number(row.new_clients ?? 0),
          uncopied_leads: Number(row.uncopied_leads ?? 0),
          identified_leads: Number(row.identified_leads ?? 0),
        });
      }
      return result;
    };

    const generalBasePool = statsAgents.filter((a) => !a.team_id);
    const groups: ChannelGroup[] = [];

    const generalCards = buildAgentCardsForChannel("__general__", generalBasePool);
    groups.push({
      key: "__general__",
      title: "Site Principal",
      shortLabel: "Site Principal",
      urlPath: "/",
      modeNote: "",
      pausedTeam: false,
      totalClients: generalCards.reduce((acc, x) => acc + x.new_clients, 0),
      totalUncopied: generalCards.reduce((acc, x) => acc + x.uncopied_leads, 0),
      totalIdentified: generalCards.reduce((acc, x) => acc + x.identified_leads, 0),
      agents: generalCards,
    });

    const activeTeamIds = new Set<string>();
    for (const t of teams) {
      activeTeamIds.add(t.id);
      const sm = (t.sync_mode || "independent") as SyncMode;
      const isMirroredTeam = sm === "general_same" || sm === "general_reverse";
      const teamPool = isMirroredTeam
        ? sm === "general_reverse"
          ? [...generalBasePool].reverse()
          : generalBasePool
        : statsAgents.filter((a) => a.team_id === t.id);
      const cards = buildAgentCardsForChannel(t.id, teamPool);
      const modeNote =
        sm === "general_reverse"
          ? "Espelho invertido do Site Principal"
          : sm === "general_same"
          ? "Espelho do Site Principal"
          : "Lista própria";
      groups.push({
        key: t.id,
        title: t.name,
        shortLabel: t.name,
        urlPath: `/${t.slug}`,
        modeNote,
        pausedTeam: !t.active,
        totalClients: cards.reduce((acc, x) => acc + x.new_clients, 0),
        totalUncopied: cards.reduce((acc, x) => acc + x.uncopied_leads, 0),
        totalIdentified: cards.reduce((acc, x) => acc + x.identified_leads, 0),
        agents: cards,
      });
    }

    const directCards = buildAgentCardsForChannel("__direct__", []).filter(
      (x) => x.new_clients > 0,
    );
    if (directCards.length > 0 || leadTeamFilter === "__direct__") {
      groups.push({
        key: "__direct__",
        title: "Links diretos",
        shortLabel: "Link direto",
        urlPath: "/atendimento",
        modeNote: "Acesso individual por posição",
        pausedTeam: false,
        totalClients: directCards.reduce((acc, x) => acc + x.new_clients, 0),
        totalUncopied: directCards.reduce((acc, x) => acc + x.uncopied_leads, 0),
        totalIdentified: directCards.reduce((acc, x) => acc + x.identified_leads, 0),
        agents: directCards,
      });
    }

    const orphanTeamKeys = Array.from(
      new Set(
        channelRows
          .map((r) => r.channel_key)
          .filter(
            (k) =>
              k &&
              k !== "__general__" &&
              k !== "__direct__" &&
              !activeTeamIds.has(k),
          ),
      ),
    );
    for (const orphanKey of orphanTeamKeys) {
      const cards = buildAgentCardsForChannel(orphanKey, []);
      groups.push({
        key: orphanKey,
        title: "Equipe removida",
        shortLabel: "Equipe removida",
        urlPath: "",
        modeNote: "Histórico preservado",
        pausedTeam: true,
        totalClients: cards.reduce((acc, x) => acc + x.new_clients, 0),
        totalUncopied: cards.reduce((acc, x) => acc + x.uncopied_leads, 0),
        totalIdentified: cards.reduce((acc, x) => acc + x.identified_leads, 0),
        agents: cards,
      });
    }

    return groups;
  }, [statsAgents, stats?.channelAgentStats, teams, leadTeamFilter]);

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
                <BatchNumberInput
                  ariaLabel={`Cliques por atendente em ${title}`}
                  min={1}
                  max={1000}
                  value={batchValue}
                  onChange={onBatchChange}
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
                  const channelRow = (stats?.channelAgentStats || []).find(
                    (c: any) => c.channel_key === scopeKey && c.agent_id === a.id,
                  );
                  const scopedCounts = channelRow || (isMirrored ? null : counts);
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
                          <div className="agent-counts-today">Hoje (fila): {todayTotal}</div>
                          <div className="agent-counts-period">
                            {scopedCounts?.new_clients ?? 0} cliente{(scopedCounts?.new_clients ?? 0) === 1 ? "" : "s"} ·{" "}
                            {scopedCounts?.identified_leads ?? 0} c/ zap
                          </div>
                        </td>

                        <td>
                          <span className={a.active ? "status-label-active" : "status-label-paused"}>
                            {a.active ? "Ativo" : "Pausado"}
                          </span>
                        </td>

                        <td>
                          {isMirrored ? (
                            <div className="agent-actions-cell">
                              <span style={{ fontSize: 12, color: "#94a3b8" }}>
                                Espelhado do Site Principal
                              </span>
                              {!isNewUnsaved && (
                                <button
                                  type="button"
                                  className="btn-sm"
                                  onClick={() => openAgentLeads(a.id, scopeKey)}
                                >
                                  Ver clientes ({scopedCounts?.new_clients ?? 0})
                                </button>
                              )}
                            </div>
                          ) : (
                            <div className="agent-actions-cell">
                              {!isNewUnsaved && (
                                <button
                                  type="button"
                                  className="btn-sm"
                                  onClick={() => openAgentLeads(a.id, scopeKey)}
                                >
                                  Clientes ({scopedCounts?.new_clients ?? 0})
                                </button>
                              )}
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
    } else if (serverStatus && !serverStatus.online) {
      statusLabel = `Verificando publicação (${teamActiveCount} ativo${teamActiveCount > 1 ? "s" : ""})`;
      statusClass = "pending";
    } else {
      statusLabel = `Online · ${teamActiveCount} ativo${teamActiveCount > 1 ? "s" : ""}`;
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
            <h1>Painel de Atendentes e Clientes</h1>
            <p className="panel-subtitle">
              Controle de clientes encaminhados por atendente, datas personalizadas, equipes e rodízio ordenado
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
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    statsAbortRef.current?.abort();
                    leadsAbortRef.current?.abort();
                    statsReqIdRef.current++;
                    leadsReqIdRef.current++;
                    await request("logout", "POST", {});
                    if (!mountedRef.current) return;
                    setToken("");
                    setAuthed(false);
                    setStats(null);
                    setAgents([]);
                    setTeams([]);
                    setLeadsList([]);
                    setLeadsTotalCount(0);
                    setSelectedLeadIds([]);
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
            <span>{error}</span>
            <button
              type="button"
              className="panel-alert-close"
              aria-label="Fechar aviso de erro"
              onClick={() => setError("")}
            >
              ✕
            </button>
          </div>
        )}
        {notice && (
          <div role="status" className="panel-success">
            <span>{notice}</span>
            <button
              type="button"
              className="panel-alert-close"
              aria-label="Fechar notificação"
              onClick={() => setNotice("")}
            >
              ✕
            </button>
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
                statsAbortRef.current?.abort();
                leadsAbortRef.current?.abort();
                const reqId = ++statsReqIdRef.current;
                const data = await api("login", "POST", { password });
                const nextToken = data.token || "";
                const config = await api("admin/config", "GET", undefined, nextToken || undefined);
                const totals = await api("admin/" + buildStatsPath(), "GET", undefined, nextToken || undefined);
                if (!mountedRef.current || reqId !== statsReqIdRef.current) return;
                setPassword("");
                tokenRef.current = nextToken;
                setToken(nextToken);
                applyServerSnapshot(config);
                setStats(totals);
                setLeadsList(totals.leads || []);
                setLeadsTotalCount(Number(totals.leadsTotal ?? (totals.leads || []).length));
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
            <button type="submit" className="primary" disabled={busy}>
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
              {periods.map(([key, label]) => {
                const cardValue =
                  key === "custom"
                    ? period === "custom"
                      ? (stats?.customTotal ?? "—")
                      : "Datas"
                    : (stats?.totals?.[key] ?? "—");
                const cardSub =
                  key === "custom"
                    ? period === "custom" && stats?.startDate && stats?.endDate
                      ? `${formatBrDate(stats.startDate)} → ${formatBrDate(stats.endDate)}`
                      : "escolher período"
                    : "atendimentos";
                return (
                  <button
                    type="button"
                    className={`metric-card ${period === key ? "selected" : ""}`}
                    key={key}
                    onClick={() => setPeriod(key)}
                  >
                    <span className="metric-card-label">{label}</span>
                    <strong className="metric-card-value">{cardValue}</strong>
                    <span className="metric-card-sub">{cardSub}</span>
                  </button>
                );
              })}
            </div>

            {period === "custom" && (
              <form
                className="custom-date-bar"
                onSubmit={(e) => {
                  e.preventDefault();
                  applyCustomPeriod();
                }}
              >
                <div className="custom-date-inputs">
                  <label>
                    Data inicial
                    <input
                      type="date"
                      value={customStartDate}
                      max={customEndDate || undefined}
                      onChange={(e) => setCustomStartDate(e.target.value)}
                      required
                    />
                  </label>
                  <label>
                    Data final
                    <input
                      type="date"
                      value={customEndDate}
                      min={customStartDate || undefined}
                      onChange={(e) => setCustomEndDate(e.target.value)}
                      required
                    />
                  </label>
                  <button type="submit" className="primary">
                    Aplicar período
                  </button>
                </div>
                {stats?.startDate && stats?.endDate && (
                  <div className="custom-date-summary">
                    Período ativo: <strong>{formatBrDate(stats.startDate)}</strong> até{" "}
                    <strong>{formatBrDate(stats.endDate)}</strong> ·{" "}
                    <strong>{stats.customTotal ?? 0}</strong> atendimento
                    {Number(stats.customTotal ?? 0) === 1 ? "" : "s"}
                  </div>
                )}
              </form>
            )}

            <p className="panel-note">
              Horário de Brasília (São Paulo). Os períodos de 7, 15 e 30 dias incluem hoje. Rodízio em ordem contínua por equipe: números pausados ou recém-adicionados aguardam a vez normal na fila.
            </p>

            {/* Navegação principal: Clientes por Atendente vs Equipes e Rodízio */}
            <div className="workspace-mode-bar" role="tablist" aria-label="Modo do painel">
              <button
                type="button"
                role="tab"
                aria-selected={mainTab === "leads"}
                className={`workspace-mode-btn ${mainTab === "leads" ? "is-active" : ""}`}
                onClick={() => setMainTab("leads")}
              >
                <span>Clientes por Atendente</span>
                <span className="workspace-mode-count">
                  {stats?.leadsTotal ?? leadsTotalCount}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mainTab === "teams"}
                className={`workspace-mode-btn ${mainTab === "teams" ? "is-active" : ""}`}
                onClick={() => setMainTab("teams")}
              >
                <span>Equipes e Rodízio</span>
                <span className="workspace-mode-count">{1 + teams.length}</span>
              </button>
            </div>

            {mainTab === "leads" ? (
              (() => {
                const selectedSet = new Set(selectedLeadIds);
                const selectableLeads = leadsList.filter((l) => !l.copied_at);
                const copiedLeadsCount = leadsList.length - selectableLeads.length;
                const allSelectableChecked =
                  selectableLeads.length > 0 &&
                  selectableLeads.every((l) => selectedSet.has(l.id));
                const selectedCount = selectableLeads.filter((l) => selectedSet.has(l.id)).length;
                const renderedLeads = leadsList.slice(0, visibleLeadsCount);

                const visibleChannelGroups = leadTeamFilter
                  ? leadChannelGroups.filter((g) => g.key === leadTeamFilter)
                  : leadChannelGroups;

                const totalAllChannelsClients = leadChannelGroups.reduce(
                  (acc, g) => acc + g.totalClients,
                  0,
                );
                const totalAllChannelsUncopied = leadChannelGroups.reduce(
                  (acc, g) => acc + g.totalUncopied,
                  0,
                );

                const activeTeamGroup = leadTeamFilter
                  ? leadChannelGroups.find((g) => g.key === leadTeamFilter) || null
                  : null;
                const activeAgentObj = leadAgentFilter
                  ? (activeTeamGroup?.agents.find((x) => x.id === leadAgentFilter) ||
                    statsAgents.find((x) => x.id === leadAgentFilter))
                  : null;

                const selectedAgentComposite = leadAgentFilter
                  ? leadTeamFilter
                    ? `${leadTeamFilter}::${leadAgentFilter}`
                    : `__any__::${leadAgentFilter}`
                  : "";

                const selectChannelTab = (nextChannelKey: string) => {
                  setSelectedLeadIds([]);
                  setLeadTeamFilter(nextChannelKey);
                  if (nextChannelKey && leadAgentFilter) {
                    const targetGroup = leadChannelGroups.find((g) => g.key === nextChannelKey);
                    if (targetGroup && !targetGroup.agents.some((ag) => ag.id === leadAgentFilter)) {
                      setLeadAgentFilter("");
                    }
                  }
                };

                return (
                  <section className="leads-workspace" aria-label="Auditoria de clientes por atendente">
                    <div className="leads-section-head">
                      <div>
                        <h2>Clientes encaminhados por equipe e atendente</h2>
                        <p>
                          Os números ficam separados por equipe/canal para não misturar atendimentos. Clique no atendente dentro da equipe desejada para filtrar e copiar a lista do WhatsApp.
                        </p>
                      </div>
                      <div className="leads-period-label">
                        {period === "custom"
                          ? `Período: ${formatBrDate(appliedCustomRange.startDate)} a ${formatBrDate(appliedCustomRange.endDate)}`
                          : `Período: ${periods.find(([k]) => k === period)?.[1] || "Hoje"}`}
                      </div>
                    </div>

                    {/* Abas por Equipe / Canal dentro de Clientes por Atendente */}
                    <div className="leads-channel-bar" role="tablist" aria-label="Filtrar clientes por equipe ou canal">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={leadTeamFilter === ""}
                        className={`team-tab-btn ${leadTeamFilter === "" ? "is-active" : ""}`}
                        onClick={() => selectChannelTab("")}
                      >
                        <span>Todos os canais</span>
                        <span className="team-tab-count">
                          {totalAllChannelsClients || (stats?.leadsTotal ?? leadsTotalCount)}
                        </span>
                        {totalAllChannelsUncopied > 0 && (
                          <span className="leads-channel-pending">
                            · {totalAllChannelsUncopied} p/ copiar
                          </span>
                        )}
                      </button>

                      {leadChannelGroups.map((grp) => (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={leadTeamFilter === grp.key}
                          key={grp.key}
                          className={`team-tab-btn ${leadTeamFilter === grp.key ? "is-active" : ""}`}
                          onClick={() => selectChannelTab(grp.key)}
                        >
                          <span>{grp.title}</span>
                          {grp.urlPath && <span className="leads-channel-slug">{grp.urlPath}</span>}
                          <span className="team-tab-count">{grp.totalClients}</span>
                        </button>
                      ))}
                    </div>

                    {/* Seções separadas por Equipe / Canal */}
                    <div className="lead-team-sections">
                      {visibleChannelGroups.map((grp) => (
                        <div
                          key={grp.key}
                          className={`lead-team-group ${grp.pausedTeam ? "is-paused" : ""}`}
                        >
                          <div className="lead-team-group-head">
                            <div className="lead-team-group-title">
                              <h3>{grp.title}</h3>
                              {grp.urlPath && (
                                <code className="team-url-code">{grp.urlPath}</code>
                              )}
                              {grp.modeNote && (
                                <span className="lead-team-group-mode">{grp.modeNote}</span>
                              )}
                              {grp.pausedTeam && (
                                <span className="team-status-text paused">Pausada</span>
                              )}
                            </div>

                            <div className="lead-team-group-right">
                              <span className="lead-team-group-meta">
                                <strong>{grp.totalClients}</strong> cliente{grp.totalClients === 1 ? "" : "s"} ·{" "}
                                {grp.totalUncopied} p/ copiar · {grp.totalIdentified} c/ WhatsApp
                              </span>
                              <button
                                type="button"
                                className={`btn-sm ${leadTeamFilter === grp.key && !leadAgentFilter ? "primary" : ""}`}
                                onClick={() => {
                                  setSelectedLeadIds([]);
                                  if (leadTeamFilter === grp.key && !leadAgentFilter) {
                                    setLeadTeamFilter("");
                                  } else {
                                    setLeadTeamFilter(grp.key);
                                    setLeadAgentFilter("");
                                  }
                                }}
                              >
                                {leadTeamFilter === grp.key && !leadAgentFilter
                                  ? "Canal selecionado ✓"
                                  : `Ver todos (${grp.totalClients})`}
                              </button>
                            </div>
                          </div>

                          {grp.agents.length === 0 ? (
                            <div className="lead-team-empty">
                              Nenhum atendente cadastrado nesta equipe para o período selecionado.
                            </div>
                          ) : (
                            <div className="lead-agents-grid">
                              {grp.agents.map((ag) => {
                                const isSelected =
                                  leadAgentFilter === ag.id && leadTeamFilter === grp.key;
                                return (
                                  <button
                                    type="button"
                                    key={`${grp.key}-${ag.id}`}
                                    className={`lead-agent-card ${isSelected ? "is-selected" : ""} ${!ag.active || ag.deleted ? "is-muted" : ""}`}
                                    onClick={() => {
                                      setSelectedLeadIds([]);
                                      if (isSelected) {
                                        setLeadAgentFilter("");
                                      } else {
                                        setLeadTeamFilter(grp.key);
                                        setLeadAgentFilter(ag.id);
                                      }
                                    }}
                                  >
                                    <div className="lead-agent-card-top">
                                      <span className="lead-agent-card-name">{ag.name}</span>
                                      <span
                                        className={`lead-agent-card-status ${ag.deleted ? "deleted" : ag.active ? "active" : "paused"}`}
                                      >
                                        {ag.deleted ? "Excluído" : ag.active ? "Ativo" : "Pausado"}
                                      </span>
                                    </div>
                                    <div className="lead-agent-card-phone">
                                      {formatDisplayPhone(ag.phone)}
                                    </div>
                                    <div className="lead-agent-card-bottom">
                                      <div className="lead-agent-card-num">{ag.new_clients}</div>
                                      <div className="lead-agent-card-meta">
                                        <span>{ag.uncopied_leads} p/ copiar</span>
                                        <span>{ag.identified_leads} c/ WhatsApp</span>
                                      </div>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>

                    {/* Filtros + Status + Busca + Exportar CSV */}
                    <div className="leads-toolbar">
                      <label className="leads-filter-field">
                        Canal / Equipe
                        <select
                          value={leadTeamFilter}
                          onChange={(e) => selectChannelTab(e.target.value)}
                        >
                          <option value="">Todas as origens</option>
                          {leadChannelGroups.map((grp) => (
                            <option key={grp.key} value={grp.key}>
                              {grp.title}
                              {grp.urlPath ? ` (${grp.urlPath})` : ""} — {grp.totalClients}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="leads-filter-field">
                        Atendente
                        <select
                          value={selectedAgentComposite}
                          onChange={(e) => {
                            setSelectedLeadIds([]);
                            const raw = e.target.value;
                            if (!raw) {
                              setLeadAgentFilter("");
                              return;
                            }
                            const sepIdx = raw.indexOf("::");
                            if (sepIdx !== -1) {
                              const chKey = raw.slice(0, sepIdx);
                              const agId = raw.slice(sepIdx + 2);
                              if (chKey !== "__any__") {
                                setLeadTeamFilter(chKey);
                              }
                              setLeadAgentFilter(agId);
                            } else {
                              setLeadAgentFilter(raw);
                            }
                          }}
                        >
                          <option value="">
                            {activeTeamGroup
                              ? `Todos de ${activeTeamGroup.shortLabel}`
                              : "Todos os atendentes"}
                          </option>
                          {leadAgentFilter && !leadTeamFilter && (
                            <option value={`__any__::${leadAgentFilter}`}>
                              {activeAgentObj?.name || "Selecionado"} (todos os canais)
                            </option>
                          )}
                          {visibleChannelGroups.map((grp) => (
                            <optgroup
                              key={grp.key}
                              label={`${grp.title}${grp.urlPath ? ` (${grp.urlPath})` : ""}`}
                            >
                              {grp.agents.map((ag) => (
                                <option key={`${grp.key}-${ag.id}`} value={`${grp.key}::${ag.id}`}>
                                  {ag.name} ({ag.new_clients} · {ag.uncopied_leads} p/ copiar)
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </label>

                      <label className="leads-filter-field">
                        Situação da cópia
                        <select
                          value={leadStatusFilter}
                          onChange={(e) => {
                            setSelectedLeadIds([]);
                            setLeadStatusFilter(e.target.value as "all" | "uncopied" | "copied");
                          }}
                        >
                          <option value="all">Todos os clientes</option>
                          <option value="uncopied">Somente não copiados</option>
                          <option value="copied">Já copiados (apagados)</option>
                        </select>
                      </label>

                      <label className="leads-filter-field leads-search-field">
                        Buscar cliente ou WhatsApp
                        <input
                          type="search"
                          placeholder="Ex: Maria, 1199999..."
                          value={leadSearch}
                          onChange={(e) => setLeadSearch(e.target.value)}
                          maxLength={80}
                        />
                      </label>

                      <div className="leads-toolbar-actions">
                        {(leadAgentFilter || leadTeamFilter || leadStatusFilter !== "all" || leadSearch) && (
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => {
                              setSelectedLeadIds([]);
                              setLeadAgentFilter("");
                              setLeadTeamFilter("");
                              setLeadStatusFilter("all");
                              setLeadSearch("");
                            }}
                          >
                            Limpar filtros
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={exportingCsv}
                          onClick={exportLeadsCsv}
                        >
                          {exportingCsv ? "Exportando…" : "Exportar CSV"}
                        </button>
                      </div>
                    </div>

                    {/* Barra de Seleção e Cópia em Lote para WhatsApp */}
                    <div className="leads-selection-bar">
                      <div className="leads-selection-left">
                        <button
                          type="button"
                          disabled={selectableLeads.length === 0 || markingCopied}
                          onClick={toggleSelectAllUncopied}
                        >
                          {allSelectableChecked
                            ? "Desmarcar todos"
                            : `Selecionar todos (${selectableLeads.length})`}
                        </button>
                        {selectedCount > 0 && !allSelectableChecked && (
                          <button
                            type="button"
                            className="ghost"
                            disabled={markingCopied}
                            onClick={() => setSelectedLeadIds([])}
                          >
                            Limpar seleção
                          </button>
                        )}
                        <span className="leads-selection-counter">
                          <strong>{selectedCount}</strong> selecionado{selectedCount === 1 ? "" : "s"} ·{" "}
                          {selectableLeads.length} pendente{selectableLeads.length === 1 ? "" : "s"} ·{" "}
                          {copiedLeadsCount} já copiado{copiedLeadsCount === 1 ? "" : "s"}
                        </span>
                      </div>

                      <div className="leads-selection-right">
                        <button
                          type="button"
                          className="primary"
                          disabled={selectedCount === 0 || markingCopied}
                          onClick={copySelectedLeadsForWhatsApp}
                        >
                          {markingCopied
                            ? "Copiando e salvando…"
                            : selectedCount > 0
                            ? `Copiar selecionados p/ WhatsApp (${selectedCount})`
                            : "Copiar selecionados p/ WhatsApp"}
                        </button>
                      </div>
                    </div>

                    <div className="leads-table-meta">
                      <span>
                        {leadsLoading
                          ? "Carregando registros…"
                          : `Mostrando ${leadsList.length} de ${leadsTotalCount} cliente${leadsTotalCount === 1 ? "" : "s"} encaminhado${leadsTotalCount === 1 ? "" : "s"}`}
                      </span>
                      {(activeTeamGroup || leadAgentFilter) && (
                        <span className="leads-active-agent-note">
                          Filtro ativo:{" "}
                          {activeTeamGroup && (
                            <strong>
                              {activeTeamGroup.title}
                              {activeTeamGroup.urlPath ? ` (${activeTeamGroup.urlPath})` : ""}
                            </strong>
                          )}
                          {activeTeamGroup && leadAgentFilter && " · "}
                          {leadAgentFilter && (
                            <strong>{activeAgentObj?.name || "Atendente"}</strong>
                          )}{" "}
                          <button
                            type="button"
                            className="btn-sm ghost"
                            onClick={() => {
                              setSelectedLeadIds([]);
                              setLeadAgentFilter("");
                              setLeadTeamFilter("");
                            }}
                          >
                            Mostrar tudo
                          </button>
                        </span>
                      )}
                    </div>

                    {leadsList.length === 0 ? (
                      <div className="team-empty-state">
                        Nenhum cliente encaminhado encontrado para este filtro e período.
                      </div>
                    ) : (
                      <div className="team-table-wrap">
                        <table className="team-table leads-table">
                          <thead>
                            <tr>
                              <th className="leads-check-col">
                                <input
                                  type="checkbox"
                                  className="lead-checkbox"
                                  aria-label="Selecionar todos os clientes não copiados"
                                  checked={allSelectableChecked}
                                  disabled={selectableLeads.length === 0 || markingCopied}
                                  onChange={toggleSelectAllUncopied}
                                />
                              </th>
                              <th>Data / Hora</th>
                              <th>Nome do Cliente</th>
                              <th>WhatsApp</th>
                              <th>Valor / Parcela</th>
                              <th>Atendente Destino</th>
                              <th>Origem</th>
                            </tr>
                          </thead>
                          <tbody>
                            {renderedLeads.map((lead) => {
                              const clientDigits = String(lead.client_phone || "").replace(/\D/g, "");
                              const isCopiedRow = Boolean(lead.copied_at);
                              const isChecked = !isCopiedRow && selectedSet.has(lead.id);
                              const isCopiedClient = copiedLink === `cl-${lead.id}`;
                              const amountStr = formatCurrencyBrl(lead.sim_amount);
                              const instStr = formatCurrencyBrl(lead.sim_installment);
                              const originLabel =
                                lead.route_source === "direct"
                                  ? "Link direto"
                                  : lead.team_name
                                  ? `${lead.team_name} (/${lead.team_slug || ""})`
                                  : "Site Principal (/)";
                              return (
                                <tr
                                  key={lead.id}
                                  className={`team-agent-row ${isCopiedRow ? "is-copied-lead" : ""} ${isChecked ? "is-selected-lead" : ""}`}
                                >
                                  <td className="leads-check-col">
                                    <input
                                      type="checkbox"
                                      className="lead-checkbox"
                                      aria-label={`Selecionar ${lead.client_name || "cliente"}`}
                                      checked={isChecked}
                                      disabled={isCopiedRow || markingCopied}
                                      title={
                                        isCopiedRow
                                          ? `Já copiado em ${formatLeadShortTime(lead.copied_at)}`
                                          : "Selecionar para copiar na lista do WhatsApp"
                                      }
                                      onChange={() => toggleSelectLead(lead)}
                                    />
                                  </td>
                                  <td className="lead-time-cell">{formatLeadDateTime(lead.created_at)}</td>
                                  <td>
                                    <div className={lead.client_name ? "lead-client-name" : "lead-missing"}>
                                      {lead.client_name || "Sem cadastro prévio"}
                                    </div>
                                    {isCopiedRow && (
                                      <div className="lead-copied-note">
                                        Já copiado em {formatLeadShortTime(lead.copied_at)}
                                      </div>
                                    )}
                                  </td>
                                  <td>
                                    {clientDigits ? (
                                      <div className="lead-phone-cell">
                                        <span className="agent-phone-mono">
                                          {formatDisplayPhone(clientDigits)}
                                        </span>
                                        <button
                                          type="button"
                                          className={`btn-sm ${isCopiedClient ? "btn-copied" : ""}`}
                                          onClick={() => copyLink(clientDigits, `cl-${lead.id}`)}
                                        >
                                          {isCopiedClient ? "Copiado" : "Copiar"}
                                        </button>
                                        <a
                                          href={`https://wa.me/${clientDigits}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="panel-link-btn btn-sm"
                                        >
                                          Chamar ↗
                                        </a>
                                      </div>
                                    ) : (
                                      <span className="lead-missing">—</span>
                                    )}
                                  </td>
                                  <td className="lead-sim-cell">
                                    {amountStr || instStr || lead.sim_term ? (
                                      <>
                                        <div className="lead-sim-amount">
                                          {amountStr || "Simulação"}
                                        </div>
                                        <div className="lead-sim-meta">
                                          {lead.sim_term && instStr
                                            ? `${lead.sim_term}x de ${instStr}`
                                            : instStr
                                            ? `Parcela ${instStr}`
                                            : lead.sim_term
                                            ? `${lead.sim_term}x`
                                            : ""}
                                          {lead.client_profile ? ` · ${lead.client_profile}` : ""}
                                        </div>
                                      </>
                                    ) : (
                                      <span className="lead-missing">—</span>
                                    )}
                                  </td>
                                  <td>
                                    <div className="lead-dest-cell">
                                      <strong>{lead.agent_name}</strong>
                                      <span className="agent-phone-mono">
                                        {formatDisplayPhone(lead.agent_phone)}
                                      </span>
                                      {leadAgentFilter !== lead.agent_id && (
                                        <button
                                          type="button"
                                          className="btn-sm ghost"
                                          onClick={() => {
                                            setSelectedLeadIds([]);
                                            setLeadAgentFilter(lead.agent_id);
                                          }}
                                        >
                                          Filtrar
                                        </button>
                                      )}
                                    </div>
                                  </td>
                                  <td className="lead-origin-cell">
                                    <div className="lead-origin-stack">
                                      <span>{originLabel}</span>
                                      {isCopiedRow && (
                                        <button
                                          type="button"
                                          className="btn-sm ghost"
                                          disabled={markingCopied}
                                          onClick={() => restoreCopiedLead(lead)}
                                          title="Voltar este cliente para a fila se copiou por engano"
                                        >
                                          Reativar
                                        </button>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {leadsList.length > visibleLeadsCount && (
                      <div className="leads-pagination-bar">
                        <span>
                          Mostrando {renderedLeads.length} de {leadsList.length} registros carregados
                        </span>
                        <div className="leads-pagination-actions">
                          <button
                            type="button"
                            className="btn-sm"
                            onClick={() => setVisibleLeadsCount((c) => c + 150)}
                          >
                            Mostrar mais (+150)
                          </button>
                          <button
                            type="button"
                            className="btn-sm ghost"
                            onClick={() => setVisibleLeadsCount(leadsList.length)}
                          >
                            Mostrar todos ({leadsList.length})
                          </button>
                        </div>
                      </div>
                    )}
                  </section>
                );
              })()
            ) : (
              <>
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
                          placeholder="Ex: Equipe 1, Equipe 2 ... Equipe 10"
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
                        URL ({origin}/{teamSlug || "equipe1"})
                        <input
                          placeholder="equipe1"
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
                        <BatchNumberInput
                          min={1}
                          max={1000}
                          value={teamBatch}
                          onChange={setTeamBatch}
                          required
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
                          {a.name}: {a.new_clients} clientes encaminhados · {a.identified_leads ?? 0} com WhatsApp no período.
                        </p>
                      ))}
                  </section>
                )}
              </>
            )}
          </>
        )}
      </div>
      {confirmDialog && (
        <div
          className="panel-modal-backdrop"
          onClick={() => setConfirmDialog(null)}
        >
          <div
            className="panel-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="panel-confirm-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="panel-confirm-title">{confirmDialog.title}</h3>
            <p>{confirmDialog.message}</p>
            <div className="panel-modal-actions">
              <button
                type="button"
                className="ghost"
                onClick={() => setConfirmDialog(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className={confirmDialog.tone === "danger" ? "danger" : "primary"}
                onClick={() => {
                  const action = confirmDialog.onConfirm;
                  setConfirmDialog(null);
                  action();
                }}
              >
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
