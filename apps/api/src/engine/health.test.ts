import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { MemoryHistory } from "../db/history.js";
import { SecretBox } from "./crypto.js";
import { HealthMonitor, MemoryHealthRepo } from "./health.js";
import { EngineStore } from "./store.js";
import { TEST_KEY_HEX, tmp } from "./test-helpers.js";

process.env.MSH_SILENT = "1";

async function servers() {
  const conns: Socket[] = [];
  let hits = 0;
  const ok = createServer((s) => {
    hits++;
    s.on("data", () => s.write(Buffer.concat([Buffer.from([3]), Buffer.alloc(3072)])));
    s.on("error", () => undefined);
  });
  const hang = createServer((s) => { conns.push(s); s.on("error", () => undefined); });
  await new Promise<void>((r) => ok.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => hang.listen(0, "127.0.0.1", r));
  return {
    okPort: (ok.address() as AddressInfo).port,
    hangPort: (hang.address() as AddressInfo).port,
    hits: () => hits,
    close: () => { conns.forEach((c) => c.destroy()); ok.close(); hang.close(); },
  };
}

function setup(running: Set<string>, timeoutMs = 400) {
  const store = new EngineStore(tmp(), new SecretBox(TEST_KEY_HEX));
  const repo = new MemoryHealthRepo();
  const history = new MemoryHistory();
  const mon = new HealthMonitor({
    store, repo, history, isRunning: (id) => running.has(id),
    intervalSeconds: 300, staleSeconds: 900, concurrency: 4, check: { timeoutMs },
  });
  return { store, repo, history, mon };
}

test("destino travado não atrasa os outros; resultados persistidos; mudança vira evento", async () => {
  const s = await servers();
  const { store, repo, history, mon } = setup(new Set());
  const good = await store.create({ name: "Bom", url: `rtmp://127.0.0.1:${s.okPort}/app`, streamKey: "k1" });
  const slow = await store.create({ name: "Travado", url: `rtmp://127.0.0.1:${s.hangPort}/app`, streamKey: "k2" });
  const t0 = Date.now();
  let goodDone = 0;
  const pg = mon.checkOne(good.id).then(() => { goodDone = Date.now() - t0; });
  await Promise.all([pg, mon.checkOne(slow.id)]);
  assert.ok(goodDone < 300, `o destino bom terminou em ${goodDone} ms`);
  assert.equal(mon.effective(good.id).status, "healthy");
  assert.equal(mon.effective(slow.id).status, "unreachable");
  assert.equal(repo.rows.length, 2);
  assert.ok(history.evts.some((e) => e.type === "link_status" && e.destinationName === "Travado"));
  s.close();
});

test("destino no ar não é sondado e aparece como healthy (fonte: live)", async () => {
  const s = await servers();
  const running = new Set<string>();
  const { store, mon } = setup(running);
  const d = await store.create({ name: "No ar", url: `rtmp://127.0.0.1:${s.okPort}/app`, streamKey: "k" });
  running.add(d.id);
  await mon.checkAll();
  await mon.checkDue();
  assert.equal(s.hits(), 0, "nenhuma conexão feita");
  assert.deepEqual([mon.effective(d.id).status, mon.effective(d.id).source], ["healthy", "live"]);
  s.close();
});

test("nunca verificado e verificação antiga => unknown; checkDue só pega os vencidos", async () => {
  const s = await servers();
  const { store, repo, mon } = setup(new Set());
  const d = await store.create({ name: "A", url: `rtmp://127.0.0.1:${s.okPort}/app`, streamKey: "k" });
  assert.deepEqual([mon.effective(d.id).status, mon.effective(d.id).source], ["unknown", "never"]);
  await mon.checkDue();
  assert.equal(repo.rows.length, 1);
  await mon.checkDue(); // dentro do intervalo: não verifica de novo
  assert.equal(repo.rows.length, 1);
  repo.rows[0]!.r.checkedAt = new Date(Date.now() - 3600_000).toISOString();
  assert.deepEqual([mon.effective(d.id).status, mon.effective(d.id).source], ["unknown", "stale"]);
  s.close();
});

test("chamadas simultâneas para o mesmo destino viram uma verificação só", async () => {
  const s = await servers();
  const { store, repo, mon } = setup(new Set());
  const d = await store.create({ name: "A", url: `rtmp://127.0.0.1:${s.okPort}/app`, streamKey: "k" });
  await Promise.all([mon.checkOne(d.id), mon.checkOne(d.id), mon.checkOne(d.id)]);
  assert.equal(repo.rows.length, 1);
  s.close();
});
