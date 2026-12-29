// Local-only stand-in engine for mock-e2e tests. It never opens a non-loopback
// socket. It mirrors the minimum lifecycle the runner needs: parse one isolated
// config, open one 127.0.0.1 listener per binding, stay alive, and shut down.
import http from "node:http";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseDocument } from "yaml";

const args = process.argv.slice(2);
function argument(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}
const dataDir = argument("-d");
const configPath = argument("-f");
if (!dataDir || !configPath) {
  process.stderr.write("mock-mihomo: -d and -f are required\n");
  process.exit(2);
}

let config;
try {
  const document = parseDocument(await readFile(configPath, "utf8"), {
    uniqueKeys: true,
  });
  if (document.errors.length > 0) throw new Error(document.errors[0].message);
  config = document.toJS();
} catch (error) {
  process.stderr.write(`mock-mihomo: cannot read config: ${error.message}\n`);
  process.exit(3);
}

const proxies = Array.isArray(config.proxies) ? config.proxies : [];
const listeners = Array.isArray(config.listeners) ? config.listeners : [];
const proxyNames = new Set(
  proxies
    .filter((proxy) => proxy && typeof proxy.name === "string")
    .map((proxy) => proxy.name),
);
const servers = [];
let closing = false;

function closeServers() {
  if (closing) return;
  closing = true;
  for (const server of servers) {
    server.closeAllConnections?.();
    server.close();
  }
  setTimeout(() => process.exit(0), 25).unref();
}
process.on("SIGTERM", closeServers);
process.on("SIGINT", closeServers);

try {
  for (const listener of listeners) {
    if (
      !listener ||
      listener.listen !== "127.0.0.1" ||
      !Number.isInteger(listener.port) ||
      listener.port < 1 ||
      (listener.type !== "http" && listener.type !== "mixed") ||
      !proxyNames.has(listener.proxy)
    ) {
      throw new Error(
        `invalid loopback listener binding: ${JSON.stringify(listener)}`,
      );
    }
    const server = http.createServer((_request, response) => {
      response.writeHead(204);
      response.end();
    });
    servers.push(server);
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(listener.port, "127.0.0.1", resolve);
    });
  }
  const markerTemp = join(dataDir, "mock-engine-observation.json.tmp");
  await writeFile(
    markerTemp,
    `${JSON.stringify(
      {
        pid: process.pid,
        envKeys: Object.keys(process.env).sort(),
        sensitiveEnvPresent: [
          "VAULT_ADMIN_TOKEN",
          "CF_API_TOKEN",
          "AWS_SECRET_ACCESS_KEY",
        ].filter((key) => key in process.env),
        configKeys: Object.keys(config).sort(),
        hasProxyProviders: Object.prototype.hasOwnProperty.call(
          config,
          "proxy-providers",
        ),
        hasProxyGroups: Object.prototype.hasOwnProperty.call(
          config,
          "proxy-groups",
        ),
        proxyNames: proxies.map((proxy) => proxy.name),
        listeners,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await rename(markerTemp, join(dataDir, "mock-engine-observation.json"));
} catch (error) {
  process.stderr.write(`mock-mihomo: ${error.message}\n`);
  closeServers();
  process.exitCode = 4;
}

// Keep the process alive until the runner terminates it.
setInterval(() => undefined, 60_000);
