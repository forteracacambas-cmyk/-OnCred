export const PIXEL_ID = import.meta.env.VITE_TIKTOK_PIXEL_ID || "DBNB4HJC77U6ITB73GS0";
export const isPanel = () => /^\/painel(?:\/|$)/.test(location.pathname);
declare global {
  interface Window {
    ttq?: any;
    TiktokAnalyticsObject?: string;
  }
}
export function analyticsAllowed() {
  try { return !isPanel() && !!PIXEL_ID && localStorage.getItem("oncred_measurement") === "yes"; }
  catch { return false; }
}
export function loadPixel() {
  if (isPanel() || !analyticsAllowed() || window.ttq) return;
  const q: any = [];
  window.TiktokAnalyticsObject = "ttq";
  window.ttq = q;
  const methods = [
    "page",
    "track",
    "identify",
    "instances",
    "debug",
    "on",
    "off",
    "once",
    "ready",
    "alias",
    "group",
    "enableCookie",
    "disableCookie",
    "holdConsent",
    "revokeConsent",
    "grantConsent",
  ];
  const defer = (obj: any, key: string) => {
    obj[key] = (...args: any[]) => obj.push([key, ...args]);
  };
  methods.forEach((m) => defer(q, m));
  q.instance = (id: string) => {
    const x = q._i[id] || [];
    methods.forEach((m) => defer(x, m));
    return x;
  };
  q.load = (id: string, options: any = {}) => {
    const src = "https://analytics.tiktok.com/i18n/pixel/events.js";
    q._i = q._i || {};
    q._i[id] = [];
    q._i[id]._u = src;
    q._t = q._t || {};
    q._t[id] = Date.now();
    q._o = q._o || {};
    q._o[id] = options;
    const script = document.createElement("script");
    script.async = true;
    script.src = src + "?sdkid=" + id + "&lib=ttq";
    document.head.appendChild(script);
  };
  q.load(PIXEL_ID, { autoConfig: false });
  q.page();
}
export function setAnalyticsConsent(value: boolean) {
  try {
    localStorage.setItem("oncred_measurement", value ? "yes" : "no");
  } catch {}
  if (value) {
    loadPixel();
    window.ttq?.grantConsent?.();
  } else window.ttq?.revokeConsent?.();
  window.dispatchEvent(new Event("oncred_consent"));
}
export interface ApiRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export async function api(
  path: string,
  method = "GET",
  data?: unknown,
  token?: string,
  options?: ApiRequestOptions,
) {
  const timeoutMs =
    typeof options?.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : 15000;
  const controller =
    typeof AbortController === "function" ? new AbortController() : undefined;
  let timedOut = false;

  const onExternalAbort = () => controller?.abort();
  if (controller && options?.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timer =
    controller && typeof globalThis.setTimeout === "function"
      ? globalThis.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;

  let res: Response;
  try {
    res = await fetch("/api/" + path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
      headers: {
        "X-Requested-With": "oncred-panel",
        ...(data !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
    });
  } catch (err: any) {
    if (timer !== undefined) globalThis.clearTimeout(timer);
    if (controller && options?.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
    if (timedOut) {
      throw Object.assign(
        new Error("A conexão com o servidor demorou demais. Tente novamente."),
        { isTimeout: true },
      );
    }
    if (options?.signal?.aborted || err?.name === "AbortError") {
      throw Object.assign(new Error("Requisição cancelada."), {
        name: "AbortError",
        isAbort: true,
      });
    }
    if (err instanceof TypeError) {
      throw new Error("Sem conexão com o servidor (offline). Verifique sua internet e tente novamente.");
    }
    throw err instanceof Error
      ? err
      : new Error("Sem conexão com o servidor (offline). Tente novamente.");
  }

  if (timer !== undefined) globalThis.clearTimeout(timer);
  if (controller && options?.signal) {
    options.signal.removeEventListener("abort", onExternalAbort);
  }

  if (!res.headers.get("Content-Type")?.includes("application/json"))
    throw new Error("Serviço de atendimento ainda não publicado/configurado.");

  let result: any;
  try {
    result = await res.json();
  } catch {
    throw new Error("Resposta inválida do servidor. Tente novamente.");
  }
  if (!res.ok)
    throw Object.assign(new Error(result.error || "Não foi possível salvar."), {
      status: res.status,
    });
  return result;
}
let initialization: Promise<any> | undefined;
export function initVisitor() {
  if (!initialization) {
    const run = () => api("visitor");
    initialization = (
      navigator.locks
        ? navigator.locks.request("oncred-visitor-init", run)
        : run()
    ).catch((e) => {
      initialization = undefined;
      throw e;
    });
  }
  return initialization;
}
export interface ClientLeadInfo {
  name: string;
  phone: string;
  profile?: "PF" | "PJ";
  amount?: number;
  term?: number;
  installment?: number;
}

export function extractBrazilianNationalDigits(raw: string): string {
  let digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("55") && digits.length >= 12) {
    digits = digits.slice(2);
  }
  digits = digits.replace(/^0+/, "");
  return digits.slice(0, 11);
}

export function formatBrazilianNationalPhoneInput(raw: string): string {
  const d = extractBrazilianNationalDigits(raw);
  if (!d) return "";
  if (d.length <= 2) return `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7, 11)}`;
}

export function normalizeBrazilianWhatsApp(raw: string): string {
  const d = extractBrazilianNationalDigits(raw);
  if (!/^[1-9][0-9]\d{8,9}$/.test(d) || /^(\d)\1+$/.test(d) || /^(\d)\1+$/.test(d.slice(2))) {
    throw new Error("Informe um número de WhatsApp brasileiro válido com DDD (ex: 11 99999-8888).");
  }
  return "55" + d;
}

export function formatBrazilianPhoneDisplay(phone: string): string {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("55")) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  if (digits.length === 13 && digits.startsWith("55")) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  return digits ? `+${digits}` : "";
}

let routing = false;
export async function goToWhatsApp(
  message: string,
  fixedAgent?: string,
  fixedTeam?: string,
  client?: ClientLeadInfo,
) {
  if (routing) return;
  routing = true;
  try {
    const payload: Record<string, unknown> = { message, at: Date.now() };
    if (client && client.name?.trim() && client.phone?.trim()) {
      payload.clientName = client.name.trim();
      payload.clientPhone = client.phone.trim();
    }
    if (client?.profile === "PF" || client?.profile === "PJ") {
      payload.clientProfile = client.profile;
    }
    if (typeof client?.amount === "number" && Number.isFinite(client.amount) && client.amount > 0) {
      payload.simAmount = client.amount;
    }
    if (typeof client?.term === "number" && Number.isInteger(client.term) && client.term > 0) {
      payload.simTerm = client.term;
    }
    if (typeof client?.installment === "number" && Number.isFinite(client.installment) && client.installment > 0) {
      payload.simInstallment = Math.round(client.installment * 100) / 100;
    }
    sessionStorage.setItem("oncred_handoff", JSON.stringify(payload));
    const cleanAgent = fixedAgent && !/^[0-9a-f-]{36}$/i.test(fixedAgent.trim()) ? fixedAgent.trim() : undefined;
    const cleanTeam = !cleanAgent && fixedTeam && !/^[0-9a-f-]{36}$/i.test(fixedTeam.trim()) ? fixedTeam.trim() : undefined;

    if (cleanAgent) {
      sessionStorage.setItem("oncred_fixed_agent", cleanAgent);
    } else {
      if (typeof sessionStorage?.removeItem === "function") {
        sessionStorage.removeItem("oncred_fixed_agent");
      } else {
        sessionStorage.setItem("oncred_fixed_agent", "");
      }
    }

    if (cleanTeam) {
      sessionStorage.setItem("oncred_fixed_team", cleanTeam);
    } else {
      if (typeof sessionStorage?.removeItem === "function") {
        sessionStorage.removeItem("oncred_fixed_team");
      } else {
        sessionStorage.setItem("oncred_fixed_team", "");
      }
    }

    const next = new URL("/contato", location.origin);
    next.searchParams.set("atendimento", crypto.randomUUID());
    if (cleanAgent) {
      next.searchParams.set("atendente", cleanAgent);
    } else if (cleanTeam) {
      next.searchParams.set("equipe", cleanTeam);
    }

    const current = new URL(location.href);
    for (const key of ["ttclid", "tt_test_id", "utm_source", "utm_medium", "utm_campaign", "utm_id", "utm_content", "utm_term"]) {
      const value = current.searchParams.get(key);
      if (value) next.searchParams.set(key, value);
    }
    // Preserva atendente ou equipe caso tenha vindo via query param (nunca atendimento como agente)
    const agentParam = current.searchParams.get("atendente") || current.searchParams.get("agente");
    if (agentParam && !next.searchParams.has("atendente") && !/^[0-9a-f-]{36}$/i.test(agentParam.trim())) {
      next.searchParams.set("atendente", agentParam.trim());
    } else if (!next.searchParams.has("atendente") && !next.searchParams.has("equipe")) {
      const teamParam = current.searchParams.get("equipe") || current.searchParams.get("team");
      if (teamParam && !/^[0-9a-f-]{36}$/i.test(teamParam.trim())) {
        next.searchParams.set("equipe", teamParam.trim());
      }
    }
    location.assign(next.pathname + next.search);
  } finally {
    routing = false;
  }
}

export function hasValidRecentHandoff(): boolean {
  try {
    const raw = sessionStorage.getItem("oncred_handoff");
    if (!raw) return false;
    const saved = JSON.parse(raw);
    return !!(
      saved &&
      typeof saved.message === "string" &&
      saved.message.trim().length > 0 &&
      saved.message.length <= 4000 &&
      typeof saved.at === "number" &&
      Date.now() - saved.at >= 0 &&
      Date.now() - saved.at < 30 * 60000
    );
  } catch {
    return false;
  }
}

export function handoffClientInfo(): ClientLeadInfo | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem("oncred_handoff") || "null");
    if (
      !saved ||
      typeof saved.at !== "number" ||
      Date.now() - saved.at < 0 ||
      Date.now() - saved.at >= 30 * 60000
    ) {
      return null;
    }
    const name = typeof saved.clientName === "string" ? saved.clientName.trim() : "";
    const phone = typeof saved.clientPhone === "string" ? saved.clientPhone.replace(/\D/g, "") : "";
    if (name.length >= 2 && /^55[1-9][0-9]\d{8,9}$/.test(phone)) {
      const info: ClientLeadInfo = { name, phone };
      if (saved.clientProfile === "PF" || saved.clientProfile === "PJ") {
        info.profile = saved.clientProfile;
      }
      if (typeof saved.simAmount === "number" && Number.isFinite(saved.simAmount) && saved.simAmount > 0) {
        info.amount = saved.simAmount;
      }
      if (typeof saved.simTerm === "number" && Number.isInteger(saved.simTerm) && saved.simTerm > 0) {
        info.term = saved.simTerm;
      }
      if (typeof saved.simInstallment === "number" && Number.isFinite(saved.simInstallment) && saved.simInstallment > 0) {
        info.installment = saved.simInstallment;
      }
      return info;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveHandoffClientInfo(client: ClientLeadInfo) {
  try {
    const saved = JSON.parse(sessionStorage.getItem("oncred_handoff") || "null") || {};
    const baseMsg =
      typeof saved.message === "string" && saved.message.trim()
        ? saved.message
        : handoffMessage();
    const formattedPhone = formatBrazilianPhoneDisplay(client.phone);
    const hasClientHeader = /(?:^|\n)Nome:\s/i.test(baseMsg);
    const enrichedMsg = hasClientHeader
      ? baseMsg
      : `Nome: ${client.name.trim()}\nWhatsApp: ${formattedPhone}\n${baseMsg}`;
    const nextPayload: Record<string, unknown> = {
      ...saved,
      message: enrichedMsg,
      at: typeof saved.at === "number" ? saved.at : Date.now(),
      clientName: client.name.trim(),
      clientPhone: client.phone.replace(/\D/g, ""),
    };
    if (client.profile === "PF" || client.profile === "PJ") {
      nextPayload.clientProfile = client.profile;
    }
    if (typeof client.amount === "number" && Number.isFinite(client.amount) && client.amount > 0) {
      nextPayload.simAmount = client.amount;
    }
    if (typeof client.term === "number" && Number.isInteger(client.term) && client.term > 0) {
      nextPayload.simTerm = client.term;
    }
    if (typeof client.installment === "number" && Number.isFinite(client.installment) && client.installment > 0) {
      nextPayload.simInstallment = Math.round(client.installment * 100) / 100;
    }
    sessionStorage.setItem("oncred_handoff", JSON.stringify(nextPayload));
  } catch {}
}

export function isValidHandoffId(id: string | null | undefined): boolean {
  return typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id.trim());
}

