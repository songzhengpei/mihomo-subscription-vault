import dgram from "node:dgram";
import net from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractExistingTopology,
  fingerprintProxyConfig,
  inferNodeUdpCapability,
  makeNodeId,
  normalizeProviderNodes,
  parseMainSource,
} from "../src/inputs";
import {
  buildIsolatedMihomoConfig,
  requestedProbeIds,
  runIsolatedProbes,
  selectFlowerStagePlans,
  selectImmStagePlans,
  type MihomoProbeCandidate,
  type NodeProbeExecutor,
} from "../src/mihomo-runner";
import {
  buildPlan,
  lastVerifiedFromPlan,
  type ManagedGroupSpec,
  type Plan,
  type ProbeObservation,
  type UdpFacts,
} from "../src/planner";
import {
  buildStunBindingRequest,
  decodeSocks5UdpDatagram,
  encodeSocks5UdpDatagram,
  isValidStunBindingResponse,
  probeUdp,
} from "../src/probes/udp";
import {
  CURRENT_PROBE_VERSIONS,
  DEFAULT_PROBE_TTL_MS,
  readCachedProbe,
} from "../src/state";
import {
  parseConfigDocument,
  validateRegexMatches,
  validateStaticStructure,
} from "../src/validator";
import { patchMainYaml } from "../src/yaml-patcher";
import { healthyFixture, pass, probe } from "./support/fixtures";

const MOCK_ENGINE = fileURLToPath(
  new URL("./support/mock-mihomo.mjs", import.meta.url),
);

const iid = (name: string) => makeNodeId("imm", name);
const fid = (name: string) => makeNodeId("flower", name);

function group(plan: Plan, name: string): ManagedGroupSpec {
  const found = plan.groups.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`group not found: ${name}`);
  return found;
}

function makeStreamlinedUdpFixture() {
  const fixture = healthyFixture();
  for (const n of fixture.nodes) {
    n.udp = n.provider === "imm";
  }
  fixture.policy.naming.edge01.auto = "⚡ E01 · 主力";
  fixture.policy.naming.edge01.immFallback = "⚡ E01 · 主力 · IMM 兜底";
  fixture.policy.naming.edge02.auto = "🍿 E02 · 去广";
  fixture.policy.naming.edge02.nodes = "🍿 E02 · 去广节点";
  fixture.policy.naming.edge03.auto = "🌐 E03 · 纯净";
  fixture.policy.naming.edge03.includeTierNumber = false;
  fixture.policy.naming.edge03.includeIcon = true;
  fixture.policy.naming.edge03.includeAutoInCountryName = true;
  fixture.policy.naming.edge03.countryLabelStyle = "zh";
  fixture.policy.edge01.flowerLowMultiplierTiers = [
    ["F-low-01", "F-low-03"],
    ["F-low-02", "F-low-04"],
  ];
  fixture.policy.edge01.flattenAuto = true;
  fixture.policy.edge02.preferredType = "fallback";
  fixture.policy.edge02.fallbackToEdge01 = true;
  fixture.policy.edge02.flattenNodes = true;
  fixture.policy.edge03.flattenCountryTiers = true;
  fixture.policy.edge03.fallbackToEdge01 = true;
  fixture.policy.udp = {
    enabled: true,
    outerGroup: "UDP 代理",
    auto: "📡 UDP · 自动",
    includeIcon: true,
    countryLabelStyle: "zh",
    directGroup: "直连",
    includeImmProvider: true,
    fallbackToEdge01Imm: true,
  };
  return fixture;
}

const STANDALONE_TEMPLATE = `
proxy-providers:
  Flower:
    type: http
    url: https://flower.example.invalid/sub
    path: ./providers/flower.yaml
  ImmTelecom:
    type: http
    url: https://imm.example.invalid/sub
    path: ./providers/imm.yaml

proxies:
  - { name: "🇨🇳 直连 | IPv4", type: direct, ip-version: ipv4 }

proxy-groups:
  - name: Edge 01
    type: select
    icon: https://icons.example.invalid/e01.png
    proxies: [香港]
    use: [Flower, ImmTelecom]
  - name: Edge 02
    type: select
    icon: https://icons.example.invalid/e02.png
    use: [Flower, ImmTelecom]
  - name: Edge 03
    type: select
    icon: https://icons.example.invalid/e03.png
    proxies: [香港]
    use: [Flower, ImmTelecom]
  - name: UDP 代理
    type: select
    icon: https://icons.example.invalid/udp.png
    use: [ImmTelecom]
  - name: 直连
    type: select
    proxies: ["🇨🇳 直连 | IPv4"]
  - name: 香港
    type: url-test
    interval: 900
    lazy: true
    use: [Flower, ImmTelecom]
    filter: ".*"

rules:
  - AND,((NETWORK,UDP),(DST-PORT,123)),直连
  - DOMAIN-SUFFIX,turns.goog,UDP 代理
  - NETWORK,UDP,UDP 代理
  - MATCH,Edge 01
`.trimStart();

