// Local-only stand-in for `mihomo -t` validator tests. It inspects only files
// in the validator's temporary directory and never opens a network socket.
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { parseDocument } from "yaml";

const args = process.argv.slice(2);
if (args.includes("--reject-test")) {
  process.stderr.write("[mock-core] SIMULATED_OFFLINE_TEST_FAILURE\n");
  process.exit(7);
}
function argument(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}
const dataDir = argument("-d");
const configPath = argument("-f");
if (!args.includes("-t") || !dataDir || !configPath) {
  process.stderr.write("[mock-core] expected -t -d <tmp> -f <tmp>/main.yaml\n");
  process.exit(2);
}

try {
  const document = parseDocument(await readFile(configPath, "utf8"), {
    uniqueKeys: true,
  });
  if (document.errors.length > 0) throw new Error(document.errors[0].message);
  const config = document.toJS();
  const providers = config["proxy-providers"] ?? {};
  const ruleProviders = config["rule-providers"] ?? {};
  const resolvedDataDir = resolve(dataDir);
  const providerObservations = [];
  for (const [name, provider] of Object.entries(providers)) {
    if (
      !provider ||
      provider.type !== "file" ||
      typeof provider.path !== "string"
    ) {
      throw new Error(`provider ${name} was not redirected to a local file`);
    }
    if (
      "url" in provider ||
      "header" in provider ||
      "health-check" in provider
    ) {
      throw new Error(`provider ${name} retained a remote definition field`);
    }
    const path = resolve(resolvedDataDir, provider.path);
    if (
      path !== resolvedDataDir &&
      !path.startsWith(`${resolvedDataDir}${sep}`)
    ) {
      throw new Error(`provider ${name} path escaped the temp directory`);
    }
    const providerDocument = parseDocument(await readFile(path, "utf8"), {
      uniqueKeys: true,
    });
    if (providerDocument.errors.length > 0) {
      throw new Error(`provider ${name} cache is invalid YAML`);
    }
    const value = providerDocument.toJS();
    if (!value || !Array.isArray(value.proxies) || value.proxies.length === 0) {
      throw new Error(`provider ${name} cache has no proxies`);
    }
    providerObservations.push({
      name,
      type: provider.type,
      count: value.proxies.length,
    });
  }
  const ruleProviderObservations = [];
  for (const [name, provider] of Object.entries(ruleProviders)) {
    if (
      !provider ||
      provider.type !== "file" ||
      typeof provider.path !== "string" ||
      !["domain", "ipcidr", "classical"].includes(provider.behavior) ||
      !["yaml", "text", "mrs"].includes(provider.format) ||
      "url" in provider
    ) {
      throw new Error(
        `rule-provider ${name} was not redirected to a local empty stub`,
      );
    }
    const path = resolve(resolvedDataDir, provider.path);
    if (
      path !== resolvedDataDir &&
      !path.startsWith(`${resolvedDataDir}${sep}`)
    ) {
      throw new Error(`rule-provider ${name} path escaped the temp directory`);
    }
    const bytes = await readFile(path);
    if (bytes.byteLength === 0 && provider.format !== "text") {
      throw new Error(
        `rule-provider ${name} produced an empty ${provider.format} stub`,
      );
    }
    ruleProviderObservations.push({
      name,
      type: provider.type,
      behavior: provider.behavior,
      format: provider.format,
      bytes: bytes.byteLength,
      absolutePathInsideTemp: path.startsWith(`${resolvedDataDir}${sep}`),
    });
  }
  process.stdout.write(
    `${JSON.stringify({
      mockCore: true,
      providerCount: Object.keys(providers).length,
      providerObservations,
      ruleProviderObservations,
      envKeys: Object.keys(process.env).sort(),
      sensitiveEnvPresent: [
        "VAULT_ADMIN_TOKEN",
        "CF_API_TOKEN",
        "AWS_SECRET_ACCESS_KEY",
      ].filter((key) => key in process.env),
      configPathInsideTemp:
        resolve(configPath) === resolve(resolvedDataDir, "main.yaml"),
    })}\n`,
  );
} catch (error) {
  process.stderr.write(`[mock-core] ${error.message}\n`);
  process.exit(9);
}
