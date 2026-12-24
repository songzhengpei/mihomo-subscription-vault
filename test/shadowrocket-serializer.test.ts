import { describe, expect, it } from "vitest";
import type { ProxyNode } from "../src/types.ts";
import { rewriteShadowrocketHosts } from "../src/services/shadowrocket-hosts.ts";
import {
  serializeShadowrocket,
  shadowrocketSkipReason,
} from "../src/services/shadowrocket-serializer.ts";

const node: ProxyNode = {
  name: "香港 #1 🚀",
  type: "trojan",
  server: "entry.example.org",
  port: 443,
  password: "密+码:%@/=?#",
};

function uri(fields: Partial<ProxyNode>) {
  return new URL(serializeShadowrocket([{ ...node, ...fields }]).uris[0]!);
}

describe("Shadowrocket URI subscription", () => {
  it("uses the same feature checks before DNS and during serialization", () => {
    const plain = {
      ...node,
      "ss-opts": { enabled: false },
      "ech-opts": { enable: false },
    };
    expect(shadowrocketSkipReason(plain)).toBeUndefined();
    for (const options of [
      { "ss-opts": { enabled: true } },
      { "ech-opts": { enable: true } },
      { certificate: "test" },
      { "name-cert-verify": "example.org" },
    ]) {
      const restricted = { ...plain, ...options };
      expect(shadowrocketSkipReason(restricted)).toBe("unsupported_feature");
      expect(serializeShadowrocket([restricted]).skippedReasons).toEqual({
        unsupported_feature: 1,
      });
    }
  });
  it("encodes credentials, sanitizes labels, and keeps certificate checks enabled", () => {
    const url = uri({
      name: "\r\n" + node.name + "\n",
      udp: false,
      sni: "tls.example.org",
      servername: "other.example.org",
    });
    expect(url.protocol).toBe("trojan:");
    expect(decodeURIComponent(url.username)).toBe(node.password);
    expect(url.password).toBe("");
    expect(decodeURIComponent(url.hash.slice(1))).toBe(node.name);
    expect(url.searchParams.get("allowInsecure")).toBe("0");
    expect(url.searchParams.get("sni")).toBe("tls.example.org");
    expect(url.searchParams.get("peer")).toBe("tls.example.org");
    expect(url.searchParams.get("udp")).toBe("0");
  });

  it("preserves AnyTLS password zero, explicit TLS flags, ALPN, fingerprint, and UDP", () => {
    const url = uri({
      type: "AnyTLS",
      server: "8.8.8.8",
      password: 0,
      port: "8443",
      servername: "tls.example.org",
      "skip-cert-verify": true,
      alpn: ["h2", "http/1.1"],
      "client-fingerprint": "chrome",
      udp: true,
    });
    expect(url.href).toContain("anytls://0@8.8.8.8:8443/?");
    expect(url.href).toContain("alpn=h2%2Chttp%2F1.1");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      insecure: "1",
      sni: "tls.example.org",
      peer: "tls.example.org",
      alpn: "h2,http/1.1",
      fp: "chrome",
      udp: "1",
    });
  });

  it("uses exactly one pair of IPv6 brackets", () => {
    for (const server of ["2606:4700::1111", "[2606:4700::1111]"]) {
      expect(uri({ server }).host).toBe("[2606:4700::1111]:443");
    }
  });

  it("preserves a separate WebSocket Host, path, and TLS identity", () => {
    const url = uri({
      network: "ws",
      sni: "tls.example.org",
      "skip-cert-verify": true,
      "ws-opts": { headers: { Host: "ws.example.org" }, path: "/a?arg=1&k=+#" },
    });
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      type: "ws",
      obfs: "websocket",
      obfsParam: "ws.example.org",
      host: "ws.example.org",
      path: "/a?arg=1&k=+#",
      sni: "tls.example.org",
      allowInsecure: "1",
    });
  });

  it("preserves the gRPC service name in both transport spellings", () => {
    const url = uri({
      network: "grpc",
      "grpc-opts": { "grpc-service-name": "示例/a&b" },
    });
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      type: "grpc",
      obfs: "grpc",
      path: "示例/a&b",
      serviceName: "示例/a&b",
    });
  });

  it("reports unsupported or malformed nodes without exposing credentials or lowering security", () => {
    const result = serializeShadowrocket([
      { name: "local", type: "direct" },
      { ...node, type: "ss" },
      { ...node, port: "443?a" },
      { ...node, password: "" },
      { ...node, "dialer-proxy": "first" },
      { ...node, "reality-opts": {} },
      { ...node, fingerprint: "certificate" },
      { ...node, "skip-cert-verify": "false" },
      { ...node, network: "quic" },
      { ...node, type: "anytls", network: "ws" },
      { ...node, password: "\uD800" },
    ]);
    expect(result).toEqual({
      uris: [],
      base64: "",
      exportedCount: 0,
      skippedCount: 11,
      skippedTypes: { direct: 1, ss: 1, trojan: 8, anytls: 1 },
      skippedReasons: {
        unsupported_type: 2,
        invalid_port: 1,
        invalid_password: 1,
        unsupported_feature: 3,
        invalid_option: 1,
        unsupported_transport: 2,
        invalid_encoding: 1,
      },
    });
  });

  it("encodes a large complete list with one newline between URIs and no midstream padding", () => {
    const result = serializeShadowrocket(
      Array.from({ length: 2000 }, (_, i) => ({
        ...node,
        name: node.name + i,
      })),
    );
    expect(result.exportedCount).toBe(2000);
    expect(result.base64).toBe(
      Buffer.from(result.uris.join("\n"), "utf8").toString("base64"),
    );
  });
});

