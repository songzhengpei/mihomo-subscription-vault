// Use the same accepted fields for downloads and offline client exports.
export function validUserinfo(
  subscriptionUserinfo: string | undefined,
): subscriptionUserinfo is string {
  return Boolean(
    subscriptionUserinfo &&
    subscriptionUserinfo.length <= 1024 &&
    /^[\x20-\x7e]+$/.test(subscriptionUserinfo) &&
    subscriptionUserinfo
      .replace(/;\s*$/, "")
      .split(";")
      .every((field) =>
        /^\s*(?:upload|download|total|expire|up|down)\s*=\s*\d+\s*$/i.test(
          field,
        ),
      ),
  );
}
