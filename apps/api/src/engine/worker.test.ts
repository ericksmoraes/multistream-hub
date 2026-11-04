import { test } from "node:test";
import assert from "node:assert/strict";
import { DestinationWorker } from "./worker.js";
import { fakeFfmpeg, tmp, waitFor } from "./test-helpers.js";

process.env.MSH_SILENT = "1";
const ff = fakeFfmpeg(tmp());
const spec = (target: string) => () => ({ args: ["-i", "in", target], secrets: ["KEY123"], mode: "copy" as const });

test("worker: fica running e coleta métricas do -progress", async () => {
  const w = new DestinationWorker({ id: "a", name: "A", ffmpegPath: ff, getSpec: spec("rtmp://ok/app/KEY123") });
  w.start();
  await waitFor(() => w.snapshot().state === "running");
  await waitFor(() => w.snapshot().bitrateKbps === 2500);
  assert.equal(w.snapshot().fps, 30);
  assert.ok(w.pid);
  await w.stop();
  assert.equal(w.snapshot().state, "stopped");
  assert.equal(w.pid, null);
});

test("worker: falha => backoff exponencial, e a key nunca aparece no erro", async () => {
  const w = new DestinationWorker({
    id: "b", name: "B", ffmpegPath: ff, getSpec: spec("rtmp://fail/app/KEY123"),
    backoffBaseMs: 50, backoffMaxMs: 400,
  });
  w.start();
  await waitFor(() => w.snapshot().restarts >= 3, 5000);
  const s = w.snapshot();
  assert.ok(s.consecutiveFailures >= 3);
  assert.ok(s.lastError && s.lastError.includes("rtmp://fail/app/***"), s.lastError ?? "");
  assert.ok(!JSON.stringify(s).includes("KEY123"));
  await w.stop();
});

test("worker: restart() troca o processo sem backoff", async () => {
  const w = new DestinationWorker({ id: "c", name: "C", ffmpegPath: ff, getSpec: spec("rtmp://ok/x/KEY123") });
  w.start();
  await waitFor(() => w.snapshot().state === "running");
  const pid1 = w.pid;
  await w.restart();
  await waitFor(() => w.snapshot().state === "running");
  assert.notEqual(w.pid, pid1);
  assert.equal(w.snapshot().consecutiveFailures, 0);
  await w.stop();
});

test("worker: processo morto de fora é reiniciado", async () => {
  const w = new DestinationWorker({ id: "d", name: "D", ffmpegPath: ff, getSpec: spec("rtmp://ok/x/KEY123"), backoffBaseMs: 50 });
  w.start();
  await waitFor(() => w.snapshot().state === "running");
  const pid1 = w.pid!;
  process.kill(pid1, "SIGKILL");
  await waitFor(() => w.snapshot().state === "running" && w.pid !== pid1);
  assert.equal(w.snapshot().restarts, 1);
  await w.stop();
});
