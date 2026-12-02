import React from "react";
import { formatBrazilianNationalPhoneInput } from "../utils/atendimento";

interface BrazilPhoneInputProps {
  id?: string;
  value: string;
  onChange: (formattedValue: string) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
}

export function BrazilFlagIcon({ className = "w-5 h-3.5 rounded-[2px] shrink-0" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 28 20"
      aria-hidden="true"
      className={className}
    >
      <rect width="28" height="20" rx="2" fill="#009B3A" />
      <polygon points="14,2.5 25,10 14,17.5 3,10" fill="#FEDF00" />
      <circle cx="14" cy="10" r="4.3" fill="#002776" />
      <path
        d="M9.9 9.2c2.2-.8 5.9-.5 8.1.9"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="0.9"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function BrazilPhoneInput({
  id,
  value,
  onChange,
  placeholder = "(11) 99999-8888",
  required = true,
  disabled = false,
  ariaLabel = "Número de WhatsApp com DDD",
}: BrazilPhoneInputProps) {
  return (
    <div className="flex items-stretch rounded-xl border border-slate-700 bg-slate-950/90 focus-within:border-emerald-400 focus-within:ring-2 focus-within:ring-emerald-400/20 overflow-hidden transition-colors">
      <div
        className="flex items-center gap-2 px-3 bg-slate-900 border-r border-slate-700/80 text-slate-100 select-none shrink-0"
        title="Brasil (+55)"
      >
        <BrazilFlagIcon />
        <span className="font-mono text-sm font-bold tracking-tight">+55</span>
      </div>
      <input
        id={id}
        type="tel"
        inputMode="numeric"
        autoComplete="tel-national"
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        required={required}
        maxLength={16}
        placeholder={placeholder}
        onChange={(e) => onChange(formatBrazilianNationalPhoneInput(e.target.value))}
        className="w-full bg-transparent px-3.5 py-3 text-sm sm:text-base text-white placeholder:text-slate-500 focus:outline-none font-mono tabular-nums"
      />
    </div>
  );
}
