import { afterEach, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const windows = process.platform === "win32";
const shell = windows
  ? resolve(
      execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(),
      "../../../usr/bin/sh.exe",
    )
  : "/bin/sh";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "relay-compose-"));
  dirs.push(cwd);
  const env = windows
    ? { ...process.env, PATH: dirname(shell) + ";" + process.env.PATH }
    : process.env;
  return {
    file: (name: string) => join(cwd, name),
    run: (input: string) =>
      spawnSync(shell, ["-s"], {
        cwd,
        env,
        input,
        encoding: "utf8",
        timeout: 10000,
      }),
  };
}

const script = (name: string) =>
  readFileSync("deploy/" + name, "utf8").replaceAll("\r\n", "\n");

it("rejects missing exemptions, fake DNS, and duplicate or malformed WAN addresses", () => {
  const { file, run } = fixture();
  const render = script("render-istoreos-direct.sh").replace(
    "/tmp/resolv.conf.d/resolv.conf.auto",
    "wan",
  );
  const exempt =
    "nft() { echo 'meta skgid 65534 counter packets 3 bytes 8 return'; }\n";
  writeFileSync(
    file("wan"),
    "nameserver 127.0.0.1\nnameserver 198.18.1.1\nnameserver 256.0.0.1\n",
  );
  expect(run(exempt + render).status).toBe(1);
  writeFileSync(
    file("wan"),
    "nameserver 192.0.2.1\nnameserver 192.0.2.1\nnameserver 198.19.0.2\n",
  );
  expect(run("nft() { :; }\n" + render).status).toBe(1);
  const result = run(exempt + render);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.match(/dns: .*/g)).toEqual(
    Array(2).fill('dns: ["192.0.2.1"]'),
  );
  expect(result.stdout).toContain('group_add: ["65532"]');
});

// All commands touching services are shell functions; no Docker daemon is required.
const mocks = `
curl() { echo '{"ok":true}'; }
sleep() { :; }
docker() {
  case "$*" in
    *working_dir*) pwd -P ;;
    *config_files*) echo "$(pwd -P)/docker-compose.yml" ;;
    *State.Pid*) echo 101 ;;
    *inspect*) echo image ;;
    *'config --quiet'*) : ;;
    *' config') printf 'user: "1000:65534"\nuser: "65532:65534"\n' ;;
    *' up '*) echo "$*" >> calls ;;
    logs*) echo "$registration" ;;
    *) return 2 ;;
  esac
}
set -- 'services: {}'
`;
it.each([true, false])(
  "only persists an activated override after registration (%s)",
  (registered) => {
    const { file, run } = fixture();
    writeFileSync(file("docker-compose.yml"), "services: {}\n");
    writeFileSync(file("status"), "Gid: 65534 65534 65534 65534\n");
    const payload =
      mocks +
      "registration='" +
      (registered ? "Registered tunnel connection" : "timeout") +
      "'\n" +
      script("activate-istoreos-direct.sh").replace(
        '"/proc/$pid/status"',
        "status",
      );
    const r = run(payload);
    expect(r.status, r.stderr).toBe(registered ? 0 : 1);
    expect(existsSync(file("docker-compose.override.yml"))).toBe(registered);
    const calls = readFileSync(file("calls"), "utf8");
    expect(calls.includes("compose -f docker-compose.yml up")).toBe(
      !registered,
    );
    if (registered) {
      expect(run(payload).status).toBe(1);
      expect(readFileSync(file("calls"), "utf8")).toBe(calls);
    }
  },
);

it("reports differing exits without printing public IPs or response text", () => {
  const probe = script("check-istoreos-relay.sh")
    .split("<<'RELAYNODE'\n")[1]!
    .split("\nRELAYNODE")[0]!;
  const input = probe.replace(
    'import { lookup } from "node:dns/promises";',
    `
    const lookup=async()=>({address:"192.0.2.1"});
    globalThis.fetch=async (_,opts)=>new Response(
      JSON.parse(opts.body).url.includes("amazonaws")?"192.0.2.2 private":"192.0.2.1",
      {headers:{"x-vault-relay":"1"}});
  `,
  );
  const result = spawnSync(process.execPath, ["--input-type=module"], {
    input,
    encoding: "utf8",
    env: { ...process.env, RELAY_CHECK_REFERENCE: "192.0.2.1" },
  });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain("distinct exits: 2");
  expect(result.stdout).not.toMatch(/192\.0\.2|private/);
});
