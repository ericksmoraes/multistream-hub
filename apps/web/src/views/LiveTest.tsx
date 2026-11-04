import { useEffect, useState } from "react";
import { useCan } from "../role";
import { api, ApiError, duration, when, type Destination, type Status, type TestOutput, type TestReport } from "../api";

const VERDICT: Record<string, string> = { aprovado: "Aprovado", alertas: "Com alertas", reprovado: "Reprovado" };
const OUTPUT: Record<TestOutput, string> = { internal: "Interno (nada sai do servidor)", twitch_bandwidth: "Teste de banda da Twitch", real: "Publicar de verdade" };
type Choice = { on: boolean; output: TestOutput; confirm: string };

export function LiveTest({ status }: { status: Status }) {
  const [source, setSource] = useState<"synthetic" | "obs">("synthetic");
  const [profile, setProfile] = useState("720p30");
  const [seconds, setSeconds] = useState(60);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<TestReport | null>(null);
  const [past, setPast] = useState<TestReport[]>([]);
  const t = status.test;
  const can = useCan();

  const load = () => {
    api<{ last: TestReport | null }>("GET", "/engine/tests/current").then((r) => setLast(r.last)).catch(() => undefined);
    api<TestReport[]>("GET", "/engine/tests?limit=10").then(setPast).catch(() => undefined);
  };
  useEffect(load, [t === null]); // recarrega quando um teste termina

  const usable = status.destinations.filter((d) => !d.flaggedDuplicate);
  const choice = (d: Destination): Choice => choices[d.id] ?? { on: false, output: d.platform === "twitch" ? "twitch_bandwidth" : "internal", confirm: "" };
  const set = (d: Destination, c: Partial<Choice>) => setChoices({ ...choices, [d.id]: { ...choice(d), ...c } });
  const picked = usable.filter((d) => choice(d).on);
  const missingConfirm = picked.filter((d) => choice(d).output === "real" && choice(d).confirm !== d.name);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      await api("POST", "/engine/tests", {
        source, profile, durationSeconds: seconds,
        targets: picked.map((d) => ({ destinationId: d.id, output: choice(d).output, ...(choice(d).output === "real" ? { confirm: choice(d).confirm } : {}) })),
      });
      // a confirmação vale para um teste só: repetir exige digitar de novo
      setChoices(Object.fromEntries(Object.entries(choices).map(([k, c]) => [k, { ...c, confirm: "" }])));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Falha ao iniciar o teste.");
    } finally {
      setBusy(false);
    }
  }

  if (t) return <Running t={t} />;

  return (
    <div className="livetest">
      <section className="narrow">
        <h2>Live Test</h2>
        <p className="muted">Valida a cadeia antes de uma live: fonte, envio e cada destino, com relatório no fim.</p>
        {status.armed && <p className="notice">O motor está armado. Desarme para testar: o teste nunca roda durante uma live.</p>}
        <div className="form">
          <fieldset className="choice">
            <legend>Fonte</legend>
            <label><input type="radio" checked={source === "synthetic"} onChange={() => setSource("synthetic")} /> Sintética: barras, relógio e o aviso TESTE, gerados no servidor</label>
            <label><input type="radio" checked={source === "obs"} onChange={() => setSource("obs")} disabled={!status.source.ready} /> OBS {status.source.ready ? "(publicando agora)" : "(inicie a transmissão no OBS para usar)"}</label>
          </fieldset>
          <div className="inline">
            {source === "synthetic" && (
              <label>Perfil
                <select value={profile} onChange={(e) => setProfile(e.target.value)}>
                  <option value="720p30">720p 30 fps, 2,5 Mbps</option>
                  <option value="1080p30">1080p 30 fps, 4,5 Mbps</option>
                  <option value="1080p60">1080p 60 fps, 6 Mbps</option>
                </select>
              </label>
            )}
            <label>Duração (s)
              <input type="number" min={10} max={600} step={10} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} />
            </label>
          </div>
          <fieldset className="choice">
            <legend>Destinos</legend>
            {!usable.length && <p className="muted">Cadastre um destino primeiro.</p>}
            {usable.map((d) => {
              const c = choice(d);
              return (
                <div key={d.id} className={`tdest${c.on ? " on" : ""}`}>
                  <label><input type="checkbox" checked={c.on} onChange={(e) => set(d, { on: e.target.checked })} /> {d.name}</label>
                  {c.on && (
                    <select value={c.output} onChange={(e) => set(d, { output: e.target.value as TestOutput, confirm: "" })} aria-label={`Saída de ${d.name}`}>
                      <option value="internal">{OUTPUT.internal}</option>
                      {d.platform === "twitch" && <option value="twitch_bandwidth">{OUTPUT.twitch_bandwidth}</option>}
                      {can("admin") && <option value="real">{OUTPUT.real}</option>}
                    </select>
                  )}
                  {c.on && c.output === "real" && (
                    <div className="danger-box">
                      <p>O teste vai <strong>publicar de verdade</strong> em {d.name}. Quem segue o canal pode ver. Use uma live privada ou não listada.</p>
                      <label>Para confirmar, digite <strong>{d.name}</strong>
                        <input value={c.confirm} onChange={(e) => set(d, { confirm: e.target.value })} autoComplete="off" aria-invalid={c.confirm !== "" && c.confirm !== d.name} />
                      </label>
                    </div>
                  )}
                  {c.on && c.output === "twitch_bandwidth" && <p className="muted small">Envia para a Twitch sem deixar a live pública.</p>}
                </div>
              );
            })}
          </fieldset>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="form-actions">
            {!can("operator") && <p className="muted">Seu papel é só de leitura: os testes são iniciados por operadores ou administradores.</p>}
            <button className="primary" disabled={!can("operator") || busy || status.armed || !picked.length || missingConfirm.length > 0 || (source === "obs" && !status.source.ready)} onClick={() => void start()}>
              Iniciar teste
            </button>
          </div>
        </div>
      </section>
      {last && <Report r={last} title="Último teste" />}
      {past.length > 1 && (
        <section>
          <h2>Testes anteriores</h2>
          <table className="list">
            <thead><tr><th>Data</th><th>Resultado</th><th>Fonte</th><th>Destinos</th></tr></thead>
            <tbody>
              {past.map((r) => (
                <tr key={r.id}>
                  <td><button className="link" onClick={() => setLast(r)}>{when(r.startedAt)}</button></td>
                  <td className={`v-${r.verdict}`}>{VERDICT[r.verdict]}</td>
                  <td>{r.source === "synthetic" ? `Sintética ${r.profile}` : "OBS"}</td>
                  <td>{r.targets.map((x) => x.name).join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

function Running({ t }: { t: NonNullable<Status["test"]> }) {
  const [busy, setBusy] = useState(false);
  const left = t.endsAt ? Math.max(0, Math.round((Date.parse(t.endsAt) - Date.now()) / 1000)) : null;
  const total = t.endsAt ? Math.round((Date.parse(t.endsAt) - Date.parse(t.startedAt)) / 1000) : null;
  const pct = left !== null && total ? Math.min(100, Math.round(((total - left) / total) * 100)) : 0;
  async function cancel() {
    if (!confirm("Cancelar o teste? O relatório parcial fica salvo.")) return;
    setBusy(true);
    await api("POST", "/engine/tests/current/cancel").catch(() => undefined);
    setBusy(false);
  }
  return (
    <section className="running">
      <h2>Teste em andamento</h2>
      <p>{t.source === "synthetic" ? `Fonte sintética ${t.profile}` : "Fonte OBS"}. {t.phase === "starting" ? "Preparando a fonte…" : t.phase === "finishing" ? "Gerando o relatório…" : `Faltam ${duration(left ?? 0)}.`}</p>
      <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${pct}%` }} /></div>
      <ul className="rows">
        {t.targets.map((x) => (
          <li key={x.destinationId} className={`row st-${x.worker?.state ?? "idle"}`}>
            <div className="row-main"><strong>{x.name}</strong><span className="muted">{OUTPUT[x.output]}</span></div>
            <div className="row-state"><span className="badge">{x.worker ? { running: "Enviando", starting: "Conectando", backoff: "Tentando de novo", stopped: "Parado" }[x.worker.state] : "Aguardando"}</span></div>
            <div className="row-metrics num">
              {x.worker?.state === "running" && <>
                {x.output !== "internal" && <span>{x.worker.bitrateKbps ?? "–"} kbps</span>}
                {x.worker.fps ? <span>{x.worker.fps} fps</span> : null}
                {x.worker.speed ? <span>{x.worker.speed}x</span> : null}
                <span>{x.worker.mode === "copy" ? "sem recodificar" : "recodificando"}</span>
              </>}
            </div>
            {x.worker && x.worker.state !== "running" && x.worker.lastError && <p className="row-error">{x.worker.lastError}</p>}
          </li>
        ))}
      </ul>
      <CancelButton busy={busy} onCancel={() => void cancel()} />
    </section>
  );
}

function Report({ r, title }: { r: TestReport; title: string }) {
  const n = (x: number | null, u = "") => (x === null ? "–" : `${Math.round(x)}${u}`);
  return (
    <section className="report">
      <h2>{title}: <span className={`v-${r.verdict}`}>{VERDICT[r.verdict]}</span></h2>
      <p className="muted">
        {when(r.startedAt)}, {r.source === "synthetic" ? `fonte sintética ${r.profile}` : "fonte OBS"}, {r.durationSeconds}s.{" "}
        {r.status === "completed" ? "Concluído." : r.status === "cancelled" ? `Cancelado (${r.endReason}).` : `Falhou: ${r.endReason}.`}
      </p>
      <table className="list">
        <thead><tr><th>Destino</th><th>Resultado</th><th>Conexão</th><th>Bitrate mín/méd/máx</th><th>fps</th><th>Velocidade</th><th>CPU</th></tr></thead>
        <tbody>
          {r.targets.map((t) => (
            <tr key={t.destinationId}>
              <td>{t.name}<br /><span className="muted small">{OUTPUT[t.output]}{t.mode ? `, ${t.mode === "copy" ? "sem recodificar" : "recodificando"}` : ""}</span></td>
              <td className={`v-${t.verdict}`}>{VERDICT[t.verdict]}{t.reasons.map((x, i) => <div key={i} className="small">{x}</div>)}</td>
              <td className="num">{t.firstFrameMs === null ? "–" : `${(t.firstFrameMs / 1000).toFixed(1)} s`}</td>
              <td className="num">{t.output === "internal" ? "não se aplica" : `${n(t.bitrateKbps.min)} / ${n(t.bitrateKbps.avg)} / ${n(t.bitrateKbps.max)} kbps`}</td>
              <td className="num">{n(t.fps.avg)}</td>
              <td className="num">{t.speed.avg === null ? "–" : `${t.speed.avg}x`}</td>
              <td className="num">{n(t.cpuPct.avg, "%")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function CancelButton({ busy, onCancel }: { busy: boolean; onCancel: () => void }) {
  const can = useCan();
  if (!can("operator")) return null;
  return <div className="form-actions"><button className="danger" disabled={busy} onClick={onCancel}>Cancelar teste</button></div>;
}
