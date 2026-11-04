import { useState } from "react";
import { api, duration, type Status } from "../api";
import { useCan } from "../role";

/** A faixa de "tally" do topo: diz, de longe, se está no ar. */
export function Tally({ status, connected }: { status: Status | null; connected: boolean }) {
  const [busy, setBusy] = useState(false);
  const can = useCan();
  if (!status) return <header className="tally tally-off"><div className="tally-state">Sem conexão com o motor</div></header>;

  const { armed, live, source } = status;
  const running = status.destinations.filter((d) => d.worker?.state === "running").length;
  const active = status.destinations.filter((d) => d.worker).length;
  const testing = status.test;
  const mode = live ? "live" : armed ? "armed" : testing ? "test" : "off";
  const title = live ? "No ar" : armed ? (source.ready ? "Armado" : "Armado, aguardando o OBS") : testing ? "Teste em andamento" : "Fora do ar";
  const since = source.readyTime ? Math.round((Date.now() - new Date(source.readyTime).getTime()) / 1000) : 0;

  async function toggle() {
    if (armed && live && !confirm(`Encerrar a transmissão para ${active} destino(s)? O OBS pode continuar publicando.`)) return;
    if (!armed && testing && !confirm("Há um Live Test em andamento. Armar encerra o teste. Continuar?")) return;
    if (!armed) {
      const bad = status!.destinations.filter((d) => d.enabled && !d.flaggedDuplicate && d.health?.status === "unreachable").map((d) => d.name);
      const warn = bad.length ? `\n\nAtenção: ${bad.join(", ")} não respondeu na última verificação de link.` : "";
      if (!confirm(`Armar o motor? Os destinos habilitados começam a transmitir assim que o OBS publicar.${warn}`)) return;
    }
    setBusy(true);
    try {
      await api("POST", armed ? "/engine/disarm" : "/engine/arm");
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <header className={`tally tally-${mode}`}>
      <div className="tally-state" aria-live="polite">{title}</div>
      <dl className="tally-facts">
        <div><dt>OBS</dt><dd>{!source.reachable ? "MediaMTX inacessível" : source.ready ? `publicando há ${duration(since)}` : "sem sinal"}</dd></div>
        {source.ready && <div><dt>Sinal</dt><dd>{source.tracks.map((t) => (t === "MPEG-4 Audio" ? "AAC" : t === "H264" ? "H.264" : t)).join(" + ")}</dd></div>}
        {armed && <div><dt>Destinos</dt><dd>{running} de {active} no ar</dd></div>}
        {source.disarmInSeconds !== null && <div><dt>Desarme</dt><dd>em {source.disarmInSeconds}s sem o OBS</dd></div>}
        {testing && <div><dt>Teste</dt><dd><a href="#teste">{testing.targets.map((t) => t.name).join(", ")}</a></dd></div>}
        {!connected && <div><dt>Painel</dt><dd>reconectando…</dd></div>}
      </dl>
      {can("operator") && (
        <button className={armed ? "tally-btn stop" : "tally-btn go"} onClick={() => void toggle()} disabled={busy}>
          {armed ? "Desarmar" : "Armar"}
        </button>
      )}
    </header>
  );
}
