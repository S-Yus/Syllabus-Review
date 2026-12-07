import rateLimits from "@config/rate-limits.json";
import { getEnv } from "@/lib/config/env";
import { Errors } from "@/lib/errors";
import { consumeRateLimits } from "@/server/redis/rate-limit";
import { shortTermIdentifier } from "@/server/redis/rotating-keys";

export async function adminLoginRateLimit(clientIp: string) {
  const ipId = await shortTermIdentifier("ip", getEnv().IP_RATE_LIMIT_SECRET, clientIp);
  const limit = await consumeRateLimits([{ scope: "admin", subject: ipId, rules: rateLimits.adminLogin.perIp }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);
}
