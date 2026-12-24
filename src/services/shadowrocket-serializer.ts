import { isIP } from "node:net";
import type { ProxyNode } from "../types.ts";
import {
  isShadowrocketType,
  shadowrocketServer,
} from "./shadowrocket-hosts.ts";

export interface ShadowrocketSerializeResult {
  uris: string[];
  base64: string;
  exportedCount: number;
  skippedCount: number;
  skippedTypes: Record<string, number>;
  skippedReasons: Record<string, number>;
}

function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  // Every non-final block must end on a full Base64 triple.
  const block = 3 * 4096;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += block) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + block))));
  }
  return chunks.join("");
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === "string" && !/[\r\n\0]/.test(value);
}

function transport(node: ProxyNode, query: Record<string, string>): boolean {
  const ws = node["ws-opts"];
  const grpc = node["grpc-opts"];
  const network = node.network ?? (ws ? "ws" : grpc ? "grpc" : "tcp");
  if (network === "tcp") return !ws && !grpc;
  if (!/^(trojan|vless|vmess)$/i.test(node.type)) return false;

  if (network === "ws" && !grpc) {
    if (ws !== undefined && !record(ws)) return false;
    const path = ws?.path ?? "/";
    const headers = ws?.headers ?? {};
    if (
      !text(path) ||
      !record(headers) ||
      ws?.["max-early-data"] ||
      ws?.["v2ray-http-upgrade"]
    )
      return false;
    query.type = "ws";
    query.obfs = "websocket";
    query.path = path;
    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() !== "host" || !text(value)) return false;
      query.obfsParam = query.host = value;
    }
    return true;
  }
  if (network === "grpc" && !ws) {
    if (grpc !== undefined && !record(grpc)) return false;
    const service = grpc?.["grpc-service-name"] ?? "";
    if (!text(service)) return false;
    query.type = query.obfs = "grpc";
    query.path = query.serviceName = service;
    return true;
  }
  return false;
}

// DNS eligibility checks validate options without generating links. Only the
// final, possibly rewritten node pays the URI and Base64 encoding cost.
type UriPlan = { encode: () => string } | { reason: string };
type Params = Record<string, string>;

function nonblank(value: unknown): value is string {
  return text(value) && !!value.trim();
}

function credential(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : value;
}

function queryString(fields: Params) {
  return Object.entries(fields)
    .map(([key, value]) => key + "=" + encodeURIComponent(value))
    .join("&");
}

// SIP002's plugin grammar is escaped first, then the entire argument is
// percent-encoded once. Delimiters inside paths must never become flags.
function pluginValue(value: string) {
  return value.replace(/[:;=\\]/g, "\\$&");
}

function pluginArgument(
  plugin: unknown,
  opts: unknown,
  sni?: string,
): string | undefined {
  if (!record(opts)) return;
  if (
    plugin === "obfs" ||
    plugin === "simple-obfs" ||
    plugin === "obfs-local"
  ) {
    if (
      Object.keys(opts).some(
        (key) => !["mode", "obfs", "host", "obfs-host"].includes(key),
      )
    )
      return;
    const mode = opts.mode ?? opts.obfs;
    const host = opts.host ?? opts["obfs-host"];
    if (mode !== "http" && mode !== "tls") return;
    if (host !== undefined && !nonblank(host)) return;
    return (
      "obfs-local;obfs=" +
      mode +
      (host ? ";obfs-host=" + pluginValue(host) : "")
    );
  }
  if (plugin !== "v2ray-plugin") return;
  const mode = opts.mode ?? "websocket";
  if (mode !== "websocket") return;
  const options = ["v2ray-plugin", "mode=websocket"];
  for (const key of Object.keys(opts)) {
    if (
      ![
        "mode",
        "tls",
        "host",
        "path",
        "mux",
        "skip-cert-verify",
        "headers",
      ].includes(key)
    )
      return;
  }
  if (
    opts.headers !== undefined &&
    (!record(opts.headers) || Object.keys(opts.headers).length)
  )
    return;
  if (
    opts["skip-cert-verify"] !== undefined &&
    opts["skip-cert-verify"] !== false
  )
    return;
  if (opts.tls === true) options.push("tls");
  else if (opts.tls !== undefined && opts.tls !== false) return;
  for (const key of ["host", "path"]) {
    // SIP002 has no separate SNI field. A TLS WebSocket plugin without a
    // custom Host still needs the original DNS name after a hosts rewrite.
    const value = key === "host" && opts.tls && !opts.host ? sni : opts[key];
    if (value === undefined) continue;
    if (!text(value)) return;
    if (value) options.push(key + "=" + pluginValue(value));
  }
  if (opts.mux !== undefined) {
    if (
      typeof opts.mux !== "boolean" &&
      !(typeof opts.mux === "string" && /^\d+$/.test(opts.mux))
    )
      return;
    options.push(
      "mux=" +
        (typeof opts.mux === "boolean" ? (opts.mux ? "1" : "0") : opts.mux),
    );
  }
  return options.join(";");
}

