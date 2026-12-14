import { AdminStoreGuard } from "./admin-store.guard";
import { Test, TestingModule } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";

import type { ResolvedStore } from "@sitehaus-ecom/auth";
import { of } from "rxjs";
import request from "supertest";
import { StoreAdminController } from "./store-admin.controller";
import { StoreService } from "./store.service";
import { MerchantAccessService } from "./merchant-access.service";
import { RpcExceptionFilter } from "../filters/rpc-exception.filter";

const mockStore: ResolvedStore = {
  id: "store-uuid-1",
  clientId: "client-uuid-1",
  slug: "test-store",
  domain: "teststore.com",
  currency: "usd",
  stripeAccountId: null,
  stripeChargesEnabled: false,
  stripePayoutsEnabled: false,
  stripeDetailsSubmitted: false,
  reservationTtlMinutes: 15,
  fulfillmentType: "shipping" as const,
  taxRegistrationConfirmed: false,
  notificationEmail: null,
  notificationPreferences: null,
};

const mockUser = {
  userId: "user-uuid-1",
  clientId: "client-uuid-1",
  email: "owner@example.com",
  firstName: "Test",
  lastName: "Owner",
  isVerified: true,
  status: "active",
  sessionId: "session-uuid-1",
  permissions: ["clients:manage", "payments:read"] as string[],
  clientIsFirstParty: false as boolean | undefined,
};

