import React, { useEffect, useRef, useState } from "react";
import {
  assignAttendant,
  ClientLeadInfo,
  handoffClientInfo,
  hasValidRecentHandoff,
  isValidHandoffId,
  loadPixel,
  normalizeBrazilianWhatsApp,
  saveHandoffClientInfo,
  trackAttendantEntry,
} from "../utils/atendimento";
import { BrazilPhoneInput } from "./BrazilPhoneInput";
import { INSTITUTIONAL_DATA } from "../config/creditConfig";

function detectMobileDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || "");
}

function detectEmbeddedFrame(): boolean {
  try {
    return typeof window !== "undefined" && window.self !== window.top;
  } catch {
    return true;
  }
}

export default function AttendantRedirect() {
  const [href, setHref] = useState("");
  const [appHref, setAppHref] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [agentName, setAgentName] = useState("");
  const [teamName, setTeamName] = useState("");
  const [isDirect, setIsDirect] = useState(false);
  const [noHandoff, setNoHandoff] = useState(false);
  const [handedOff, setHandedOff] = useState(false);
  const [clientInfo, setClientInfo] = useState<ClientLeadInfo | null>(() => handoffClientInfo());
  const [formName, setFormName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formError, setFormError] = useState("");
  const [isMobile] = useState(() => detectMobileDevice());
  const [isEmbedded] = useState(() => detectEmbeddedFrame());
  const opening = useRef(false);
  const fallbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearFallback = () => {
      if (fallbackTimerRef.current !== null) {
        window.clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
    };
    const handleVisibility = () => {
      if (document.hidden) {
        clearFallback();
        setHandedOff(true);
      }
    };
    const handlePageShow = () => {
      if (opening.current) {
        setHandedOff(true);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", clearFallback);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      clearFallback();
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", clearFallback);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, []);

  useEffect(() => {
    document.title = "Conectando ao atendimento | ZM SCD";
    document.querySelector('meta[name="robots"]')?.setAttribute("content", "noindex,nofollow");
    document.querySelector('link[rel="canonical"]')?.setAttribute("href", INSTITUTIONAL_DATA.siteUrl.replace(/\/+$/, "") + "/contato");

    // 3) /contato aberto diretamente sem sessionStorage oncred_handoff recente e UUID atendimento válido
    // não deve alocar nem disparar Lead; mostre voltar ao simulador.
    const url = new URL(location.href);
    const uuidParam = url.searchParams.get("atendimento");
    const validHandoff = hasValidRecentHandoff();
    const validUUID = isValidHandoffId(uuidParam);

    if (!validHandoff || !validUUID) {
      setNoHandoff(true);
      return;
    }

    const activeClient = clientInfo || handoffClientInfo();
    if (!activeClient) {
      // Aguarda cliente preencher Nome + WhatsApp (+55) antes de encaminhar ao atendente
      return;
    }

    loadPixel();
    let alive = true;
    setError("");
    setHandedOff(false);
    (async () => {
      try {
        const data = await assignAttendant(activeClient);
        if (!alive) return;
        setHref(data.href);
        setAppHref(data.appHref);
        if (data.agentName) setAgentName(data.agentName);
        if (data.teamName) setTeamName(data.teamName);
        if (data.isDirect) setIsDirect(true);
        await trackAttendantEntry(data);
        if (!alive || opening.current) return;

        // Give the visitor a brief moment (~2.5s) to read the notice before opening WhatsApp.
        await new Promise<void>((resolve) => {
          fallbackTimerRef.current = window.setTimeout(resolve, 2500);
        });
        if (!alive || opening.current) return;

        opening.current = true;
        if (isEmbedded) {
          try {
            const targetUrl = isMobile ? data.appHref : data.href;
            window.top?.location.assign(targetUrl);
          } catch {
            // Iframe sandbox blocks top navigation; direct user-tap buttons below remain available.
          }
          setHandedOff(true);
        } else if (isMobile && data.appHref) {
          // Prefer native WhatsApp URI directly on iPhone/Safari/Android to avoid web interstitial blocking.
          window.location.href = data.appHref;
          fallbackTimerRef.current = window.setTimeout(() => {
            if (!document.hidden) {
              setHandedOff(true);
              window.location.assign(data.href);
            }
          }, 950);
        } else {
          window.location.assign(data.href);
          fallbackTimerRef.current = window.setTimeout(() => {
            if (!document.hidden) setHandedOff(true);
          }, 1000);
        }
      } catch (e: any) {
        if (alive) {
          if (e && e.status === 404) {
            setError(e.message || "Atendimento não encontrado. Faça uma nova simulação.");
          } else if (e && e.status === 409) {
            setError(e.message || "Atendimento temporariamente indisponível no momento.");
          } else {
            setError(e instanceof Error ? e.message : "Não foi possível conectar. Tente novamente.");
          }
        }
      }
    })();
    return () => {
      alive = false;
      if (fallbackTimerRef.current !== null) {
        window.clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
    };
  }, [attempt, clientInfo, isEmbedded, isMobile]);

  const linkTarget = isEmbedded ? "_top" : undefined;
  const primaryHref = isMobile && appHref ? appHref : href;
  const secondaryHref = isMobile && appHref ? href : "";

  const handleClientFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    const cleanName = formName.replace(/\s+/g, " ").trim();
    if (cleanName.length < 2 || cleanName.length > 80) {
      setFormError("Informe seu nome completo para continuar.");
      return;
    }
    try {
      const normalizedPhone = normalizeBrazilianWhatsApp(formPhone);
      const nextClient = { name: cleanName, phone: normalizedPhone };
      saveHandoffClientInfo(nextClient);
      setClientInfo(handoffClientInfo() || nextClient);
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : "Informe um número de WhatsApp brasileiro válido com DDD.",
      );
    }
  };

  if (noHandoff) {
    return (
      <main className="min-h-screen bg-slate-900 text-white flex items-center justify-center px-5 py-10">
        <section className="w-full max-w-md rounded-3xl border border-white/10 bg-slate-800 p-7 text-center shadow-2xl">
          <p className="text-sm font-semibold tracking-widest text-blue-300 mb-6">ZM SCD</p>
          <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-500/10 text-blue-400 border border-blue-500/20">
            <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <h1 className="text-2xl font-bold mb-3">Nenhuma simulação ativa</h1>
          <p className="text-slate-300 leading-relaxed mb-6">
            Para falar com um atendente, realize primeiro a sua simulação informativa de crédito.
          </p>
          <a
            href="/simulacao"
            className="block w-full rounded-xl bg-blue-600 px-5 py-4 font-bold text-white hover:bg-blue-500 transition-colors shadow-lg shadow-blue-600/30"
          >
            Voltar ao simulador
          </a>
          <a href="https://zmscd.online/" className="block mt-4 text-xs underline text-slate-400 hover:text-slate-200">
            Página inicial da ZM SCD
          </a>
        </section>
      </main>
    );
  }

  if (!clientInfo) {
    return (
      <main className="min-h-screen bg-slate-900 text-white flex items-center justify-center px-5 py-10">
        <section className="w-full max-w-md rounded-3xl border border-white/10 bg-slate-800 p-7 shadow-2xl">
          <p className="text-sm font-semibold tracking-widest text-blue-300 mb-4 text-center">ZM SCD</p>
          <h1 className="text-xl sm:text-2xl font-bold mb-2 text-center">
            Informe seus dados para continuar
          </h1>
          <p className="text-sm text-slate-300 leading-relaxed mb-5 text-center">
            Antes de abrir o WhatsApp, digite seu nome e número de WhatsApp com DDD. A mensagem será aberta para um atendente cadastrado neste canal e só será enviada se você confirmar no aplicativo.
          </p>
          <form onSubmit={handleClientFormSubmit} className="space-y-4">
            <div>
              <label htmlFor="redirect-client-name" className="block text-xs font-semibold text-slate-200 mb-1.5">
                Nome completo
              </label>
              <input
                id="redirect-client-name"
                type="text"
                autoComplete="name"
                maxLength={80}
                required
                value={formName}
                onChange={(e) => {
                  setFormName(e.target.value);
                  if (formError) setFormError("");
                }}
                placeholder="Ex: João da Silva"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-3 text-sm sm:text-base text-white placeholder:text-slate-500 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-400/20 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="redirect-client-phone" className="block text-xs font-semibold text-slate-200 mb-1.5">
                Seu WhatsApp (Brasil +55)
              </label>
              <BrazilPhoneInput
                id="redirect-client-phone"
                value={formPhone}
                onChange={(formatted) => {
                  setFormPhone(formatted);
                  if (formError) setFormError("");
                }}
              />
            </div>

            {formError && (
              <p role="alert" className="rounded-xl bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-200">
                {formError}
              </p>
            )}

            <button
              type="submit"
              className="w-full rounded-xl bg-emerald-500 px-5 py-4 text-slate-950 font-bold hover:bg-emerald-400 transition-colors cursor-pointer"
            >
              Continuar para o WhatsApp
            </button>
            <p className="text-center text-xs sm:text-sm text-slate-200 leading-relaxed pt-1">
              Ao continuar, seu nome, número de WhatsApp e dados da simulação serão registrados para organizar seu atendimento e exibir o atendente designado ({INSTITUTIONAL_DATA.legalName}). Em seguida, o WhatsApp abrirá com a mensagem preenchida. Ela só será enviada quando você confirmar no aplicativo. Leia a{' '}
              <a
                href="/politica-de-privacidade.html"
                target="_blank"
                rel="noopener noreferrer"
                className="text-emerald-300 underline hover:text-emerald-200 font-medium"
              >
                Política de Privacidade
              </a>
              .
            </p>
          </form>
          <p className="mt-5 text-xs text-slate-300 leading-relaxed border-t border-white/10 pt-4 text-center">
            Página em {INSTITUTIONAL_DATA.domain} operada por {INSTITUTIONAL_DATA.legalName} (CNPJ {INSTITUTIONAL_DATA.cnpj}). O envio da simulação no WhatsApp ocorre apenas se você confirmar no aplicativo; crédito sujeito à análise e proposta individual com CET.
          </p>
        </section>
      </main>
    );
  }

  const firstName = clientInfo.name.split(" ")[0] || "";

  return (
    <main className="min-h-screen bg-slate-900 text-white flex items-center justify-center px-5 py-10">
      <section className="w-full max-w-md rounded-3xl border border-white/10 bg-slate-800 p-7 text-center shadow-2xl">
        <p className="text-sm font-semibold tracking-widest text-blue-300 mb-6">ZM SCD</p>
        {!error && !handedOff && (
          <div aria-hidden="true" className="mx-auto mb-5 h-10 w-10 animate-spin rounded-full border-4 border-slate-600 border-t-emerald-400" />
        )}
        <h1 className="text-2xl font-bold mb-3">
          {error
            ? "Não conseguimos conectar agora"
            : firstName
            ? `Olá, ${firstName}! Para dar continuidade na sua solicitação de crédito`
            : "Olá! Para dar continuidade na sua solicitação de crédito"}
        </h1>
        <p role={error ? "alert" : "status"} aria-live="polite" className="text-slate-200 leading-relaxed mb-4">
          {error ||
            (agentName
              ? `Quem receberá sua mensagem no WhatsApp: atendente ${agentName}${teamName ? ` (${teamName})` : ""}, cadastrado no canal de atendimento da ${INSTITUTIONAL_DATA.legalName}.`
              : teamName
              ? `Conectando você a um atendente cadastrado na equipe ${teamName} (${INSTITUTIONAL_DATA.legalName}). Aguarde...`
              : `Conectando você a um atendente cadastrado no canal da ${INSTITUTIONAL_DATA.legalName}. Aguarde...`)}
        </p>
        {!error && (
          <p className="text-xs text-slate-300 leading-relaxed mb-6 rounded-xl bg-slate-900/60 border border-white/10 p-3">
            O WhatsApp será aberto com o resumo da simulação preenchido. <strong>A mensagem só será enviada se você confirmar o envio dentro do aplicativo.</strong>
          </p>
        )}
        {/* Pixel de conversão ativado automaticamente nesta página (/contato) */}
        {primaryHref && (
          <a
            href={primaryHref}
            target={linkTarget}
            rel={linkTarget ? "noopener noreferrer" : undefined}
            className="block rounded-xl bg-emerald-500 px-5 py-4 text-slate-950 font-bold hover:bg-emerald-400 transition-colors"
          >
            {isMobile && appHref ? "Abrir no aplicativo WhatsApp" : "Abrir WhatsApp"}
          </a>
        )}
        {secondaryHref && (
          <a
            href={secondaryHref}
            target={linkTarget}
            rel={linkTarget ? "noopener noreferrer" : undefined}
            className="block mt-2.5 rounded-xl border border-white/15 bg-slate-900/60 px-5 py-3 text-sm font-semibold text-slate-200 hover:bg-slate-900 transition-colors"
          >
            Abrir pelo navegador (wa.me)
          </a>
        )}
        {href && (
          <p className="text-xs text-slate-300 mt-3">
            Se o WhatsApp não abrir automaticamente em instantes, toque no botão acima.
          </p>
        )}
        {error && <button onClick={() => setAttempt(v => v + 1)} className="w-full rounded-xl bg-blue-600 px-5 py-4 font-bold hover:bg-blue-500">Tentar novamente</button>}
        {error && <a href="/simulacao" className="inline-block mt-4 text-sm text-slate-300 underline">Voltar ao simulador</a>}
        {error && <a href="https://zmscd.online/" className="block mt-3 underline text-blue-200">Voltar à página inicial da ZM SCD</a>}
        <div className="mt-5 text-xs text-slate-300 leading-relaxed border-t border-white/10 pt-4 space-y-2">
          <p>
            Página em {INSTITUTIONAL_DATA.domain} operada por {INSTITUTIONAL_DATA.legalName} (CNPJ {INSTITUTIONAL_DATA.cnpj}). A análise cadastral, a apresentação do CET na proposta individual e a eventual concessão de crédito cabem à instituição financiadora responsável, para maiores de 18 anos e sem cobrança antecipada.
          </p>
          <p className="text-[11px] text-slate-400">
            Contato: {INSTITUTIONAL_DATA.phone} · {INSTITUTIONAL_DATA.email}
          </p>
          <div className="flex items-center justify-center gap-3 text-[11px] text-slate-400">
            <a href="/politica-de-privacidade.html" target="_blank" rel="noopener noreferrer" className="underline hover:text-white">
              Política de Privacidade
            </a>
            <span>•</span>
            <a href="/termos-de-uso.html" target="_blank" rel="noopener noreferrer" className="underline hover:text-white">
              Termos de Uso
            </a>
          </div>
        </div>
      </section>
    </main>
  );
}