function shadowsocks(
  node: ProxyNode,
  password: string,
  endpoint: string,
  label: string,
  sni?: string,
): UriPlan {
  const cipher = node.cipher;
  if (!nonblank(cipher) || !/^[\w.-]+$/.test(cipher))
    return { reason: "unsupported_type" };
  let plugin: string | undefined;
  if (node.plugin || node["plugin-opts"]) {
    plugin = pluginArgument(node.plugin, node["plugin-opts"] ?? {}, sni);
    if (!plugin) return { reason: "unsupported_plugin" };
  }
  return {
    encode: () => {
      const userinfo = cipher.startsWith("2022-blake3-")
        ? encodeURIComponent(cipher) + ":" + encodeURIComponent(password)
        : encodeBase64(cipher + ":" + password)
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/=+$/, "");
      const suffix = plugin ? "/?plugin=" + encodeURIComponent(plugin) : "";
      return (
        "ss://" +
        userinfo +
        "@" +
        endpoint +
        suffix +
        "#" +
        encodeURIComponent(label)
      );
    },
  };
}

function vmess(
  node: ProxyNode,
  uuid: string,
  server: string,
  port: number,
  name: string,
  query: Params,
): UriPlan {
  const aid = node.alterId ?? node["alter-id"] ?? 0;
  if (!(
    (typeof aid === "number" || typeof aid === "string") &&
    /^\d+$/.test(String(aid)) &&
    Number(aid) <= 65535
  ))
    return { reason: "invalid_alter_id" };
  const cipher = node.cipher ?? "auto";
  if (!nonblank(cipher)) return { reason: "invalid_cipher" };
  return {
    encode: () => {
      const net = query.type ?? "tcp";
      const doc: Record<string, string> = {
        v: "2",
        ps: name,
        add: server,
        port: String(port),
        id: uuid,
        aid: String(aid),
        scy: cipher,
        net,
        type: net === "grpc" ? "gun" : "none",
        host: query.host ?? "",
        path: query.path ?? "",
        tls: node.tls ? "tls" : "",
        sni: node.tls ? (query.sni ?? "") : "",
        alpn: node.tls ? (query.alpn ?? "") : "",
        fp: node.tls ? (query.fp ?? "") : "",
      };
      if (node.tls && query.allowInsecure !== undefined) {
        doc.insecure = query.allowInsecure;
      }
      return "vmess://" + encodeBase64(JSON.stringify(doc));
    },
  };
}

function vless(
  node: ProxyNode,
  server: string,
  query: Params,
): string | undefined {
  query.type ??= "tcp";
  query.encryption = "none";
  if (node.encryption && node.encryption !== "none")
    return "unsupported_feature";
  if (node.flow !== undefined) {
    if (!text(node.flow)) return "invalid_flow";
    if (node.flow) query.flow = node.flow;
  }
  const reality = node["reality-opts"];
  if (reality !== undefined || node.security === "reality") {
    const sni = query.sni ?? (!isIP(server) ? server : undefined);
    if (
      !record(reality) ||
      !nonblank(reality["public-key"]) ||
      !nonblank(query.fp) ||
      !sni ||
      node["disable-sni"] ||
      node.tls === false
    )
      return "invalid_reality";
    const sid = credential(reality["short-id"] ?? "");
    if (!text(sid)) return "invalid_reality";
    query.security = "reality";
    query.sni = query.peer = sni;
    query.pbk = reality["public-key"];
    if (sid) query.sid = sid;
  } else {
    if (
      node.security !== undefined &&
      node.security !== "tls" &&
      node.security !== "none"
    )
      return "unsupported_feature";
    query.security = node.tls || node.security === "tls" ? "tls" : "none";
    if (query.security === "none") {
      delete query.sni;
      delete query.peer;
      delete query.allowInsecure;
      delete query.alpn;
      delete query.fp;
      delete query["disable-sni"];
    }
  }
}

