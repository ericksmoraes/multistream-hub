import { readFileSync } from "node:fs";
import { buildServer } from "./app.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 4000);

let version = process.env.APP_VERSION ?? "dev";
try {
  version = readFileSync(new URL("../../../VERSION", import.meta.url), "utf8").trim();
} catch {
  /* VERSION só existe em releases empacotadas */
}

const server = buildServer(version);
server.listen(port, host, () => {
  console.log(JSON.stringify({ level: "info", msg: "api listening", host, port, version }));
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
