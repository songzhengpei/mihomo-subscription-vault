import { describe, expect, it, vi } from "vitest";
import {
  fetchRemoteSubscription,
  createRelayServer,
  isPrivateAddress,
  resolvePublicAddresses,
  validateRemoteUrl,
} from "../scripts/upstream-relay.mjs";

const publicResolver = vi
  .fn()
  .mockResolvedValue([{ address: "203.0.114.10", family: 4 }]);

describe("private upstream relay", () => {
  it.each([200, 403])(
    "fetches only the supplied subscription URL with status %s, ignoring legacy authorization settings",
    async (status) => {
      vi.stubEnv(
        "RELAY_PREFLIGHTS",
        '{"https://airport.example":"https://airport.example/enable?token=old"}',
      );
      const sourceUrl = "https://airport.example/sub?token=new";
      const sourceBody =
        status === 200 ? "proxies: []" : "manual authorization required";
      const fetchImpl = vi
        .fn()
        .mockResolvedValue(new Response(sourceBody, { status }));
      const server = createRelayServer({ fetchImpl, resolver: publicResolver });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      try {
        const address = server.address() as { port: number };
        const response = await fetch(`http://127.0.0.1:${address.port}/fetch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: sourceUrl }),
        });
        expect(response.status).toBe(status);
        expect(await response.text()).toBe(sourceBody);
        expect(fetchImpl).toHaveBeenCalledOnce();
        expect(fetchImpl.mock.calls[0]?.[0].href).toBe(sourceUrl);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        vi.unstubAllEnvs();
      }
    },
  );

  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "100.64.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:192.168.1.1",
    "::ffff:7f00:1",
    "0:0:0:0:0:ffff:c0a8:1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
  ])("rejects private or reserved address %s", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each([
    "[::ffff:7f00:1]",
    "[::ffff:127.0.0.1]",
    "[::1]",
    "localhost.",
    "a.localhost.",
    "metadata.google.internal.",
  ])("blocks %s before DNS lookup", async (host) => {
    const resolver = vi.fn();
    await expect(
      validateRemoteUrl(`https://${host}/`, resolver),
    ).rejects.toThrow("URL_PRIVATE");
    expect(resolver).not.toHaveBeenCalled();
  });

  it("allows public IPv6 literals without a DNS lookup", async () => {
    const resolver = vi.fn();
    await validateRemoteUrl("https://[2606:4700:4700::1111]/", resolver);
    expect(resolver).not.toHaveBeenCalled();
    expect(isPrivateAddress("::ffff:808:808")).toBe(false);
    expect(isPrivateAddress("192.88.98.1")).toBe(false);
  });

  it("cancels the redirect body before rejecting a private destination", async () => {
    const cancel = vi.fn();
    const redirect = new Response(new ReadableStream({ cancel }), {
      status: 302,
      headers: { Location: "https://[::ffff:7f00:1]/private" },
    });
    const fetchImpl = vi.fn().mockResolvedValue(redirect);
    await expect(
      fetchRemoteSubscription(
        { url: "https://airport.example/sub" },
        { fetchImpl, resolver: publicResolver },
      ),
    ).rejects.toThrow("URL_PRIVATE");
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("requires HTTPS and rejects embedded credentials", async () => {
    await expect(
      validateRemoteUrl("http://public.example/sub", publicResolver),
    ).rejects.toThrow("URL_PROTOCOL");
    await expect(
      validateRemoteUrl(
        "https://user:secret@public.example/sub",
        publicResolver,
      ),
    ).rejects.toThrow("URL_CREDENTIALS");
  });

  it("rejects hostnames resolving to any private address", async () => {
    const resolver = vi.fn().mockResolvedValue([
      { address: "203.0.114.10", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]);
    await expect(
      validateRemoteUrl("https://mixed.example/sub", resolver),
    ).rejects.toThrow("URL_PRIVATE");
  });

  it("validates Fake-IP DNS environments through public DNS answers", async () => {
    const lookupImpl = vi
      .fn()
      .mockResolvedValue([{ address: "198.18.1.165", family: 4 }]);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          Status: 0,
          Answer: [{ type: 1, data: "104.21.26.21" }],
        }),
      )
      .mockResolvedValueOnce(Response.json({ Status: 0, Answer: [] }));

    const addresses = await resolvePublicAddresses("airport.example", {
      lookupImpl,
      fetchImpl,
    });

    expect(addresses).toEqual([{ address: "104.21.26.21", family: 4 }]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("uses the client UA and follows only validated redirects", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "https://cdn.example/profile" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("proxies:\n  - name: relay", {
          status: 200,
          headers: {
            "Content-Type": "text/yaml",
            "Subscription-Userinfo": "upload=0; download=0; total=1",
          },
        }),
      );

    const result = await fetchRemoteSubscription(
      {
        url: "https://airport.example/sub",
        userAgent: "SlClash/v9.9.9 clash-verge Platform/android",
        maxBytes: 4096,
        maxRedirects: 2,
        timeoutMs: 5000,
      },
      { fetchImpl, resolver: publicResolver },
    );

    expect(result.status).toBe(200);
    expect(result.finalHost).toBe("cdn.example");
    expect(new TextDecoder().decode(result.body)).toContain("proxies:");
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      new URL("https://airport.example/sub"),
      expect.objectContaining({
        method: "GET",
        redirect: "manual",
        headers: expect.objectContaining({
          "User-Agent": "SlClash/v9.9.9 clash-verge Platform/android",
        }),
      }),
    );
  });

  it("enforces the response size limit", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response("x".repeat(2048), {
        headers: { "Content-Length": "2048" },
      }),
    );
    await expect(
      fetchRemoteSubscription(
        {
          url: "https://airport.example/sub",
          maxBytes: 1024,
        },
        { fetchImpl, resolver: publicResolver },
      ),
    ).rejects.toThrow("RESPONSE_TOO_LARGE");
  });
});
