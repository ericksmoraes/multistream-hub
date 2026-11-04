import { useEffect, useState } from "react";

type Health = { status: string; version: string } | null;

export function App() {
  const [health, setHealth] = useState<Health>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => setError(true));
  }, []);

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 640, margin: "4rem auto", padding: "0 1rem" }}>
      <h1>MultiStream Hub</h1>
      <p>Etapa 2 — ingestão e motor de distribuição. Operação pela CLI <code>sudo msh</code> no servidor; o painel chega na Etapa 3.</p>
      <p>
        API:{" "}
        {error ? "indisponível" : health ? `${health.status} (v${health.version})` : "verificando…"}
      </p>
    </main>
  );
}