interface MockSocks5UdpRig {
  proxyPort: number;
  stunPort: number;
  tcpConnections: number;
  udpPacketsForwarded: number;
  close(): Promise<void>;
}

async function createMockSocks5UdpRig(options: {
  mode:
    | "pass"
    | "blackhole"
    | "wrong-txid-then-pass"
    | "wrong-txid-only"
    | "reject-rep-7"
    | "reject-rep-2"
    | "auth-reject"
    | "close-after-associate";
}): Promise<MockSocks5UdpRig> {
  let tcpConnections = 0;
  let udpPacketsForwarded = 0;

  // Local mock STUN server (RFC 5389)
  const stunServer = dgram.createSocket("udp4");
  stunServer.on("message", (msg, rinfo) => {
    if (msg.length < 20) return;
    const txid = msg.subarray(8, 20);
    const makeReply = (replyTxid: Buffer) => {
      const resp = Buffer.alloc(20);
      resp.writeUInt16BE(0x0101, 0); // Binding Success Response
      resp.writeUInt16BE(0, 2);
      resp.writeUInt32BE(0x2112a442, 4);
      replyTxid.copy(resp, 8);
      return resp;
    };
    if (options.mode === "wrong-txid-only") {
      stunServer.send(makeReply(Buffer.alloc(12, 0xaa)), rinfo.port, rinfo.address);
      return;
    }
    if (options.mode === "wrong-txid-then-pass") {
      stunServer.send(makeReply(Buffer.alloc(12, 0xbb)), rinfo.port, rinfo.address);
      setTimeout(() => {
        stunServer.send(makeReply(txid), rinfo.port, rinfo.address);
      }, 15);
      return;
    }
    stunServer.send(makeReply(txid), rinfo.port, rinfo.address);
  });
  await new Promise<void>((resolve) => stunServer.bind(0, "127.0.0.1", resolve));
  const stunPort = stunServer.address().port;

  // Local mock SOCKS5 UDP relay
  const relayUdp = dgram.createSocket("udp4");
  relayUdp.on("message", (datagram, clientInfo) => {
    const inner = decodeSocks5UdpDatagram(datagram);
    if (!inner) return;
    udpPacketsForwarded += 1;
    if (options.mode === "blackhole") return;
    // Forward to mock STUN server and wrap reply back to SOCKS5 client.
    const fwd = dgram.createSocket("udp4");
    fwd.on("message", (stunReply) => {
      const wrapped = encodeSocks5UdpDatagram("127.0.0.1", stunPort, stunReply);
      relayUdp.send(wrapped, clientInfo.port, clientInfo.address);
      if (options.mode !== "wrong-txid-then-pass" || isValidStunBindingResponse(stunReply, inner.subarray(8, 20))) {
        fwd.close();
      }
    });
    fwd.send(inner, stunPort, "127.0.0.1");
  });
  await new Promise<void>((resolve) => relayUdp.bind(0, "127.0.0.1", resolve));
  const relayPort = relayUdp.address().port;

  // Local mock SOCKS5 TCP server
  const sockets = new Set<net.Socket>();
  const tcpServer = net.createServer((socket) => {
    tcpConnections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let stage: "greeting" | "request" = "greeting";
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === "greeting" && buf.length >= 3) {
        buf = buf.subarray(3);
        if (options.mode === "auth-reject") {
          socket.write(Buffer.from([0x05, 0xff]));
          socket.end();
          return;
        }
        socket.write(Buffer.from([0x05, 0x00]));
        stage = "request";
      }
      if (stage === "request" && buf.length >= 10) {
        buf = buf.subarray(10);
        if (options.mode === "reject-rep-7") {
          socket.write(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          return;
        }
        if (options.mode === "reject-rep-2") {
          socket.write(Buffer.from([0x05, 0x02, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          return;
        }
        const reply = Buffer.alloc(10);
        reply[0] = 0x05;
        reply[1] = 0x00;
        reply[2] = 0x00;
        reply[3] = 0x01;
        reply[4] = 127;
        reply[5] = 0;
        reply[6] = 0;
        reply[7] = 1;
        reply.writeUInt16BE(relayPort, 8);
        socket.write(reply);
        if (options.mode === "close-after-associate") {
          setTimeout(() => socket.destroy(), 10);
        }
      }
    });
  });
  await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
  const proxyPort = (tcpServer.address() as net.AddressInfo).port;

  return {
    proxyPort,
    stunPort,
    get tcpConnections() {
      return tcpConnections;
    },
    get udpPacketsForwarded() {
      return udpPacketsForwarded;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
      await new Promise<void>((resolve) => relayUdp.close(() => resolve()));
      await new Promise<void>((resolve) => stunServer.close(() => resolve()));
    },
  };
}

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("acceptance / SOCKS5 STUN UDP probe protocol & edge cases", () => {
  it("passes end-to-end SOCKS5 UDP ASSOCIATE + RFC 5389 STUN Binding without leaking IPs", async () => {
    const rig = await createMockSocks5UdpRig({ mode: "pass" });
    try {
      const obs = await probeUdp({
        proxyPort: rig.proxyPort,
        targetHost: "127.0.0.1",
        targetPort: rig.stunPort,
        timeoutMs: 2000,
      });
      expect(obs.state).toBe("PASS");
      expect(obs.facts?.protocol).toBe("stun");
      expect(typeof obs.facts?.latencyMs).toBe("number");
      expect(obs.facts?.latencyMs).toBeGreaterThanOrEqual(0);
      expect(JSON.stringify(obs)).not.toMatch(/127\.0\.0\.1/);
      expect(rig.udpPacketsForwarded).toBe(1);
    } finally {
      await rig.close();
    }
  });

  it("short-circuits with 0 network packets when provider YAML declares udp: false", async () => {
    const rig = await createMockSocks5UdpRig({ mode: "pass" });
    try {
      const obs = await probeUdp({
        proxyPort: rig.proxyPort,
        nodeUdpDeclared: false,
        targetHost: "127.0.0.1",
        targetPort: rig.stunPort,
        timeoutMs: 2000,
      });
      expect(obs.state).toBe("FAIL");
      expect(obs.facts?.reason).toBe("udp-disabled-in-config");
      expect(rig.tcpConnections).toBe(0);
      expect(rig.udpPacketsForwarded).toBe(0);
    } finally {
      await rig.close();
    }
  });

  it("returns FAIL on fake udp:true blackhole timeout and rejects forged STUN transaction IDs", async () => {
    const blackhole = await createMockSocks5UdpRig({ mode: "blackhole" });
    try {
      const obs = await probeUdp({
        proxyPort: blackhole.proxyPort,
        targetHost: "127.0.0.1",
        targetPort: blackhole.stunPort,
        timeoutMs: 180,
      });
      expect(obs.state).toBe("FAIL");
      expect(obs.facts?.reason).toBe("udp-timeout");
      expect(blackhole.udpPacketsForwarded).toBe(1);
    } finally {
      await blackhole.close();
    }

    const forgedOnly = await createMockSocks5UdpRig({ mode: "wrong-txid-only" });
    try {
      const obs = await probeUdp({
        proxyPort: forgedOnly.proxyPort,
        targetHost: "127.0.0.1",
        targetPort: forgedOnly.stunPort,
        timeoutMs: 180,
      });
      expect(obs.state).toBe("FAIL");
      expect(obs.facts?.reason).toBe("udp-timeout");
    } finally {
      await forgedOnly.close();
    }

    const forgedThenValid = await createMockSocks5UdpRig({
      mode: "wrong-txid-then-pass",
    });
    try {
      const obs = await probeUdp({
        proxyPort: forgedThenValid.proxyPort,
        targetHost: "127.0.0.1",
        targetPort: forgedThenValid.stunPort,
        timeoutMs: 1500,
      });
      expect(obs.state).toBe("PASS");
    } finally {
      await forgedThenValid.close();
    }
  });

  it("classifies SOCKS5 UDP rejection as FAIL and local proxy failure as UNKNOWN", async () => {
    const rep7 = await createMockSocks5UdpRig({ mode: "reject-rep-7" });
    try {
      const obs = await probeUdp({
        proxyPort: rep7.proxyPort,
        targetHost: "127.0.0.1",
        targetPort: rep7.stunPort,
        timeoutMs: 1000,
      });
      expect(obs.state).toBe("FAIL");
      expect(obs.facts?.reason).toBe("socks5-udp-rep-7");
    } finally {
      await rep7.close();
    }

    const authRej = await createMockSocks5UdpRig({ mode: "auth-reject" });
    try {
      const obs = await probeUdp({
        proxyPort: authRej.proxyPort,
        targetHost: "127.0.0.1",
        targetPort: authRej.stunPort,
        timeoutMs: 1000,
      });
      expect(obs.state).toBe("UNKNOWN");
      expect(obs.facts?.reason).toBe("socks5-auth-rejected");
    } finally {
      await authRej.close();
    }

    // Bind & close an ephemeral port to guarantee ECONNREFUSED locally.
    const closedServer = net.createServer();
    await new Promise<void>((resolve) =>
      closedServer.listen(0, "127.0.0.1", resolve),
    );
    const closedPort = (closedServer.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => closedServer.close(() => resolve()));

    const connErr = await probeUdp({
      proxyPort: closedPort,
      targetHost: "127.0.0.1",
      targetPort: 3478,
      timeoutMs: 1000,
    });
    expect(connErr.state).toBe("UNKNOWN");
    expect(connErr.facts?.reason).toBe("proxy-connect-failed");
  });

  it("handles AbortSignal cancellation and SOCKS5 domain/fragment framing cleanly", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      probeUdp({ proxyPort: 1, signal: controller.signal }),
    ).rejects.toThrow();

    const { packet, transactionId } = buildStunBindingRequest();
    const domainDatagram = encodeSocks5UdpDatagram(
      "stun.cloudflare.com",
      3478,
      packet,
    );
    expect(domainDatagram[3]).toBe(0x03);
    expect(decodeSocks5UdpDatagram(domainDatagram)?.equals(packet)).toBe(true);

    const fragmented = Buffer.from(domainDatagram);
    fragmented[2] = 0x01; // FRAG != 0 must be rejected
    expect(decodeSocks5UdpDatagram(fragmented)).toBeNull();
    expect(isValidStunBindingResponse(packet, transactionId)).toBe(false);
  });
});