describe("Shadowrocket extended protocols", () => {
  const uuid = "68e2fa59-a63d-494a-88d8-1cb339986dbd";
  const ss = { type: "ss", cipher: "aes-256-gcm" };
  const ws = {
    "ws-opts": {
      headers: { Host: "cdn.example.org" },
      path: "/ws?ticket=a&b=+中",
    },
  };
  const grpc = { "grpc-opts": { "grpc-service-name": "服务/a&b" } };
  const tls = {
    tls: true,
    servername: "tls.example.org",
    "client-fingerprint": "chrome",
    "skip-cert-verify": true,
    alpn: ["h2", "http/1.1"],
  };

  it("writes unpadded SIP002 Base64URL and a single obfs-local argument", () => {
    const link = uri({
      ...ss,
      plugin: "obfs",
      "plugin-opts": { mode: "tls", host: "cdn.example.org:443" },
    });
    expect(link.username).toBe(
      Buffer.from(ss.cipher + ":" + node.password).toString("base64url"),
    );
    expect(link.pathname).toBe("/");
    expect(link.searchParams.get("plugin")).toBe(
      "obfs-local;obfs=tls;obfs-host=cdn.example.org\\:443",
    );
    expect(decodeURIComponent(link.hash.slice(1))).toBe(node.name);
    expect(uri({ ...ss, password: 0 }).username).toBe(
      Buffer.from(ss.cipher + ":0").toString("base64url"),
    );
  });

  it("uses percent-encoded clear userinfo for AEAD-2022 with a nested identity key", () => {
    const cipher = "2022-blake3-aes-128-gcm";
    const password = "A+/=:B+/=";
    const link = uri({ ...ss, cipher, password, server: "[2606:4700::1111]" });
    expect(link.href).toContain(
      "ss://2022-blake3-aes-128-gcm:A%2B%2F%3D%3AB%2B%2F%3D@[2606:4700::1111]:443#",
    );
    expect(decodeURIComponent(link.password)).toBe(password);
  });

  it("escapes SIP002 inner plugin delimiters before encoding the URL query", () => {
    const link = uri({
      ...ss,
      plugin: "v2ray-plugin",
      "plugin-opts": {
        mode: "websocket",
        tls: true,
        host: "cdn.example.org",
        path: "/a;b?x=1&c=+中#\\",
        mux: false,
      },
    });
    expect([...link.searchParams]).toEqual([
      [
        "plugin",
        "v2ray-plugin;mode=websocket;tls;host=cdn.example.org;path=/a\\;b?x\\=1&c\\=+中#\\\\;mux=0",
      ],
    ]);
    expect(decodeURIComponent(link.hash.slice(1))).toBe(node.name);
  });

  it("preserves an implicit TLS WebSocket plugin host after DoH rewriting", () => {
    const { proxies } = rewriteShadowrocketHosts(
      [
        {
          ...node,
          ...ss,
          plugin: "v2ray-plugin",
          "plugin-opts": { tls: true },
        },
      ],
      { "entry.example.org": "8.8.8.8" },
    );
    const link = uri(proxies[0]!);
    expect(link.hostname).toBe("8.8.8.8");
    expect(link.searchParams.get("plugin")).toContain(
      ";host=entry.example.org",
    );
    expect(link.searchParams.has("sni")).toBe(false);
    const disabled = uri({ ...proxies[0]!, "disable-sni": true });
    expect(disabled.searchParams.get("plugin")).not.toContain(";host=");
  });

  it("rejects plugins and transports that cannot be represented", () => {
    const bad = [
      { ...node, ...ss, plugin: "unknown" },
      {
        ...node,
        ...ss,
        plugin: "v2ray-plugin",
        "plugin-opts": { mode: "quic" },
      },
      { ...node, type: "vless", uuid, network: "xhttp" },
      { ...node, type: "vmess", uuid, network: "kcp" },
      { ...node, type: "vless", uuid, ...ws, ...grpc },
    ];
    expect(serializeShadowrocket(bad).skippedReasons).toEqual({
      unsupported_plugin: 2,
      unsupported_transport: 3,
    });
    for (const n of bad) expect(shadowrocketSkipReason(n)).toBeDefined();
  });

  it("keeps VLESS TLS SNI and WS host independent and escapes the path", () => {
    const link = uri({ type: "vless", uuid, ...tls, ...ws });
    expect(link.username).toBe(uuid);
    expect(Object.fromEntries(link.searchParams)).toMatchObject({
      security: "tls",
      encryption: "none",
      type: "ws",
      sni: "tls.example.org",
      peer: "tls.example.org",
      fp: "chrome",
      allowInsecure: "1",
      alpn: "h2,http/1.1",
      host: "cdn.example.org",
      path: ws["ws-opts"].path,
    });
    expect(
      uri({ type: "vless", uuid, ...tls, ...grpc }).searchParams.get(
        "serviceName",
      ),
    ).toBe("服务/a&b");
  });

  it("serializes VLESS Reality keys, explicit short IDs and Vision flow", () => {
    const link = uri({
      type: "vless",
      uuid,
      ...tls,
      flow: "xtls-rprx-vision",
      "reality-opts": { "public-key": "abcdef-X_y", "short-id": "0011" },
    });
    expect(Object.fromEntries(link.searchParams)).toMatchObject({
      type: "tcp",
      flow: "xtls-rprx-vision",
      security: "reality",
      sni: "tls.example.org",
      pbk: "abcdef-X_y",
      sid: "0011",
      fp: "chrome",
    });
    const inherited = uri({
      type: "vless",
      uuid,
      "client-fingerprint": "chrome",
      "reality-opts": { "public-key": "abc" },
    });
    expect(inherited.searchParams.has("sid")).toBe(false);
    expect(inherited.searchParams.get("sni")).toBe(node.server);
    const plainVless = uri({ type: "vless", uuid, tls: false });
    expect(plainVless.searchParams.get("security")).toBe("none");
    expect(plainVless.searchParams.has("allowInsecure")).toBe(false);
  });

  it("never downgrades incomplete Reality to ordinary TLS", () => {
    const reality = {
      ...node,
      type: "vless",
      uuid,
      ...tls,
      "reality-opts": { "public-key": "abc" },
    };
    const result = serializeShadowrocket([
      { ...reality, "reality-opts": {} },
      { ...reality, "client-fingerprint": undefined },
      { ...reality, servername: undefined, server: "8.8.8.8" },
      { ...reality, "disable-sni": true },
      { ...reality, "reality-opts": undefined, security: "reality" },
      { ...reality, uuid: "" },
    ]);
    expect(result.skippedReasons).toEqual({
      invalid_reality: 5,
      invalid_uuid: 1,
    });
    expect(result.uris).toEqual([]);
  });

  it("emits V2RayN UTF-8 Base64 JSON with raw IPv6, original remarks and WebSocket fields", () => {
    const result = serializeShadowrocket([
      {
        ...node,
        type: "vmess",
        uuid,
        ...tls,
        ...ws,
        server: "[2606:4700::1111]",
        alterId: 4,
        cipher: "aes-128-gcm",
      },
    ]);
    const encoded = result.uris[0]!;
    expect(encoded.startsWith("vmess://")).toBe(true);
    expect(
      JSON.parse(Buffer.from(encoded.slice(8), "base64").toString()),
    ).toEqual({
      v: "2",
      ps: node.name,
      add: "2606:4700::1111",
      port: "443",
      id: uuid,
      aid: "4",
      scy: "aes-128-gcm",
      net: "ws",
      type: "none",
      host: "cdn.example.org",
      path: ws["ws-opts"].path,
      tls: "tls",
      sni: "tls.example.org",
      fp: "chrome",
      insecure: "1",
      alpn: "h2,http/1.1",
    });
    expect(atob(result.base64)).toBe(encoded);
  });

  it("maps VMess gRPC service to path, strips TLS fields when plaintext, and rejects malformed alterId", () => {
    const input = {
      ...node,
      type: "vmess",
      uuid,
      ...grpc,
      "client-fingerprint": "chrome",
      "skip-cert-verify": true,
    };
    const result = serializeShadowrocket([input, { ...input, alterId: -1 }]);
    expect(
      JSON.parse(Buffer.from(result.uris[0]!.slice(8), "base64").toString()),
    ).toEqual({
      v: "2",
      ps: node.name,
      add: node.server,
      port: "443",
      id: uuid,
      aid: "0",
      scy: "auto",
      net: "grpc",
      type: "gun",
      host: "",
      path: "服务/a&b",
      tls: "",
      sni: "",
      alpn: "",
      fp: "",
    });
    expect(result.skippedReasons).toEqual({ invalid_alter_id: 1 });
  });

  it("uses Hysteria2 single-port authentication and never emits :undefined for hopping ports", () => {
    const hy2 = {
      ...node,
      type: "hysteria2",
      ports: "4000-5000",
      sni: "cert.example.org",
      alpn: ["h3"],
      obfs: "salamander",
      "obfs-password": "a=1&b=2#",
    };
    const link = uri(hy2);
    expect(link.port).toBe("443");
    expect(decodeURIComponent(link.username)).toBe(node.password);
    expect(Object.fromEntries(link.searchParams)).toEqual({
      sni: "cert.example.org",
      alpn: "h3",
      insecure: "0",
      obfs: "salamander",
      "obfs-password": "a=1&b=2#",
    });
    const result = serializeShadowrocket([
      { ...hy2, port: undefined },
      { ...hy2, "obfs-password": undefined },
    ]);
    expect(result.skippedReasons).toEqual({
      unsupported_port_hopping: 1,
      invalid_obfs: 1,
    });
    expect(result.uris).toEqual([]);
  });

  it("keeps TUIC v5 credentials separate and explicitly skips token-based TUIC v4", () => {
    const link = uri({
      type: "tuic",
      uuid,
      ...tls,
      "congestion-controller": "bbr",
      "udp-relay-mode": "native",
    });
    expect(link.username).toBe(uuid);
    expect(decodeURIComponent(link.password)).toBe(node.password);
    expect(Object.fromEntries(link.searchParams)).toMatchObject({
      sni: "tls.example.org",
      allow_insecure: "1",
      congestion_control: "bbr",
      udp_relay_mode: "native",
      alpn: "h2,http/1.1",
    });
    expect(link.searchParams.has("fp")).toBe(false);
    expect(link.searchParams.has("udp")).toBe(false);
    expect(
      serializeShadowrocket([
        { ...node, type: "tuic", password: undefined, token: "token" },
      ]).skippedReasons,
    ).toEqual({ unsupported_tuic_v4: 1 });
  });

  it("supports optional escaped SOCKS5/HTTP authentication and explicit TLS", () => {
    for (const type of ["http", "socks5"]) {
      const anonymous = uri({ type, password: undefined });
      expect(anonymous.protocol).toBe(type + ":");
      expect(anonymous.href).not.toContain("@");
      expect(anonymous.search).toBe("");
      const link = uri({ type, ...tls, username: "a:b@c" });
      expect(link.protocol).toBe(type === "http" ? "https:" : "socks5:");
      expect(decodeURIComponent(link.username)).toBe("a:b@c");
      expect(decodeURIComponent(link.password)).toBe(node.password);
      expect(link.searchParams.get("allowInsecure")).toBe("1");
      if (type === "socks5") expect(link.searchParams.get("tls")).toBe("1");
    }
  });

  it("omits TCP uTLS fingerprints on bare-IP nodes without SNI and on QUIC protocols", () => {
    const bareIpTrojan = uri({
      server: "8.8.8.8",
      "skip-cert-verify": true,
      "client-fingerprint": "chrome",
      udp: true,
    });
    expect(bareIpTrojan.searchParams.get("allowInsecure")).toBe("1");
    expect(bareIpTrojan.searchParams.has("fp")).toBe(false);
    expect(bareIpTrojan.searchParams.get("udp")).toBe("1");

    const sniIpTrojan = uri({
      server: "8.8.8.8",
      sni: "tls.example.org",
      "client-fingerprint": "chrome",
    });
    expect(sniIpTrojan.searchParams.get("fp")).toBe("chrome");

    const hy2 = uri({
      type: "hysteria2",
      sni: "cert.example.org",
      "client-fingerprint": "chrome",
      udp: true,
    });
    expect(hy2.searchParams.has("fp")).toBe(false);
    expect(hy2.searchParams.has("udp")).toBe(false);
  });

  it("applies safe host expansion and reserved address checks to all new protocols", () => {
    const nodes = [
      "ss",
      "vless",
      "vmess",
      "hysteria2",
      "tuic",
      "socks5",
      "http",
    ].map((type) => ({ ...node, type, uuid, cipher: "aes-256-gcm" }));
    const { proxies } = rewriteShadowrocketHosts(nodes, {
      "entry.example.org": ["127.0.0.1", "8.8.8.8"],
    });
    expect(
      proxies.every((p) => p.server === "8.8.8.8" && p.sni === node.server),
    ).toBe(true);
    expect(serializeShadowrocket(proxies).exportedCount).toBe(7);
    expect(
      rewriteShadowrocketHosts(nodes, { "entry.example.org": "192.168.1.1" })
        .skippedReasons,
    ).toEqual({ unresolved_hosts: 7 });
  });
});

