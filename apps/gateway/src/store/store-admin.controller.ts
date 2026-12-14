import { Controller, ForbiddenException, Inject, Req, UseGuards } from "@nestjs/common";
import { ClientProxy } from "@nestjs/microservices";
import { AdminStoreGuard, bearerToken, isOperator } from "./admin-store.guard";
import { CommercePerm } from "./commerce-perm.decorator";
import { contract } from "@sitehaus-ecom/contracts";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import type { Request } from "express";
import { firstValueFrom } from "rxjs";
import { MerchantAccessService } from "./merchant-access.service";
import { StoreService } from "./store.service";

@Controller()
export class StoreAdminController {
  constructor(
    private readonly storeService: StoreService,
    private readonly merchantAccess: MerchantAccessService,
    @Inject("PAYMENTS_SERVICE") private readonly paymentsClient: ClientProxy,
  ) {}

  @TsRestHandler(contract.store.getAccessible)
  async getAccessible(@Req() req: Request) {
    return tsRestHandler(contract.store.getAccessible, async ({ query }) => {
      const requested = query.clientIds
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);

      // Only SiteHaus operators may resolve stores for arbitrary clientIds.
      // Everyone else gets their own token clientId plus the clients the IAM
      // says they hold permissions on, so they cannot enumerate other
      // tenants' stores by supplying foreign clientIds.
      const clientIds = isOperator(req.user)
        ? requested
        : await this.clientsUserCanAccess(req, requested);

      const stores = await this.storeService.findByClientIds(clientIds);
      return { status: 200 as const, body: { stores } };
    });
  }

  private async clientsUserCanAccess(req: Request, requested: string[]): Promise<string[]> {
    const token = bearerToken(req.headers.authorization);
    const allowed = await Promise.all(
      requested.map(async (id) => {
        if (id === req.user!.clientId) return true;
        if (!token) return false;
        return (await this.merchantAccess.permissionsOn(token, id)).length > 0;
      }),
    );
    return requested.filter((_, i) => allowed[i]);
  }

  @UseGuards(AdminStoreGuard)
  @TsRestHandler(contract.store.getMe)
  async getMe(@Req() req: Request) {
    return tsRestHandler(contract.store.getMe, async () => {
      return { status: 200 as const, body: req.store! };
    });
  }

  // Creating a store is an owner-level action on the merchant's client, so it
  // needs the same `clients:manage` permission as editing store settings.
  @CommercePerm("clients:manage")
  @TsRestHandler(contract.store.createStore)
  async create(@Req() req: Request) {
    return tsRestHandler(contract.store.createStore, async ({ body }) => {
      const requestedClientId = req.headers["x-client-id"] as string | undefined;
      const operator = isOperator(req.user);

      // Mirror AdminStoreGuard's binding rule: a merchant token may only create
      // a store for its own client. Only SiteHaus operators may pass a foreign
      // x-client-id to provision on a merchant's behalf.
      if (requestedClientId && requestedClientId !== req.user!.clientId && !operator) {
        throw new ForbiddenException("You do not have access to this store");
      }

      const clientId = operator ? (requestedClientId ?? req.user!.clientId) : req.user!.clientId;

      // One store per client. A second store for the same clientId could shadow
      // the real one in AdminStoreGuard's clientId -> store lookup.
      if (await this.storeService.existsForClientId(clientId)) {
        return {
          status: 409 as const,
          body: { message: "A store already exists for this client" },
        };
      }

      try {
        const store = await this.storeService.create(clientId, body);
        return { status: 201 as const, body: store };
      } catch (err: any) {
        return this.handleStoreConflict(err);
      }
    });
  }

  // Store settings (slug, domain, notificationEmail, fulfillment, ...) are
  // owner-level configuration of the merchant's client: `clients:manage`.
  @CommercePerm("clients:manage")
  @UseGuards(AdminStoreGuard)
  @TsRestHandler(contract.store.updateStore)
  async update(@Req() req: Request) {
    return tsRestHandler(contract.store.updateStore, async ({ body }) => {
      const store = req.store!;
      try {
        const result = await this.storeService.update(store.id, store.slug, store.domain, body);
        return { status: 200 as const, body: result };
      } catch (err: any) {
        return this.handleStoreConflict(err);
      }
    });
  }

  private handleStoreConflict(err: any) {
    if (err?.code !== "23505") throw err;
    return {
      status: 409 as const,
      body: {
        message:
          err.constraint === "stores_slug_uq" ? "Slug already taken" : "Domain already taken",
      },
    };
  }

  // Returns a Stripe onboarding link, or for an onboarded account a login link
  // to the merchant's Express dashboard (payout bank details). That is owner-
  // level control of the client, so it needs `clients:manage` rather than the
  // narrower `payments:process`.
  @CommercePerm("clients:manage")
  @UseGuards(AdminStoreGuard)
  @TsRestHandler(contract.store.connectStripe)
  async connectStripe(@Req() req: Request) {
    return tsRestHandler(contract.store.connectStripe, async ({ body }) => {
      const store = req.store!;
      const result = await firstValueFrom(
        this.paymentsClient.send<{ url: string }>("stripe.connect.initiate", {
          storeId: store.id,
          stripeAccountId: store.stripeAccountId,
          detailsSubmitted: store.stripeDetailsSubmitted,
          returnUrl: body.returnUrl,
        }),
      );
      return { status: 200 as const, body: result };
    });
  }

  // Read-only payment-account status.
  @CommercePerm("payments:read")
  @UseGuards(AdminStoreGuard)
  @TsRestHandler(contract.store.stripeStatus)
  async stripeStatus(@Req() req: Request) {
    return tsRestHandler(contract.store.stripeStatus, async () => {
      const store = req.store!;

      if (!store.stripeAccountId) {
        return {
          status: 200 as const,
          body: {
            connected: false,
            chargesEnabled: false,
            payoutsEnabled: false,
            detailsSubmitted: false,
          },
        };
      }

      // Sync live from Stripe whenever onboarding is still incomplete.
      // The old check required ALL flags to be false, so a partially-onboarded
      // account (charges enabled, payouts/details not yet) was never re-synced.
      const needsSync =
        !store.stripeChargesEnabled || !store.stripePayoutsEnabled || !store.stripeDetailsSubmitted;
      const flags = needsSync
        ? await firstValueFrom(
            this.paymentsClient.send<{
              chargesEnabled: boolean;
              payoutsEnabled: boolean;
              detailsSubmitted: boolean;
            }>("stripe.account.sync", { storeId: store.id, accountId: store.stripeAccountId }),
          )
        : {
            chargesEnabled: store.stripeChargesEnabled,
            payoutsEnabled: store.stripePayoutsEnabled,
            detailsSubmitted: store.stripeDetailsSubmitted,
          };

      return {
        status: 200 as const,
        body: { connected: true, ...flags },
      };
    });
  }
}
