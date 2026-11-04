import { useEffect, useState } from "react";
import { Logo } from "../icons";
import { Card } from "../ui";

export function About() {
  const [release, setRelease] = useState<string>("…");
  useEffect(() => { void fetch("/api/health").then((r) => r.json()).then((j: { version: string }) => setRelease(j.version)).catch(() => setRelease("?")); }, []);
  return (
    <div className="narrow">
      <Card>
        <div className="about">
          <Logo size={64} />
          <div>
            <h2>MultiStream Hub v{__APP_VERSION__}</h2>
            <p className="muted">Release em execução: <span className="num">{release}</span></p>
            <p>Uma transmissão do OBS, vários destinos ao mesmo tempo, com um FFmpeg isolado por destino.</p>
            <p className="muted small">Documentação no servidor: <code>/opt/multistream-hub-src/multistream-hub/docs</code> (manual, runbook, CLI e API). Diagnóstico: <code>sudo msh doctor</code>.</p>
          </div>
        </div>
      </Card>
    </div>
  );
}
