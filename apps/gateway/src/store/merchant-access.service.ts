import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

const CACHE_TTL_MS = 30_000;

/**
 * Asks the IAM what a signed-in user may do on a given client.
 *
 * Merchants sign in to the commerce admin through a shared SiteHaus app, so
 * their token's own permissions are for that app, not for their store. The
 * IAM's `/auth/me` answers for another client when a SiteHaus app names it in
 * `x-client-id`, which is how a store's admin learns what this user may do
 * there. An empty list means no access. Any failure also means no access.
 */
@Injectable()
export class MerchantAccessService {
  private readonly logger = new Logger(MerchantAccessService.name);
  private readonly cache = new Map<string, { permissions: string[]; expiresAt: number }>();

  constructor(private readonly config: ConfigService) {}

  async permissionsOn(accessToken: string, clientId: string): Promise<string[]> {
    const key = `${accessToken}\u0000${clientId}`;
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.permissions;

    let permissions: string[];
    try {
      const res = await fetch(`${this.config.getOrThrow<string>("IAM_URL")}/auth/me`, {
        headers: {
          authorization: `Bearer ${accessToken}`,
          "x-client-key": this.config.getOrThrow<string>("IAM_CLIENT_KEY"),
          "x-client-id": clientId,
        },
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { permissions?: unknown };
      permissions = Array.isArray(body.permissions)
        ? body.permissions.filter((p): p is string => typeof p === "string")
        : [];
    } catch (err) {
      this.logger.warn(`IAM permission lookup failed: ${(err as Error).message}`);
      return [];
    }

    if (this.cache.size >= 1000) {
      const now = Date.now();
      for (const [k, v] of this.cache) if (v.expiresAt <= now) this.cache.delete(k);
    }
    this.cache.set(key, { permissions, expiresAt: Date.now() + CACHE_TTL_MS });
    return permissions;
  }
}
