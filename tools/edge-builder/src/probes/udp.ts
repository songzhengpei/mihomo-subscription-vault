import { randomBytes } from "node:crypto";
import dgram from "node:dgram";
import net from "node:net";
import type { ProbeObservation, UdpFacts } from "../planner";

export const DEFAULT_STUN_HOST = "stun.cloudflare.com";
export const DEFAULT_STUN_PORT = 3478;
export const DEFAULT_UDP_PROBE_TIMEOUT_MS = 4000;

const STUN_BINDING_REQUEST = 0x0001;
const STUN_BINDING_SUCCESS = 0x0101;
const STUN_MAGIC_COOKIE = 0x2112a442;

export interface UdpProbeOptions {
  /** Loopback SOCKS5/mixed proxy port bound to the single node under test. */
  proxyPort: number;
  /** Optional proxy host; defaults to 127.0.0.1. */
  proxyHost?: string;
  /** Optional node YAML UDP declaration; when explicitly false, returns FAIL with 0 packets. */
  nodeUdpDeclared?: boolean;
  /** STUN target host (IPv4 literal or domain name). Defaults to stun.cloudflare.com. */
  targetHost?: string;
  /** STUN target UDP port. Defaults to 3478. */
  targetPort?: number;
  /** Total timeout in milliseconds for handshake + UDP round-trip. */
  timeoutMs?: number;
  /** Optional abort signal. */
  signal?: AbortSignal;
}

/** Builds a minimal 20-byte RFC 5389 STUN Binding Request. */
export function buildStunBindingRequest(
  transactionId: Buffer = randomBytes(12),
): { packet: Buffer; transactionId: Buffer } {
  if (transactionId.length !== 12) {
    throw new Error("STUN transactionId 必须为 12 字节");
  }
  const packet = Buffer.alloc(20);
  packet.writeUInt16BE(STUN_BINDING_REQUEST, 0);
  packet.writeUInt16BE(0, 2);
  packet.writeUInt32BE(STUN_MAGIC_COOKIE, 4);
  transactionId.copy(packet, 8);
  return { packet, transactionId };
}

/** Validates a raw STUN Binding Success Response without exposing mapped IP addresses. */
export function isValidStunBindingResponse(
  payload: Buffer,
  expectedTransactionId: Buffer,
): boolean {
  if (payload.length < 20) return false;
  if (payload.readUInt16BE(0) !== STUN_BINDING_SUCCESS) return false;
  if (payload.readUInt32BE(4) !== STUN_MAGIC_COOKIE) return false;
  return payload.subarray(8, 20).equals(expectedTransactionId);
}

/** Encodes a SOCKS5 UDP datagram header (RFC 1928) for IPv4 or DOMAINNAME targets. */
export function encodeSocks5UdpDatagram(
  targetHost: string,
  targetPort: number,
  payload: Buffer,
): Buffer {
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(targetPort, 0);
  if (net.isIP(targetHost) === 4) {
    const octets = targetHost.split(".").map((part) => Number(part));
    const header = Buffer.from([
      0x00,
      0x00,
      0x00,
      0x01,
      octets[0]!,
      octets[1]!,
      octets[2]!,
      octets[3]!,
    ]);
    return Buffer.concat([header, portBuf, payload]);
  }
  const hostBuf = Buffer.from(targetHost, "ascii");
  if (hostBuf.length === 0 || hostBuf.length > 255) {
    throw new Error(`非法 STUN 目标主机名：${targetHost}`);
  }
  const header = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x03, hostBuf.length]),
    hostBuf,
    portBuf,
  ]);
  return Buffer.concat([header, payload]);
}

/** Strips the RFC 1928 SOCKS5 UDP header and returns the inner payload (null if malformed/fragmented). */
export function decodeSocks5UdpDatagram(datagram: Buffer): Buffer | null {
  if (datagram.length < 10) return null;
  if (datagram[0] !== 0x00 || datagram[1] !== 0x00) return null;
  // Fragmented SOCKS5 UDP (FRAG != 0) is not supported.
  if (datagram[2] !== 0x00) return null;
  const atyp = datagram[3];
  let offset = 4;
  if (atyp === 0x01) {
    offset += 4;
  } else if (atyp === 0x03) {
    if (datagram.length < 5) return null;
    const len = datagram[4]!;
    offset += 1 + len;
  } else if (atyp === 0x04) {
    offset += 16;
  } else {
    return null;
  }
  offset += 2; // DST.PORT
  if (datagram.length < offset) return null;
  return datagram.subarray(offset);
}