describe("acceptance / offline UDP capability, unified naming, gating & fallbacks", () => {
  it("infers provider node UDP capability accurately across protocols", () => {
    const fixture = makeStreamlinedUdpFixture();
    expect(inferNodeUdpCapability({ udp: false }, "ss")).toBe(false);
    expect(inferNodeUdpCapability({ udp: true }, "ss")).toBe(true);
    expect(inferNodeUdpCapability({}, "ss")).toBe(false);
    expect(inferNodeUdpCapability({}, "anytls")).toBe(false);
    expect(inferNodeUdpCapability({}, "hysteria2")).toBe(true);
    expect(inferNodeUdpCapability({}, "tuic")).toBe(true);
    expect(inferNodeUdpCapability({}, "wireguard")).toBe(true);
    expect(inferNodeUdpCapability({ udp: false }, "hysteria2")).toBe(false);

    const parsed = normalizeProviderNodes(
      "imm",
      [
        { name: "n1", type: "anytls", server: "a.example.invalid", port: 443, udp: true },
        { name: "n2", type: "ss", server: "b.example.invalid", port: 443, udp: false },
        { name: "n3", type: "hysteria2", server: "c.example.invalid", port: 443 },
      ],
      fixture.policy,
    );
    expect(parsed.map((n) => [n.displayName, n.udp])).toEqual([
      ["n1", true],
      ["n2", false],
      ["n3", true],
    ]);
  });

  it("renders unified E01/E03 naming, cleans up legacy group names, and passes offline validator", () => {
    const fixture = makeStreamlinedUdpFixture();
    // Simulate legacy generated names present in previous config.
    const legacyTemplate = STANDALONE_TEMPLATE.replace(
      "rules:",
      `  - name: ⚡ E01 · IMM 精选
    type: fallback
    hidden: true
    use: [ImmTelecom]
    filter: "^I-e01-a1$"
  - name: 🌐 E03 · 美国
    type: fallback
    hidden: true
    use: [Flower]
    filter: "^F-low-01$"

rules:`,
    );
    fixture.existing = extractExistingTopology(
      parseMainSource(legacyTemplate),
      fixture.policy,
    );

    const plan = buildPlan(fixture);
    expect(plan.status).toBe("ok");
    expect(group(plan, "Edge 01").proxies).toEqual([
      "⚡ E01 · 主力",
      "⚡ E01 · 主力 · IMM 兜底",
      "香港",
    ]);
    expect(group(plan, "Edge 03").proxies).toEqual([
      "🌐 E03 · 纯净",
      "🌐 E03 · 纯净 · 美国",
      "🌐 E03 · 纯净 · 新加坡",
      "Edge 01",
    ]);
    expect(group(plan, "🌐 E03 · 纯净").proxies).toEqual([
      "🌐 E03 · 纯净 · 美国",
      "🌐 E03 · 纯净 · 新加坡",
      "⚡ E01 · 主力",
    ]);
    expect(group(plan, "UDP 代理").proxies).toEqual([
      "📡 UDP · 自动",
      "📡 UDP · 美国",
      "📡 UDP · 新加坡",
      "⚡ E01 · 主力 · IMM 兜底",
      "直连",
    ]);
    expect(group(plan, "📡 UDP · 自动").proxies).toEqual([
      "📡 UDP · 美国",
      "📡 UDP · 新加坡",
      "⚡ E01 · 主力 · IMM 兜底",
    ]);

    const patched = patchMainYaml(legacyTemplate, plan);
    expect(patched.yaml).toBe(patchMainYaml(patched.yaml, plan).yaml);
    const parsedDoc = parseDocument(patched.yaml).toJS() as {
      "proxy-groups": Array<{ name: string; icon?: string }>;
    };
    const names = new Set(parsedDoc["proxy-groups"].map((g) => g.name));
    expect(names.has("⚡ E01 · IMM 精选")).toBe(false);
    expect(names.has("🌐 E03 · 美国")).toBe(false);
    expect(names.has("⚡ E01 · 主力 · IMM 兜底")).toBe(true);
    expect(names.has("🌐 E03 · 纯净 · 美国")).toBe(true);
    expect(names.has("🌐 E03 · 纯净 · 新加坡")).toBe(true);
    expect(
      parsedDoc["proxy-groups"].find((g) => g.name === "UDP 代理")?.icon,
    ).toBe("https://icons.example.invalid/udp.png");

    // Offline static + regex validation passes cleanly with 0 issues!
    const { value, issues: parseIssues } = parseConfigDocument(patched.yaml);
    expect(parseIssues).toEqual([]);
    expect(validateStaticStructure(value)).toEqual([]);
    const providerSnapshots = {
      Flower: fixture.nodes
        .filter((n) => n.provider === "flower")
        .map((n) => n.displayName),
      ImmTelecom: fixture.nodes
        .filter((n) => n.provider === "imm")
        .map((n) => n.displayName),
    };
    const regexResult = validateRegexMatches(value, providerSnapshots);
    expect(regexResult.issues).toEqual([]);
  });

  it("filters fake udp:true nodes out of UDP groups while keeping TCP E03 intact", () => {
    const fixture = makeStreamlinedUdpFixture();
    // Add a second US IMM node so we can verify partial filtering inside US.
    const extraUsImm = fixture.nodes.find((n) => n.displayName === "I-ai-US-01")!;
    fixture.nodes.push({
      ...extraUsImm,
      id: iid("I-ai-US-02"),
      displayName: "I-ai-US-02",
      sourceOrder: 99,
      configFingerprint: "fp-extra-us-imm",
      udp: true,
    });
    fixture.policy.candidates.edge03.immByCountry.US = [
      "I-ai-US-01",
      "I-ai-US-02",
    ];
    (fixture.observations.ipMeta as Record<string, ProbeObservation>)[iid("I-ai-US-02")] =
      pass({ country: "US", egressFingerprint: "eg-imm-us-2" });
    (fixture.observations.google as Record<string, ProbeObservation>)[iid("I-ai-US-02")] =
      pass();
    (fixture.observations.gemini as Record<string, ProbeObservation>)[iid("I-ai-US-02")] =
      pass();
    (fixture.observations.chatgpt as Record<string, ProbeObservation>)[iid("I-ai-US-02")] =
      pass();

    // Live STUN observations: I-ai-US-01 fails UDP (fake udp:true), I-ai-US-02 passes;
    // SG IMM fails UDP completely; E01 first IMM fails UDP, rest pass.
    fixture.observations.udp = {
      [iid("I-ai-US-01")]: probe<UdpFacts>("FAIL", { reason: "udp-timeout" }),
      [iid("I-ai-US-02")]: pass<UdpFacts>({ latencyMs: 42, protocol: "stun" }),
      [iid("I-ai-SG-01")]: probe<UdpFacts>("FAIL", { reason: "udp-timeout" }),
      [iid("I-e01-a1")]: probe<UdpFacts>("FAIL", { reason: "udp-timeout" }),
      [iid("I-e01-a2")]: pass<UdpFacts>({ latencyMs: 30, protocol: "stun" }),
      [iid("I-e01-b1")]: pass<UdpFacts>({ latencyMs: 32, protocol: "stun" }),
      [iid("I-e01-b2")]: pass<UdpFacts>({ latencyMs: 35, protocol: "stun" }),
    };

    const plan = buildPlan(fixture);
    expect(plan.status).toBe("ok");

    // E03 TCP country group STILL keeps BOTH US IMM nodes!
    expect(group(plan, "🌐 E03 · 纯净 · 美国").filter).toContain("I-ai-US-01");
    expect(group(plan, "🌐 E03 · 纯净 · 美国").filter).toContain("I-ai-US-02");

    // UDP US group ONLY keeps I-ai-US-02 (STUN PASS)!
    expect(group(plan, "📡 UDP · 美国").filter).toBe("^(?:I-ai-US-02)$");
    // SG had 0 UDP-passing IMM nodes -> skipped (no empty group emitted)!
    expect(plan.groups.some((g) => g.name === "📡 UDP · 新加坡")).toBe(false);
    expect(group(plan, "📡 UDP · 自动").proxies).toEqual([
      "📡 UDP · 美国",
      "⚡ E01 · 主力 · IMM 兜底",
    ]);
    // Edge 01 IMM fallback reordered so UDP-verified nodes come BEFORE failing I-e01-a1!
    const e01ImmFilter = group(plan, "⚡ E01 · 主力 · IMM 兜底").filter!;
    expect(e01ImmFilter.indexOf("I-e01-a2")).toBeLessThan(
      e01ImmFilter.indexOf("I-e01-a1"),
    );

    const alertCodes = plan.alerts.map((a) => a.code);
    expect(alertCodes).toContain("UDP_COUNTRY_PARTIAL_FILTERED");
    expect(alertCodes).toContain("UDP_COUNTRY_NO_ELIGIBLE_NODES");
    expect(alertCodes).toContain("UDP_E01_IMM_PARTIAL_FAIL");
  });

  it("degrades gracefully with zero empty groups when ALL IMM nodes fail UDP", () => {
    const fixture = makeStreamlinedUdpFixture();
    const udpObs: Record<string, ProbeObservation<UdpFacts>> = {};
    for (const n of fixture.nodes) {
      if (n.provider === "imm") {
        udpObs[n.id] = probe("FAIL", { reason: "udp-timeout" });
      }
    }
    fixture.observations.udp = udpObs;

    const plan = buildPlan(fixture);
    expect(plan.status).toBe("ok"); // TCP edges remain healthy!
    expect(plan.edges.udp?.effectiveNodes).toBe(0);
    expect(plan.groups.some((g) => g.name === "📡 UDP · 自动")).toBe(false);
    expect(plan.groups.some((g) => g.name.startsWith("📡 UDP · "))).toBe(false);
    expect(group(plan, "UDP 代理").proxies).toEqual(["直连"]);
    expect(group(plan, "UDP 代理").use).toEqual(["ImmTelecom"]);
    expect(plan.alerts.map((a) => a.code)).toContain("UDP_E01_IMM_ALL_INELIGIBLE");
    expect(plan.alerts.map((a) => a.code)).toContain("UDP_NO_VERIFIED_NODES");

    const patched = patchMainYaml(STANDALONE_TEMPLATE, plan);
    const { value } = parseConfigDocument(patched.yaml);
    expect(validateStaticStructure(value)).toEqual([]);
  });

  it("isolates UDP probe UNKNOWN circuit-breaker so TCP Edge 01/02/03 are NEVER frozen", () => {
    const fixture = makeStreamlinedUdpFixture();
    const udpObs: Record<string, ProbeObservation<UdpFacts>> = {};
    for (const n of fixture.nodes) {
      if (n.provider === "imm") {
        udpObs[n.id] = probe("UNKNOWN", { reason: "proxy-connect-failed" });
      }
    }
    // Mark one IMM node explicitly udp: false in config to verify Layer 1 still protects it!
    fixture.nodes.find((n) => n.displayName === "I-ai-SG-01")!.udp = false;
    fixture.observations.udp = udpObs;

    const plan = buildPlan(fixture);
    expect(plan.guard.frozenEdges).toEqual([]);
    expect(plan.guard.probes.udp.tripped).toBe(true);
    expect(plan.alerts.map((a) => a.code)).toContain("UDP_PROBE_CIRCUIT_BREAKER");
    // Falls back to Layer 1 offline config check: US (udp:true) kept, SG (udp:false) excluded!
    expect(plan.groups.some((g) => g.name === "📡 UDP · 美国")).toBe(true);
    expect(plan.groups.some((g) => g.name === "📡 UDP · 新加坡")).toBe(false);
  });

  it("enforces Layer 1 offline udp:false filtering even during zero-probe --reuse-verified", () => {
    const fixture = makeStreamlinedUdpFixture();
    const initialPlan = buildPlan(fixture);
    const verified = lastVerifiedFromPlan(initialPlan);

    // Later snapshot flips SG IMM to udp: false, run with reuseLastVerified: true (no observations).
    fixture.nodes.find((n) => n.displayName === "I-ai-SG-01")!.udp = false;
    const reusedPlan = buildPlan({
      policy: fixture.policy,
      nodes: fixture.nodes,
      lastVerified: verified,
      reuseLastVerified: true,
    });
    expect(reusedPlan.status).toBe("ok");
    expect(reusedPlan.groups.some((g) => g.name === "📡 UDP · 美国")).toBe(true);
    expect(reusedPlan.groups.some((g) => g.name === "📡 UDP · 新加坡")).toBe(false);
  });
});