describe("independent Shadowrocket hosts expansion", () => {
  const original = "entry.example.org";
  const aliases = {
    "ENTRY.EXAMPLE.ORG.": "alias.example.org",
    "alias.example.org": "cdn.example.org",
  };
  const dns = { "cdn.example.org": "8.8.8.8" };

  it("retains TLS identity through hosts and subsequent DNS rewriting without mutation", () => {
    const input = [
      node,
      { ...node, sni: "custom.example.org" },
      { ...node, type: "anytls", servername: "cert.example.org" },
    ];
    const first = rewriteShadowrocketHosts(input, aliases);
    const last = rewriteShadowrocketHosts(first.proxies, dns);
    expect(node.server).toBe(original);
    expect(last.proxies.map((p) => p.server)).toEqual([
      "8.8.8.8",
      "8.8.8.8",
      "8.8.8.8",
    ]);
    expect(
      serializeShadowrocket(last.proxies).uris.map((v) =>
        new URL(v).searchParams.get("sni"),
      ),
    ).toEqual([original, "custom.example.org", "cert.example.org"]);
  });

  it("does not reintroduce either SNI spelling when disabled", () => {
    const { proxies } = rewriteShadowrocketHosts(
      [{ ...node, "disable-sni": true }],
      aliases,
    );
    expect(proxies[0]?.sni).toBeUndefined();
    const url = uri({ ...proxies[0], servername: "custom.example.org" });
    expect(url.searchParams.has("sni")).toBe(false);
    expect(url.searchParams.has("peer")).toBe(false);
    expect(url.searchParams.get("disable-sni")).toBe("1");
  });

  it("rejects reserved addresses, local names and ambiguous URI authorities in direct or mapped servers", () => {
    const unsafe = [
      "127.0.0.1",
      "10.0.0.2",
      "172.16.1.3",
      "192.168.2.2",
      "198.18.0.1",
      "169.254.169.254",
      "127.1",
      "0x7f.0.0.1",
      "0177.0.0.1",
      "[::1]",
      "::ffff:10.1.2.3",
      "0:0:0:0:0:ffff:c0a8:101",
      "fd00::1",
      "fe80::1",
      "fe80::1%eth0",
      "x.localhost",
      "metadata.google.internal",
      "example.org@host.org",
      "x.test:443",
      "x.test\r\n#",
    ];
    for (const server of unsafe) {
      expect(
        rewriteShadowrocketHosts([node], { [original]: server }).proxies,
        server,
      ).toHaveLength(0);
      expect(
        serializeShadowrocket([{ ...node, server }]).skippedReasons,
        server,
      ).toEqual({ invalid_server: 1 });
    }
  });

  it("detects alias cycles and permits a safe alternative from the same list", () => {
    const cycle = { ...aliases, "cdn.example.org": original };
    expect(rewriteShadowrocketHosts([node, node], cycle)).toEqual({
      proxies: [],
      skippedReasons: { unresolved_hosts: 2 },
    });
    const safe = rewriteShadowrocketHosts([node], {
      ...cycle,
      [original]: ["alias.example.org", "::1", "1.1.1.1"],
    });
    expect(safe.proxies[0]?.server).toBe("1.1.1.1");
  });
});