function planUri(node: ProxyNode): UriPlan {
  if (!isShadowrocketType(node.type)) return { reason: "unsupported_type" };
  const type = node.type.toLowerCase();
  if (type === "tuic" && node.token !== undefined)
    return { reason: "unsupported_tuic_v4" };
  // Never silently remove certificate pins, client authentication or
  // additional encryption from an otherwise supported protocol.
  const ss = node["ss-opts"];
  const ech = node["ech-opts"];
  if (
    node["dialer-proxy"] ||
    (type !== "vless" && node["reality-opts"]) ||
    (ss && !(record(ss) && ss.enabled === false)) ||
    (ech && !(record(ech) && ech.enable === false)) ||
    node.fingerprint ||
    node["name-cert-verify"] ||
    node.certificate ||
    node["private-key"] ||
    (type !== "ss" && node.plugin)
  ) {
    return { reason: "unsupported_feature" };
  }
  const server = shadowrocketServer(node.server);
  if (!server) return { reason: "invalid_server" };
  const host = server.includes(":") ? `[${server}]` : server;
  const port =
    typeof node.port === "string" && /^\d+$/.test(node.port.trim())
      ? Number(node.port)
      : node.port;
  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    if (type === "hysteria2" && node.ports)
      return { reason: "unsupported_port_hopping" };
    return { reason: "invalid_port" };
  }
  const endpoint = host + ":" + port;
  const password = credential(node.password);
  const name = node.name.replace(/[\r\n\0]/g, "").trim();
  if (!name) return { reason: "invalid_name" };

  const query: Record<string, string> = {};
  const sni = node.sni || node.servername;
  const disableSni = node["disable-sni"];
  const skip = node["skip-cert-verify"];
  if (
    [
      disableSni,
      skip,
      node.udp,
      ...(type === "trojan" || type === "anytls" ? [] : [node.tls]),
    ].some((value) => value !== undefined && typeof value !== "boolean")
  )
    return { reason: "invalid_option" };
  const quic = type === "hysteria2" || type === "tuic";
  const hasTls =
    type === "trojan" ||
    type === "anytls" ||
    quic ||
    (type === "vless" &&
      (node.tls === true ||
        node.security === "tls" ||
        node.security === "reality" ||
        node["reality-opts"] !== undefined)) ||
    ((type === "vmess" || type === "socks5" || type === "http") &&
      node.tls === true);
  let validatedSni: string | undefined;
  if (disableSni) {
    if (hasTls) query["disable-sni"] = "1";
  } else if (sni) {
    if (!text(sni) || !sni.trim()) return { reason: "invalid_sni" };
    validatedSni = sni.trim();
    if (hasTls) {
      query.sni = validatedSni;
      if (type === "trojan" || type === "anytls" || type === "vless")
        query.peer = query.sni;
    }
  }
  const insecureKey =
    type === "tuic"
      ? "allow_insecure"
      : type === "hysteria2" || type === "anytls"
        ? "insecure"
        : "allowInsecure";
  if (hasTls) query[insecureKey] = skip ? "1" : "0";
  if (node.alpn !== undefined) {
    const values = Array.isArray(node.alpn) ? node.alpn : [node.alpn];
    if (!values.every((value) => text(value) && value.length))
      return { reason: "invalid_alpn" };
    if (hasTls && values.length) query.alpn = values.join(",");
  }
  const fp = node["client-fingerprint"];
  if (fp !== undefined) {
    if (!text(fp)) return { reason: "invalid_fingerprint" };
    // Shadowrocket's uTLS browser fingerprints (e.g. chrome) break handshakes on
    // raw-IP endpoints without a domain SNI, and QUIC protocols do not use TCP uTLS.
    if (fp && hasTls && !quic && !(isIP(server) && !query.sni)) query.fp = fp;
  }
  if (node.udp !== undefined && !quic) query.udp = node.udp ? "1" : "0";
  if (!transport(node, query)) return { reason: "unsupported_transport" };
  const uri = (scheme: string, auth: () => string, path = ""): UriPlan => ({
    encode() {
      const userinfo = auth();
      const authority = (userinfo ? userinfo + "@" : "") + endpoint;
      const qs = queryString(query);
      return (
        scheme +
        "://" +
        authority +
        path +
        (qs ? "?" + qs : "") +
        "#" +
        encodeURIComponent(name)
      );
    },
  });
  if (type === "socks5" || type === "http") {
    const username = credential(node.username);
    if (
      (username !== undefined && !text(username)) ||
      (password !== undefined && !text(password))
    )
      return { reason: "invalid_credentials" };
    const auth = () =>
      username || password
        ? encodeURIComponent(username ?? "") +
          ":" +
          encodeURIComponent(password ?? "")
        : "";
    if (type === "socks5" && node.tls) query.tls = "1";
    return uri(type === "http" && node.tls ? "https" : type, auth);
  }
  if (type === "vmess" || type === "vless") {
    const uuid = node.uuid;
    if (!nonblank(uuid)) return { reason: "invalid_uuid" };
    if (type === "vmess") return vmess(node, uuid, server, port, name, query);
    const reason = vless(node, server, query);
    return reason ? { reason } : uri(type, () => encodeURIComponent(uuid));
  }
  if (typeof password !== "string" || !password.trim())
    return { reason: "invalid_password" };
  if (type === "ss")
    return shadowsocks(node, password, endpoint, name, validatedSni);
  if (type === "tuic") {
    const uuid = node.uuid;
    if (!nonblank(uuid)) return { reason: "invalid_uuid" };
    for (const [field, key] of [
      ["congestion-controller", "congestion_control"],
      ["udp-relay-mode", "udp_relay_mode"],
    ] as const) {
      const value = node[field] ?? node[key];
      if (value === undefined) continue;
      if (!nonblank(value)) return { reason: "invalid_option" };
      query[key] = value;
    }
    return uri(
      type,
      () => encodeURIComponent(uuid) + ":" + encodeURIComponent(password),
    );
  }
  if (
    type === "hysteria2" &&
    (node.obfs || node["obfs-password"] !== undefined)
  ) {
    const secret = credential(node["obfs-password"]);
    if (!nonblank(node.obfs) || !nonblank(secret))
      return { reason: "invalid_obfs" };
    query.obfs = node.obfs;
    query["obfs-password"] = secret;
  }
  return uri(
    type,
    () => encodeURIComponent(password),
    type === "anytls" || type === "hysteria2" ? "/" : "",
  );
}

