import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { StoreService } from "./store.service";

/**
 * A SiteHaus platform operator: IAM introspection returned
 * `clientIsFirstParty === true`. IAM sets that only for genuine SiteHaus staff
 * on a first-party client, so a self-registered user on a first-party client is
 * NOT an operator. Only a strict boolean `true` counts; anything else is
 * treated as a merchant token.
 */
export function isOperator(user: { clientIsFirstParty?: unknown } | undefined | null): boolean {
  return user?.clientIsFirstParty === true;
}

/**
 * For admin routes — resolves req.store from the authenticated user's context.
 *
 * Operators (see isOperator; SiteHaus staff on a first-party client such as
 * sitehaus-commerce-admin) may pass x-client-id to specify which store to
 * operate on. This avoids the need
 * for a separate OAuth re-auth flow per merchant store.
 *
 * Everyone else (merchant tokens) may only operate on their own
 * store (x-client-id must match their token's clientId, or be absent).
 *
 * Falls back to req.user.clientId when no x-client-id header is present.
 */
@Injectable()
export class AdminStoreGuard implements CanActivate {
  constructor(private readonly storeService: StoreService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    if (!req.user) throw new UnauthorizedException();

    const requestedClientId = req.headers["x-client-id"] as string | undefined;

    if (requestedClientId) {
      const isSelf = requestedClientId === req.user.clientId;
      if (!isOperator(req.user) && !isSelf) {
        throw new ForbiddenException("You do not have access to this store");
      }
    }

    const clientId = requestedClientId ?? req.user.clientId;

    const store = await this.storeService.findByClientId(clientId);
    if (!store) throw new NotFoundException("Store not found");

    req.store = store;
    return true;
  }
}