export function handoffMessage() {
  const fallback = "Olá! Vim pelo site da ZM SCD e gostaria de iniciar uma solicitação para análise de crédito.";
  try {
    const saved = JSON.parse(sessionStorage.getItem("oncred_handoff") || "null");
    if (saved && typeof saved.message === "string" && saved.message.length <= 4000 &&
        typeof saved.at === "number" && Date.now() - saved.at >= 0 && Date.now() - saved.at < 30 * 60000) return saved.message;
  } catch {}
  return fallback;
}

export interface AssignmentResult {
  href: string;
  appHref: string;
  trackContact: boolean;
  eventId: string;
  agentName?: string;
  teamName?: string;
  isDirect?: boolean;
  isTeam?: boolean;
}

let assignment: Promise<AssignmentResult> | undefined;
export function handoffId() {
  const url = new URL(location.href);
  const existing = url.searchParams.get("atendimento");
  if (existing && isValidHandoffId(existing)) return existing.trim();
  const id = crypto.randomUUID();
  url.searchParams.set("atendimento", id);
  history.replaceState(null, "", url.pathname + url.search + url.hash);
  return id;
}

export function getFixedAgent(): string | undefined {
  try {
    const url = new URL(location.href);
    const candidate =
      url.searchParams.get("atendente") ||
      url.searchParams.get("agente") ||
      sessionStorage.getItem("oncred_fixed_agent") ||
      "";
    const trimmed = candidate.trim();
    if (!trimmed) return undefined;
    // Nunca tratar UUID como identificador de atendente
    if (/^[0-9a-f-]{36}$/i.test(trimmed)) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

export function getFixedTeam(): string | undefined {
  try {
    if (getFixedAgent()) return undefined;
    const url = new URL(location.href);
    const candidate =
      url.searchParams.get("equipe") ||
      url.searchParams.get("team") ||
      sessionStorage.getItem("oncred_fixed_team") ||
      "";
    const trimmed = candidate.trim();
    if (!trimmed) return undefined;
    if (/^[0-9a-f-]{36}$/i.test(trimmed)) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

export function assignAttendant(clientOverride?: ClientLeadInfo) {
  if (!assignment) assignment = (async (): Promise<AssignmentResult> => {
    const handoff = handoffId();
    const fixedAgent = getFixedAgent();
    const fixedTeam = !fixedAgent ? getFixedTeam() : undefined;
    const client = clientOverride || handoffClientInfo();
    let data: any;
    try {
      await initVisitor();
      data = await api("route", "POST", {
        analytics: analyticsAllowed(),
        handoffId: handoff,
        agent: fixedAgent,
        team: fixedTeam,
        ...(client
          ? {
              clientName: client.name,
              clientPhone: client.phone,
              ...(client.profile ? { clientProfile: client.profile } : {}),
              ...(typeof client.amount === "number" ? { simAmount: client.amount } : {}),
              ...(typeof client.term === "number" ? { simTerm: client.term } : {}),
              ...(typeof client.installment === "number" ? { simInstallment: client.installment } : {}),
            }
          : {}),
      });
    } catch (e: any) {
      // 4) Fallback oncred_local_agents somente em import.meta.env.DEV e sem Lead.
      if (Boolean(import.meta.env?.DEV)) {
        try {
          const localAgentsRaw = localStorage.getItem("oncred_local_agents");
          const localTeamsRaw = localStorage.getItem("oncred_local_teams");
          if (localAgentsRaw) {
            const localAgents = JSON.parse(localAgentsRaw);
            const localTeams = localTeamsRaw ? JSON.parse(localTeamsRaw) : [];
            if (Array.isArray(localAgents) && localAgents.length > 0) {
              let selected = localAgents[0];
              let teamObj: any = null;
              if (fixedAgent) {
                const ordinalMatch = fixedAgent.match(/^(?:atendimento|atendente)?([1-9]\d*)$/i);
                const pos = ordinalMatch ? parseInt(ordinalMatch[1], 10) : -1;
                const found = localAgents.find((a: any) =>
                  a.id === fixedAgent ||
                  a.position === pos ||
                  String(a.name).toLowerCase() === fixedAgent.toLowerCase() ||
                  `atendimento${a.position}` === fixedAgent.toLowerCase() ||
                  `atendente${a.position}` === fixedAgent.toLowerCase()
                );
                if (found) selected = found;
              } else if (fixedTeam && Array.isArray(localTeams)) {
                teamObj = localTeams.find((t: any) =>
                  t.id === fixedTeam || String(t.slug).toLowerCase() === fixedTeam.toLowerCase()
                );
                let pool: any[] = [];
                if (teamObj) {
                  if (teamObj.sync_mode === "general_same" || teamObj.sync_mode === "general_reverse") {
                    pool = localAgents.filter((a: any) => a.active !== 0 && !a.team_id);
                    if (teamObj.sync_mode === "general_reverse") {
                      pool = [...pool].reverse();
                    }
                  } else {
                    pool = localAgents.filter((a: any) => a.active !== 0 && a.team_id === teamObj.id);
                  }
                }
                if (pool.length > 0) selected = pool[0];
              } else {
                const generalPool = localAgents.filter((a: any) => a.active !== 0 && !a.team_id);
                if (generalPool.length > 0) selected = generalPool[0];
              }
              data = {
                phone: selected.phone,
                name: selected.name,
                teamName: teamObj?.name,
                eventId: crypto.randomUUID(),
                trackContact: false, // Sem Lead no fallback local
                isDirect: !!fixedAgent,
                isTeam: !!teamObj,
              };
            }
          }
        } catch {}
      }
      if (!data) throw e;
    }

    let phone = String(data.phone || "").replace(/\D/g, "");
    if ((phone.length === 10 || phone.length === 11) && !phone.startsWith("55")) {
      phone = "55" + phone;
    }
    if (!/^55\d{10,11}$/.test(phone))
      throw new Error("Número de atendimento inválido.");
    const encodedMessage = encodeURIComponent(handoffMessage());
    return {
      href: "https://wa.me/" + phone + "?text=" + encodedMessage,
      appHref: "whatsapp://send?phone=" + phone + "&text=" + encodedMessage,
      trackContact: data.trackContact === true,
      eventId: data.eventId,
      agentName: data.name || data.agentName,
      teamName: data.teamName,
      isDirect: data.isDirect === true,
      isTeam: data.isTeam === true,
    };
  })().catch((error) => { assignment = undefined; throw error; });
  return assignment;
}

export async function trackAttendantEntry(data: { href?: string; trackContact: boolean; eventId: string }) {
  // 5) Garanta Lead apenas pathname /contato, destino válido, analytics autorizado e trackContact da API true, uma vez por atendimento, sem dados financeiros/pessoais.
  const path = typeof location !== "undefined" ? (location.pathname || new URL(location.href).pathname) : "";
  if (!/^\/contato(?:\/|$)/.test(path)) return;
  if (!data.href || !data.href.startsWith("https://wa.me/")) return;
  if (!data.trackContact || !analyticsAllowed()) return;
  if (!data.eventId) return;

  try {
    loadPixel();
    // Wait briefly for the async SDK without stalling iOS Safari redirect allowance.
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 400);
      window.ttq?.ready(() => { window.clearTimeout(timer); resolve(); });
    });
    // Disparo oficial do Pixel TikTok ZM SCD (DBNB4HJC77U6ITB73GS0)
    // Apenas evento Lead genérico deduplicado via event_id
    // Sem envio de valor, parcelas, dados pessoais, CPF, telefone ou mensagens
    window.ttq?.track("Lead", { content_name: "entrada_atendente" }, { event_id: data.eventId });
  } catch {}
}
