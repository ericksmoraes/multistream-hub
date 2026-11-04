import { networkInterfaces } from "node:os";

/** IPs do servidor: locais (interfaces) e o de internet (consultado fora, com cache de 15 min; desligável). */
export class ServerInfo {
  private pub: { at: number; ip: string | null } | null = null;
  constructor(private readonly o: { lookupUrl: string | null; fetch?: typeof fetch }) {}

  localIps(): string[] {
    const out: string[] = [];
    for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (!a.internal && a.family === "IPv4") out.push(a.address);
    return out;
  }

  async publicIp(): Promise<string | null> {
    if (!this.o.lookupUrl) return null;
    if (this.pub && Date.now() - this.pub.at < 15 * 60_000) return this.pub.ip;
    let ip: string | null = null;
    try {
      const r = await (this.o.fetch ?? fetch)(this.o.lookupUrl, { signal: AbortSignal.timeout(3000) });
      const t = (await r.text()).trim();
      const m = /"ip"\s*:\s*"([^"]+)"/.exec(t)?.[1] ?? t;
      ip = /^[0-9a-fA-F:.]{3,45}$/.test(m) ? m : null;
    } catch { /* sem internet ou bloqueado */ }
    this.pub = { at: Date.now(), ip };
    return ip;
  }
}