describe("acceptance / runner scheduling, mixed listeners, and UDP probe caching", () => {
  it("never schedules UDP probes on Flower, schedules UDP only on E01/E03 IMM, uses mixed+udp listeners, and caches PASS/FAIL", async () => {
    const fixture = makeStreamlinedUdpFixture();
    // Phase A (Flower): 0 UDP suites!
    const phaseA = selectFlowerStagePlans(fixture.policy, fixture.nodes);
    expect(phaseA.every((p) => !p.suites.udp)).toBe(true);

    // Phase B (IMM): E01 & E03 IMM get suites.udp=true; E02-only IMM gets suites.udp=false!
    const phaseB = selectImmStagePlans(
      fixture.policy,
      fixture.nodes,
      fixture.observations,
    );
    const byName = new Map(phaseB.selected.map((p) => [p.node.displayName, p]));
    expect(byName.get("I-e01-a1")?.suites.udp).toBe(true);
    expect(byName.get("I-ai-US-01")?.suites.udp).toBe(true);
    expect(Boolean(byName.get("I-yt-01")?.suites.udp)).toBe(false);
    expect(requestedProbeIds(byName.get("I-e01-a1")!.suites)).toContain("udp");

    // Engine config listeners must be type: mixed + udp: true for SOCKS5 UDP ASSOCIATE!
    const e01ProxyConfig = {
      name: "I-e01-a1",
      type: "anytls",
      server: "imm.example.invalid",
      port: 443,
      udp: true,
    };
    const engineCfg = buildIsolatedMihomoConfig({
      candidates: [
        {
          node: {
            ...fixture.nodes.find((n) => n.displayName === "I-e01-a1")!,
            configFingerprint: fingerprintProxyConfig(e01ProxyConfig),
          },
          proxyConfig: e01ProxyConfig,
        },
      ],
      ports: [19123],
    });
    const listeners = engineCfg.config.listeners as Array<Record<string, unknown>>;
    expect(listeners[0]?.type).toBe("mixed");
    expect(listeners[0]?.udp).toBe(true);

    // Anti-risk-control TTL floor: UDP default TTL >= 60 minutes.
    expect(DEFAULT_PROBE_TTL_MS.udp).toBeGreaterThanOrEqual(60 * 60_000);
    expect(CURRENT_PROBE_VERSIONS.udp).toBe(1);

    // Full two-stage runner caching test: PASS cached, second run hits cache with 0 live UDP calls!
    const stateDir = await mkdtemp(join(tmpdir(), "eb-udp-accept-"));
    tempDirs.push(stateDir);
    const candidates: MihomoProbeCandidate[] = fixture.nodes.map((n) => {
      const proxyConfig = {
        name: n.displayName,
        type: n.protocol,
        server: n.originalServer,
        port: n.port,
        udp: n.udp,
      };
      return {
        node: { ...n, configFingerprint: fingerprintProxyConfig(proxyConfig) },
        proxyConfig,
      };
    });
    const udpCalls: string[] = [];
    const now = 1_700_000_000_000;
    const probeNode: NodeProbeExecutor = async (ctx) => {
      const out: Awaited<ReturnType<NodeProbeExecutor>> = {};
      if (ctx.suites.connectivity) {
        out.connectivity = pass({ latencyMs: 50 });
      }
      if (ctx.suites.youtube) {
        out.youtube = pass({ ttfbMs: 200, gl: "RU", premiumUnavailable: true });
      }
      if (ctx.suites.ai) {
        const country = ctx.node.displayName.includes("SG") ? "SG" : "US";
        out.ai = {
          ipMeta: pass({ country, egressFingerprint: `fp-${ctx.node.displayName}` }),
          google: pass(),
          gemini: pass(),
          chatgpt: pass(),
        };
      }
      if (ctx.suites.udp) {
        udpCalls.push(ctx.node.displayName);
        out.udp =
          ctx.node.displayName === "I-ai-SG-01"
            ? probe("FAIL", { reason: "udp-timeout" })
            : pass({ latencyMs: 35, protocol: "stun" });
      }
      return out;
    };

    const run1 = await runIsolatedProbes({
      policy: fixture.policy,
      candidates,
      mihomoBinary: process.execPath,
      mihomoArgs: [MOCK_ENGINE],
      probeNode,
      flowerJitterMs: { minMs: 0, maxMs: 0 },
      immJitterMs: { minMs: 0, maxMs: 0 },
      ignoreCooldown: true,
      cache: { stateDir, mode: "read-write", now },
    });
    expect(udpCalls.length).toBeGreaterThan(0);
    expect(udpCalls.some((name) => name.startsWith("F-"))).toBe(false);
    expect(run1.observations.udp?.[iid("I-e01-a1")]?.state).toBe("PASS");
    expect(run1.observations.udp?.[iid("I-ai-SG-01")]?.state).toBe("FAIL");

    // Verify cache entry written for UDP PASS/FAIL
    const e01Candidate = candidates.find((c) => c.node.displayName === "I-e01-a1")!;
    const cachedPass = await readCachedProbe(
      stateDir,
      {
        configFingerprint: e01Candidate.node.configFingerprint,
        probeType: "udp",
      },
      { now },
    );
    expect(cachedPass?.state).toBe("PASS");

    // Run 2 within TTL: 0 new UDP calls!
    udpCalls.length = 0;
    const run2 = await runIsolatedProbes({
      policy: fixture.policy,
      candidates,
      mihomoBinary: process.execPath,
      mihomoArgs: [MOCK_ENGINE],
      probeNode,
      flowerJitterMs: { minMs: 0, maxMs: 0 },
      immJitterMs: { minMs: 0, maxMs: 0 },
      ignoreCooldown: true,
      cache: { stateDir, mode: "read-write", now: now + 60_000 },
    });
    expect(udpCalls).toEqual([]);
    expect(run2.observations.udp?.[iid("I-e01-a1")]?.state).toBe("PASS");
    expect(run2.observations.udp?.[iid("I-ai-SG-01")]?.state).toBe("FAIL");

    // Suppress unused helper lint
    expect(fid("F-low-01")).toBe("flower::F-low-01");
  });
});