describe("StoreAdminController", () => {
  let app: INestApplication;
  let mockPaymentsClient: { send: jest.Mock };
  let currentStore: ResolvedStore;
  let currentUser: typeof mockUser;
  let mockMerchantAccess: { permissionsOn: jest.Mock };
  let mockStoreService: {
    findByClientIds: jest.Mock;
    existsForClientId: jest.Mock;
    create: jest.Mock;
  };

  beforeEach(async () => {
    currentStore = { ...mockStore };
    currentUser = { ...mockUser };
    mockPaymentsClient = { send: jest.fn() };
    mockMerchantAccess = { permissionsOn: jest.fn().mockResolvedValue([]) };
    mockStoreService = {
      findByClientIds: jest.fn().mockResolvedValue([]),
      existsForClientId: jest.fn().mockResolvedValue(false),
      create: jest.fn().mockImplementation(async (clientId: string) => ({
        ...mockStore,
        clientId,
      })),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [StoreAdminController],
      providers: [
        { provide: StoreService, useValue: mockStoreService },
        { provide: MerchantAccessService, useValue: mockMerchantAccess },
        { provide: "PAYMENTS_SERVICE", useValue: mockPaymentsClient },
      ],
    })
      .overrideGuard(AdminStoreGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new RpcExceptionFilter());
    app.use((_req: any, _res: any, next: any) => {
      _req.store = currentStore;
      _req.user = currentUser;
      next();
    });

    await app.init();
  });

  afterEach(async () => {
    await app.close();
    jest.clearAllMocks();
  });

  describe("POST /v1/admin/stores/connect-stripe", () => {
    it("returns 200 with url from payments client", async () => {
      mockPaymentsClient.send.mockReturnValue(
        of({ url: "https://connect.stripe.com/setup/e/abc123" }),
      );

      const res = await request(app.getHttpServer())
        .post("/v1/admin/stores/connect-stripe")
        .send({ returnUrl: "https://example.com/return" });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        url: "https://connect.stripe.com/setup/e/abc123",
      });
    });

    it("sends the 'stripe.connect.initiate' message pattern to payments client", async () => {
      mockPaymentsClient.send.mockReturnValue(
        of({ url: "https://connect.stripe.com/setup/e/abc123" }),
      );

      await request(app.getHttpServer())
        .post("/v1/admin/stores/connect-stripe")
        .send({ returnUrl: "https://example.com/return" });

      expect(mockPaymentsClient.send).toHaveBeenCalledWith(
        "stripe.connect.initiate",
        expect.any(Object),
      );
    });

    it("includes storeId, stripeAccountId, and returnUrl in the payload", async () => {
      mockPaymentsClient.send.mockReturnValue(
        of({ url: "https://connect.stripe.com/setup/e/abc123" }),
      );

      await request(app.getHttpServer())
        .post("/v1/admin/stores/connect-stripe")
        .send({ returnUrl: "https://example.com/return" });

      expect(mockPaymentsClient.send).toHaveBeenCalledWith("stripe.connect.initiate", {
        storeId: mockStore.id,
        stripeAccountId: null,
        detailsSubmitted: false,
        returnUrl: "https://example.com/return",
      });
    });

    it("forwards detailsSubmitted: true for an already-onboarded store (SIT-259)", async () => {
      currentStore = {
        ...mockStore,
        stripeAccountId: "acct_existing_123",
        stripeDetailsSubmitted: true,
      };
      mockPaymentsClient.send.mockReturnValue(
        of({ url: "https://connect.stripe.com/express/abc123" }),
      );

      await request(app.getHttpServer())
        .post("/v1/admin/stores/connect-stripe")
        .send({ returnUrl: "https://example.com/return" });

      expect(mockPaymentsClient.send).toHaveBeenCalledWith("stripe.connect.initiate", {
        storeId: mockStore.id,
        stripeAccountId: "acct_existing_123",
        detailsSubmitted: true,
        returnUrl: "https://example.com/return",
      });
    });

    it("passes null stripeAccountId (not undefined) when store has no account", async () => {
      currentStore = { ...mockStore, stripeAccountId: null };
      mockPaymentsClient.send.mockReturnValue(
        of({ url: "https://connect.stripe.com/setup/e/abc123" }),
      );

      await request(app.getHttpServer())
        .post("/v1/admin/stores/connect-stripe")
        .send({ returnUrl: "https://example.com/return" });

      const [, payload] = mockPaymentsClient.send.mock.calls[0];
      expect(payload.stripeAccountId).toBeNull();
    });

    it("passes existing stripeAccountId through unchanged", async () => {
      currentStore = { ...mockStore, stripeAccountId: "acct_existing_123" };
      mockPaymentsClient.send.mockReturnValue(
        of({ url: "https://connect.stripe.com/setup/e/abc123" }),
      );

      await request(app.getHttpServer())
        .post("/v1/admin/stores/connect-stripe")
        .send({ returnUrl: "https://example.com/return" });

      const [, payload] = mockPaymentsClient.send.mock.calls[0];
      expect(payload.stripeAccountId).toBe("acct_existing_123");
    });
  });

  describe("GET /v1/admin/stores/stripe-status", () => {
    it("returns connected: true when stripeAccountId is set (all flags false — live sync)", async () => {
      currentStore = { ...mockStore, stripeAccountId: "acct_123" };
      mockPaymentsClient.send.mockReturnValue(
        of({ chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: false }),
      );

      const res = await request(app.getHttpServer()).get("/v1/admin/stores/stripe-status");

      expect(res.status).toBe(200);
      expect(res.body.connected).toBe(true);
    });

    it("live syncs from Stripe when all flags are false", async () => {
      currentStore = { ...mockStore, stripeAccountId: "acct_123" };
      mockPaymentsClient.send.mockReturnValue(
        of({ chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true }),
      );

      const res = await request(app.getHttpServer()).get("/v1/admin/stores/stripe-status");

      expect(mockPaymentsClient.send).toHaveBeenCalledWith("stripe.account.sync", {
        storeId: mockStore.id,
        accountId: "acct_123",
      });
      expect(res.body).toEqual({
        connected: true,
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
      });
    });

    it("returns connected: false when stripeAccountId is null", async () => {
      currentStore = { ...mockStore, stripeAccountId: null };

      const res = await request(app.getHttpServer()).get("/v1/admin/stores/stripe-status");

      expect(res.status).toBe(200);
      expect(res.body.connected).toBe(false);
    });

    it("maps all four status fields from the store", async () => {
      currentStore = {
        ...mockStore,
        stripeAccountId: "acct_123",
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
        stripeDetailsSubmitted: true,
      };

      const res = await request(app.getHttpServer()).get("/v1/admin/stores/stripe-status");

      expect(res.body).toEqual({
        connected: true,
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
      });
    });

    it("partially onboarded store — chargesEnabled and payoutsEnabled are independent", async () => {
      currentStore = {
        ...mockStore,
        stripeAccountId: "acct_123",
        stripeChargesEnabled: true,
        stripePayoutsEnabled: false,
        stripeDetailsSubmitted: true,
      };
      mockPaymentsClient.send.mockReturnValue(
        of({ chargesEnabled: true, payoutsEnabled: false, detailsSubmitted: true }),
      );

      const res = await request(app.getHttpServer()).get("/v1/admin/stores/stripe-status");

      expect(res.body.chargesEnabled).toBe(true);
      expect(res.body.payoutsEnabled).toBe(false);
      expect(res.body.detailsSubmitted).toBe(true);
    });
  });

  describe("GET /v1/admin/stores/accessible", () => {
    it("filters a merchant token down to its own clientId", async () => {
      await request(app.getHttpServer()).get(
        "/v1/admin/stores/accessible?clientIds=client-uuid-1,other-client,third-client",
      );

      expect(mockStoreService.findByClientIds).toHaveBeenCalledWith(["client-uuid-1"]);
    });

    it("returns nothing for a merchant token that only asks for foreign clients", async () => {
      await request(app.getHttpServer()).get("/v1/admin/stores/accessible?clientIds=other-client");

      expect(mockStoreService.findByClientIds).toHaveBeenCalledWith([]);
    });

    it("treats a non-boolean clientIsFirstParty as a merchant token", async () => {
      currentUser = { ...mockUser, clientIsFirstParty: "true" as any };

      await request(app.getHttpServer()).get(
        "/v1/admin/stores/accessible?clientIds=client-uuid-1,other-client",
      );

      expect(mockStoreService.findByClientIds).toHaveBeenCalledWith(["client-uuid-1"]);
    });

    it("includes foreign clients the user holds permissions on", async () => {
      mockMerchantAccess.permissionsOn.mockImplementation(async (_tok: string, id: string) =>
        id === "other-client" ? ["orders:read"] : [],
      );

      await request(app.getHttpServer())
        .get("/v1/admin/stores/accessible?clientIds=client-uuid-1,other-client,third-client")
        .set("authorization", "Bearer tok");

      expect(mockMerchantAccess.permissionsOn).toHaveBeenCalledWith("tok", "other-client");
      expect(mockMerchantAccess.permissionsOn).toHaveBeenCalledWith("tok", "third-client");
      expect(mockStoreService.findByClientIds).toHaveBeenCalledWith([
        "client-uuid-1",
        "other-client",
      ]);
    });

    it("lets an operator resolve any requested clientIds", async () => {
      currentUser = { ...mockUser, clientIsFirstParty: true };

      await request(app.getHttpServer()).get(
        "/v1/admin/stores/accessible?clientIds=client-uuid-1,other-client",
      );

      expect(mockStoreService.findByClientIds).toHaveBeenCalledWith([
        "client-uuid-1",
        "other-client",
      ]);
    });
  });

  describe("POST /v1/admin/stores", () => {
    const body = { name: "Shop", slug: "shop", currency: "usd", timezone: "UTC" };

    it("creates the store for the merchant's own token clientId", async () => {
      const res = await request(app.getHttpServer()).post("/v1/admin/stores").send(body);

      expect(res.status).toBe(201);
      expect(mockStoreService.create).toHaveBeenCalledWith("client-uuid-1", expect.any(Object));
    });

    it("403s a merchant token that passes a foreign x-client-id", async () => {
      const res = await request(app.getHttpServer())
        .post("/v1/admin/stores")
        .set("x-client-id", "victim-client")
        .send(body);

      expect(res.status).toBe(403);
      expect(mockStoreService.create).not.toHaveBeenCalled();
    });

    it("lets an operator provision for a foreign x-client-id", async () => {
      currentUser = { ...mockUser, clientIsFirstParty: true, permissions: [] };

      const res = await request(app.getHttpServer())
        .post("/v1/admin/stores")
        .set("x-client-id", "merchant-client")
        .send(body);

      expect(res.status).toBe(201);
      expect(mockStoreService.create).toHaveBeenCalledWith("merchant-client", expect.any(Object));
    });

    it("409s when a store already exists for the clientId (no shadow stores)", async () => {
      mockStoreService.existsForClientId.mockResolvedValue(true);

      const res = await request(app.getHttpServer()).post("/v1/admin/stores").send(body);

      expect(res.status).toBe(409);
      expect(mockStoreService.create).not.toHaveBeenCalled();
    });

    it("403s without clients:manage", async () => {
      currentUser = { ...mockUser, permissions: ["orders:read"] };

      const res = await request(app.getHttpServer()).post("/v1/admin/stores").send(body);

      expect(res.status).toBe(403);
      expect(mockStoreService.create).not.toHaveBeenCalled();
    });
  });

  describe("permission checks on store settings routes", () => {
    const readOnlyMember = ["orders:read", "payments:read", "products:read"];

    it("PATCH /v1/admin/stores 403s without clients:manage", async () => {
      currentUser = { ...mockUser, permissions: readOnlyMember };

      const res = await request(app.getHttpServer())
        .patch("/v1/admin/stores")
        .send({ reservationTtlMinutes: 16 });

      expect(res.status).toBe(403);
    });

    it("POST /v1/admin/stores/connect-stripe 403s without clients:manage", async () => {
      currentUser = { ...mockUser, permissions: readOnlyMember };

      const res = await request(app.getHttpServer())
        .post("/v1/admin/stores/connect-stripe")
        .send({ returnUrl: "https://example.com/return" });

      expect(res.status).toBe(403);
      expect(mockPaymentsClient.send).not.toHaveBeenCalled();
    });

    it("GET /v1/admin/stores/stripe-status 403s without payments:read", async () => {
      currentUser = { ...mockUser, permissions: ["orders:read"] };

      const res = await request(app.getHttpServer()).get("/v1/admin/stores/stripe-status");

      expect(res.status).toBe(403);
    });
  });
});