function serializeSafely(
  node: ProxyNode,
): { uri: string } | { reason: string } {
  try {
    const plan = planUri(node);
    return "reason" in plan ? plan : { uri: plan.encode() };
  } catch (error) {
    // A malformed UTF-16 field must not invalidate other nodes.
    if (!(error instanceof URIError)) throw error;
    return { reason: "invalid_encoding" };
  }
}

export function shadowrocketSkipReason(node: ProxyNode): string | undefined {
  const result = planUri(node);
  return "reason" in result ? result.reason : undefined;
}

export function serializeShadowrocket(
  proxies: ProxyNode[],
): ShadowrocketSerializeResult {
  const uris: string[] = [];
  const skippedTypes: Record<string, number> = Object.create(null);
  const skippedReasons: Record<string, number> = {};
  for (const node of proxies) {
    const result = serializeSafely(node);
    if ("uri" in result) {
      uris.push(result.uri);
    } else {
      const type = node.type.toLowerCase();
      skippedTypes[type] = (skippedTypes[type] ?? 0) + 1;
      skippedReasons[result.reason] = (skippedReasons[result.reason] ?? 0) + 1;
    }
  }
  return {
    uris,
    base64: encodeBase64(uris.join("\n")),
    exportedCount: uris.length,
    skippedCount: proxies.length - uris.length,
    skippedTypes,
    skippedReasons,
  };
}
