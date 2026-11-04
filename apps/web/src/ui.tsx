/* Peças visuais do painel: selos de plataforma, sparkline, gráfico de área, rosca, barras de sinal. */
import type { ReactNode } from "react";
import type { Destination } from "./api";

/** Selo da plataforma: cor e inicial (sem reproduzir logos de terceiros). */
const PLAT: Record<string, { c: string; t: string }> = {
  youtube: { c: "#e5322d", t: "YT" }, twitch: { c: "#8f5cf7", t: "TW" }, kick: { c: "#3ccf4e", t: "K" },
  facebook: { c: "#2d7ff9", t: "f" }, tiktok: { c: "#25f4ee", t: "TT" }, instagram: { c: "#e1306c", t: "IG" },
  x: { c: "#e7e9ea", t: "X" }, linkedin: { c: "#0a66c2", t: "in" }, rumble: { c: "#85c742", t: "R" },
};
export function PlatformBadge({ d }: { d: Pick<Destination, "platform" | "name"> }) {
  const p = (d.platform && PLAT[d.platform]) || { c: "#64748b", t: d.name.slice(0, 2).toUpperCase() };
  return <span className="pbadge" style={{ ["--pc" as string]: p.c }} aria-hidden="true">{p.t}</span>;
}

export function Card({ title, icon, action, children, className = "" }: { title?: ReactNode; icon?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {title && <header className="card-head"><h2>{icon}{title}</h2>{action}</header>}
      {children}
    </section>
  );
}

function path(values: number[], w: number, h: number, pad = 4): string {
  if (values.length < 2) return "";
  const max = Math.max(...values, 1), min = Math.min(...values, 0);
  const span = max - min || 1;
  return values.map((v, i) => `${i ? "L" : "M"}${(pad + (i / (values.length - 1)) * (w - 2 * pad)).toFixed(1)},${(h - pad - ((v - min) / span) * (h - 2 * pad)).toFixed(1)}`).join(" ");
}

export function Sparkline({ values, color = "var(--cyan)" }: { values: number[]; color?: string }) {
  const d = path(values, 120, 34);
  return <svg className="spark" viewBox="0 0 120 34" preserveAspectRatio="none" aria-hidden="true">{d && <path d={d} stroke={color} fill="none" strokeWidth="1.8" />}</svg>;
}

export function AreaChart({ points, labels }: { points: number[]; labels: string[] }) {
  const W = 600, H = 120;
  const d = path(points, W, H, 6);
  return (
    <div className="area">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Bitrate ao longo do tempo">
        <defs>
          <linearGradient id="areafill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--cyan)" stopOpacity=".35" /><stop offset="1" stopColor="var(--violet)" stopOpacity="0" /></linearGradient>
          <linearGradient id="areastroke" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="var(--violet)" /><stop offset="1" stopColor="var(--cyan)" /></linearGradient>
        </defs>
        {d ? <><path d={`${d} L${W - 6},${H} L6,${H} Z`} fill="url(#areafill)" /><path d={d} stroke="url(#areastroke)" strokeWidth="2.2" fill="none" /></> : null}
      </svg>
      <div className="area-labels">{labels.map((l, i) => <span key={i}>{l}</span>)}</div>
    </div>
  );
}

export function Donut({ value, total, label }: { value: number; total: number; label: string }) {
  const r = 50, c = 2 * Math.PI * r, f = total ? value / total : 0;
  return (
    <div className="donut">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r={r} stroke="var(--track)" strokeWidth="10" fill="none" />
        <circle cx="60" cy="60" r={r} stroke="var(--ok)" strokeWidth="10" fill="none" strokeLinecap="round"
          strokeDasharray={`${c * f} ${c}`} transform="rotate(-90 60 60)" className="donut-arc" />
      </svg>
      <div className="donut-mid"><strong>{value}/{total}</strong><span>{label}</span></div>
    </div>
  );
}

export function Signal({ level, tone }: { level: 0 | 1 | 2 | 3 | 4; tone: "ok" | "warn" | "bad" | "off" }) {
  return (
    <span className={`signal s-${tone}`} aria-label={`sinal ${level} de 4`}>
      {[1, 2, 3, 4].map((i) => <i key={i} className={i <= level ? "on" : ""} style={{ height: `${4 + i * 3}px` }} />)}
    </span>
  );
}
