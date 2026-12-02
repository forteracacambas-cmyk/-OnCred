import React, { useState } from 'react';
import { ChevronDown, HelpCircle } from 'lucide-react';

const items = [
  [
    'A simulação garante aprovação automática?',
    'Não. A simulação realizada no site é gratuita e ilustrativa, calculada apenas com a taxa ilustrativa da simulação (sem IOF, tarifas, seguros ou CET). Eventual contratação depende de análise cadastral e de proposta individual com identificação da instituição financiadora antes de contratar.',
  ],
  [
    'Cobram algum valor ou taxa antecipada para liberar empréstimo?',
    'Não, sob hipótese alguma. Não solicitamos adiantamentos, seguros-fiança ou depósitos para análise ou liberação de crédito. Cobrança antecipada é crime (Art. 171 do Código Penal).',
  ],
  [
    'Quem recebe minha solicitação após continuar para o WhatsApp?',
    'Ao avançar, o aplicativo WhatsApp é aberto com os dados preenchidos para um atendente cadastrado neste canal da ZM SOCIEDADE DE CREDITO DIRETO SA (CNPJ 49.947.715/0001-45). A mensagem só é enviada se você confirmar o envio no aplicativo.',
  ],
  [
    'Por que as parcelas e os prazos mudam conforme o valor?',
    'Os prazos exibidos são parâmetros ilustrativos da calculadora ajustados ao valor escolhido para evitar prestações incompatíveis na simulação. Não representam oferta comercial nem promessa de disponibilidade; os prazos definitivos constam na proposta individual após análise.',
  ],
  [
    'A taxa de 1,35% ao mês é uma oferta definitiva ou taxa mínima?',
    'Não. A taxa de 1,35% a.m. (equivalente efetiva anual de 17,46% a.a., não nominal e separada do CET) é apenas um parâmetro ilustrativo da simulação e não representa promessa de taxa mínima nem oferta aprovada. A taxa efetiva, o CET, o IOF, eventuais encargos e o total a pagar são informados na proposta individual.',
  ],
  [
    'Preciso informar CPF, senha bancária ou dados de cartão neste site?',
    'Não. O formulário solicita apenas perfil (PF/PJ), valor, prazo e, antes de abrir o WhatsApp, seu nome e número de WhatsApp com DDD (+55) para organizar o atendimento. Nunca solicitamos CPF, senhas bancárias, dados de cartão ou códigos de segurança pelo site.',
  ],
];

export function FAQ() {
  const [open, setOpen] = useState<number | null>(0);

  return (
    <section id="duvidas" className="py-20 bg-slate-900 border-b border-slate-800 text-white">
      <div className="max-w-4xl mx-auto px-4 sm:px-6">
        <div className="text-center mb-12">
          <span className="text-xs font-bold text-emerald-400 uppercase tracking-widest font-mono">
            Tire Suas Dúvidas
          </span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white mt-2 tracking-tight">
            Perguntas Frequentes
          </h2>
          <p className="mt-3 text-sm text-slate-300">
            Respostas diretas sobre como funciona o processo de simulação e atendimento.
          </p>
        </div>

        <div className="space-y-3">
          {items.map(([q, a], i) => {
            const isOpen = open === i;
            return (
              <div
                key={q}
                className="bg-slate-950/80 border border-slate-800 rounded-2xl overflow-hidden transition-colors"
              >
                <button
                  className="w-full text-left p-5 sm:p-6 font-bold text-sm sm:text-base text-white flex items-center justify-between gap-4 cursor-pointer hover:bg-slate-800/40"
                  aria-expanded={isOpen}
                  onClick={() => setOpen(isOpen ? null : i)}
                >
                  <span>{q}</span>
                  <ChevronDown
                    className={`w-5 h-5 text-emerald-400 shrink-0 transition-transform duration-200 ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {isOpen && (
                  <div className="px-5 pb-5 sm:px-6 sm:pb-6 text-xs sm:text-sm text-slate-300 leading-relaxed border-t border-slate-900 pt-3">
                    {a}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