function parseSocks5AssociateReply(
  buf: Buffer,
  fallbackHost: string,
):
  | { status: "incomplete" }
  | { status: "ok"; relayHost: string; relayPort: number }
  | { status: "rejected"; rep: number }
  | { status: "invalid" } {
  if (buf.length < 4) return { status: "incomplete" };
  if (buf[0] !== 0x05) return { status: "invalid" };
  const rep = buf[1]!;
  if (rep !== 0x00) return { status: "rejected", rep };
  const atyp = buf[3]!;
  let addrEnd = 4;
  let host = fallbackHost;
  if (atyp === 0x01) {
    if (buf.length < 10) return { status: "incomplete" };
    const ip = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
    host = ip === "0.0.0.0" ? fallbackHost : ip;
    addrEnd = 8;
  } else if (atyp === 0x03) {
    if (buf.length < 5) return { status: "incomplete" };
    const len = buf[4]!;
    if (buf.length < 5 + len + 2) return { status: "incomplete" };
    const domain = buf.subarray(5, 5 + len).toString("ascii");
    host = domain.length > 0 ? domain : fallbackHost;
    addrEnd = 5 + len;
  } else if (atyp === 0x04) {
    if (buf.length < 22) return { status: "incomplete" };
    host = fallbackHost;
    addrEnd = 20;
  } else {
    return { status: "invalid" };
  }
  const relayPort = buf.readUInt16BE(addrEnd);
  if (relayPort <= 0 || relayPort > 65535) return { status: "invalid" };
  return { status: "ok", relayHost: host, relayPort };
}

/**
 * Probes real UDP forwarding through a single node's isolated loopback SOCKS5/mixed
 * listener using one 20-byte RFC 5389 STUN Binding Request on UDP port 3478.
 *
 * Four-state semantics:
 *   - PASS: valid STUN Binding Success Response with matching transaction ID.
 *   - FAIL: node config declares `udp: false`, SOCKS5 explicitly rejects UDP ASSOCIATE,
 *           or STUN request times out without a valid response.
 *   - UNKNOWN: local loopback proxy connection/socket error before UDP test completes.
 */
