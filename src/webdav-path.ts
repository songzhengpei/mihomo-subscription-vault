export const DEFAULT_WEBDAV_REMOTE_PATH = "/clash-verge-rev-backup";

// Check each decoded segment, since a DAV server and its proxy may both
// unescape the path. Never allow decoding to introduce a new separator.
function safeSegment(segment: string): boolean {
  for (let depth = 0; depth < 5; depth++) {
    if (
      segment !== segment.trim() ||
      /^(?:\.|\.\.)$|[/\\?#:\u0000-\u001f\u007f\ud800-\udfff]/u.test(segment)
    )
      return false;
    if (!segment.includes("%")) return true;
    try {
      segment = decodeURIComponent(segment);
    } catch {
      return false;
    }
  }
  return false;
}

export function validateWebDAVRemotePath(raw: string): string | null {
  if (
    typeof raw !== "string" ||
    !raw.trim() ||
    raw.includes("//") ||
    !raw.split("/").every(safeSegment)
  ) {
    return "WebDAV 远程路径无效，请填写不含 .. 的备份目录";
  }
  return null;
}

// Legacy configurations name a ZIP. New configurations name its directory.
export function backupDirectory(path: string): string {
  const directory = /\.zip$/i.test(path)
    ? path.slice(0, path.lastIndexOf("/") + 1)
    : path;
  return directory.replace(/\/$/, "") || "/";
}
