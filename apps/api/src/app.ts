import { createServer, type Server } from "node:http";

export const APP_NAME = "multistream-hub-api";

/** Servidor mínimo da Etapa 1: apenas /health, usado por CI e pelo deploy. */
export function buildServer(version = process.env.APP_VERSION ?? "dev"): Server {
  return createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", service: APP_NAME, version }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
}