export async function probeUdp(
  options: UdpProbeOptions,
): Promise<ProbeObservation<UdpFacts>> {
  if (options.signal?.aborted) {
    throw new DOMException("UDP probe aborted", "AbortError");
  }
  if (options.nodeUdpDeclared === false) {
    return {
      state: "FAIL",
      facts: { reason: "udp-disabled-in-config", protocol: "stun" },
    };
  }

  const proxyHost = options.proxyHost ?? "127.0.0.1";
  const proxyPort = options.proxyPort;
  const targetHost = options.targetHost ?? DEFAULT_STUN_HOST;
  const targetPort = options.targetPort ?? DEFAULT_STUN_PORT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_UDP_PROBE_TIMEOUT_MS;

  return new Promise<ProbeObservation<UdpFacts>>((resolve, reject) => {
    const startedAt = Date.now();
    let settled = false;
    let stage: "connect" | "greeting" | "associate" | "stun" = "connect";
    let tcpBuf: Buffer = Buffer.alloc(0);
    let tcpSocket: net.Socket | null = null;
    let udpSocket: dgram.Socket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
      if (udpSocket) {
        try {
          udpSocket.close();
        } catch {
          /* ignore */
        }
        udpSocket = null;
      }
      if (tcpSocket) {
        try {
          tcpSocket.destroy();
        } catch {
          /* ignore */
        }
        tcpSocket = null;
      }
    };

    const finish = (obs: ProbeObservation<UdpFacts>) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(obs);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException("UDP probe aborted", "AbortError"));
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    timer = setTimeout(() => {
      if (stage === "stun") {
        finish({
          state: "FAIL",
          facts: { reason: "udp-timeout", protocol: "stun" },
        });
      } else {
        finish({
          state: "UNKNOWN",
          facts: { reason: `proxy-${stage}-timeout`, protocol: "stun" },
        });
      }
    }, timeoutMs);

    const { packet: stunPacket, transactionId } = buildStunBindingRequest();

    const startStunExchange = (relayHost: string, relayPort: number) => {
      stage = "stun";
      const udp = dgram.createSocket("udp4");
      udpSocket = udp;
      udp.on("error", () => {
        finish({
          state: "UNKNOWN",
          facts: { reason: "local-udp-socket-error", protocol: "stun" },
        });
      });
      udp.on("message", (msg) => {
        const inner = decodeSocks5UdpDatagram(msg);
        if (inner && isValidStunBindingResponse(inner, transactionId)) {
          finish({
            state: "PASS",
            facts: {
              latencyMs: Math.max(0, Date.now() - startedAt),
              protocol: "stun",
            },
          });
        }
      });
      udp.bind(0, "127.0.0.1", () => {
        if (settled) return;
        let datagram: Buffer;
        try {
          datagram = encodeSocks5UdpDatagram(
            targetHost,
            targetPort,
            stunPacket,
          );
        } catch {
          finish({
            state: "UNKNOWN",
            facts: { reason: "invalid-stun-target", protocol: "stun" },
          });
          return;
        }
        udp.send(datagram, relayPort, relayHost, (err) => {
          if (err) {
            finish({
              state: "UNKNOWN",
              facts: { reason: "udp-send-failed", protocol: "stun" },
            });
          }
        });
      });
    };

    const socket = net.connect({ host: proxyHost, port: proxyPort });
    tcpSocket = socket;
    socket.on("error", () => {
      finish({
        state: "UNKNOWN",
        facts: {
          reason:
            stage === "connect"
              ? "proxy-connect-failed"
              : "proxy-tcp-error",
          protocol: "stun",
        },
      });
    });
    socket.on("close", () => {
      if (!settled) {
        finish({
          state: stage === "stun" ? "FAIL" : "UNKNOWN",
          facts: {
            reason:
              stage === "stun"
                ? "udp-association-closed"
                : "proxy-closed-early",
            protocol: "stun",
          },
        });
      }
    });
    socket.on("connect", () => {
      stage = "greeting";
      // SOCKS5 version 5, 1 auth method, 0x00 (No Auth)
      socket.write(Buffer.from([0x05, 0x01, 0x00]));
    });
    socket.on("data", (chunk: Buffer) => {
      if (settled) return;
      tcpBuf = Buffer.concat([tcpBuf, chunk]);
      if (stage === "greeting") {
        if (tcpBuf.length < 2) return;
        const ver = tcpBuf[0];
        const method = tcpBuf[1];
        tcpBuf = tcpBuf.subarray(2);
        if (ver !== 0x05 || method !== 0x00) {
          finish({
            state: "UNKNOWN",
            facts: { reason: "socks5-auth-rejected", protocol: "stun" },
          });
          return;
        }
        stage = "associate";
        // VER=5, CMD=3 (UDP ASSOCIATE), RSV=0, ATYP=1 (IPv4), 0.0.0.0:0
        socket.write(
          Buffer.from([0x05, 0x03, 0x00, 0x01, 0, 0, 0, 0, 0, 0]),
        );
      }
      if (stage === "associate") {
        const parsed = parseSocks5AssociateReply(tcpBuf, proxyHost);
        if (parsed.status === "incomplete") return;
        if (parsed.status === "rejected") {
          // REP 0x02 (not allowed) or 0x07 (command not supported) means UDP unsupported.
          finish({
            state:
              parsed.rep === 0x02 || parsed.rep === 0x07 ? "FAIL" : "UNKNOWN",
            facts: {
              reason: `socks5-udp-rep-${parsed.rep}`,
              protocol: "stun",
            },
          });
          return;
        }
        if (parsed.status === "invalid") {
          finish({
            state: "UNKNOWN",
            facts: { reason: "socks5-associate-invalid", protocol: "stun" },
          });
          return;
        }
        startStunExchange(parsed.relayHost, parsed.relayPort);
      }
    });
  });
}
