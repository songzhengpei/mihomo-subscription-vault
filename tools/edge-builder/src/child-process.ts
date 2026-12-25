import { spawn, type ChildProcess } from "node:child_process";
import { rm } from "node:fs/promises";

/**
 * Environment variables a local network engine actually needs on Windows,
 * macOS or Linux. Everything else (notably vault/admin tokens, proxy
 * credentials and NODE_OPTIONS) is dropped before spawning any child.
 */
const CHILD_ENV_ALLOWLIST = new Set(
  [
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "LANG",
    "LC_ALL",
    "TZ",
    "LD_LIBRARY_PATH",
    "DYLD_LIBRARY_PATH",
  ].map((name) => name.toUpperCase()),
);

export function sanitizeChildEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== "string") continue;
    if (!CHILD_ENV_ALLOWLIST.has(key.toUpperCase())) continue;
    sanitized[key] = value;
  }
  return sanitized;
}

/** Cross-platform PID liveness probe. EPERM means the process exists. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function waitForProcessExit(
  pid: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() <= deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return !isProcessAlive(pid);
}

function waitForChildExit(
  child: ChildProcess,
  timeoutMs: number,
): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("exit", onExit);
      resolve(exited);
    };
    const onExit = (): void => finish(true);
    const timer = setTimeout(() => finish(false), Math.max(0, timeoutMs));
    timer.unref?.();
    child.once("exit", onExit);
  });
}

/**
 * Gracefully stops a child, then uses taskkill /F /T on Windows as a bounded
 * fallback (a real Mihomo instance can leave a console process behind). The
 * caller still owns removal of the isolated temporary directory.
 */
export async function terminateChildProcess(
  child: ChildProcess,
  timeoutMs = 1500,
): Promise<void> {
  if (child.pid === undefined) return;
  if (child.exitCode !== null || child.signalCode !== null) return;

  try {
    child.kill();
  } catch {
    // It may have exited between the check and kill.
  }
  if (await waitForChildExit(child, timeoutMs)) return;

  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      let killer: ChildProcess;
      try {
        killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
          env: sanitizeChildEnvironment(),
        });
      } catch {
        resolve();
        return;
      }
      killer.once("error", () => resolve());
      killer.once("exit", () => resolve());
    });
  } else {
    try {
      child.kill("SIGKILL");
    } catch {
      // Ignore: the process may already be gone.
    }
  }
  const exited = await waitForChildExit(child, timeoutMs);
  if (!exited) {
    try {
      process.kill(child.pid, "SIGKILL");
    } catch {
      // Best effort only; cleanup below still removes the temporary files.
    }
    await waitForChildExit(child, timeoutMs);
  }
}

export async function removeDirectoryWithRetry(directory: string) {
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 8,
    retryDelay: 100,
  });
}
