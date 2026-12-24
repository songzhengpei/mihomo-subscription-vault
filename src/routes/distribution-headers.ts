import { validUserinfo } from "../services/subscription-userinfo.ts";
import type { ProviderDistributionMetadata } from "../types.ts";
import { validateUrl } from "../security/ssrf.ts";

export function distributionHeaders(
  headers: Headers,
  metadata: Pick<
    ProviderDistributionMetadata,
    "subscriptionUserinfo" | "profileUpdateInterval" | "profileWebPageUrl"
  >,
) {
  const { subscriptionUserinfo, profileUpdateInterval, profileWebPageUrl } =
    metadata;
  if (validUserinfo(subscriptionUserinfo))
    headers.set("subscription-userinfo", subscriptionUserinfo);
  if (profileUpdateInterval && /^\d{1,9}$/.test(profileUpdateInterval))
    headers.set("profile-update-interval", profileUpdateInterval);
  if (
    profileWebPageUrl &&
    profileWebPageUrl.length <= 2048 &&
    /^[\x21-\x7e]+$/.test(profileWebPageUrl) &&
    validateUrl(profileWebPageUrl).valid
  ) {
    const url = new URL(profileWebPageUrl);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    )
      headers.set("profile-web-page-url", profileWebPageUrl);
  }
}
