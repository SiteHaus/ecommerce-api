import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { AdminStoreGuard, isOperator } from "./admin-store.guard";

function ctxFor(req: any): any {
  return { switchToHttp: () => ({ getRequest: () => req }) };
}

describe("AdminStoreGuard", () => {
  const store = { id: "store-1", clientId: "client-a" };
  let storeService: { findByClientId: jest.Mock };
  let merchantAccess: { permissionsOn: jest.Mock };
  let guard: AdminStoreGuard;

  beforeEach(() => {
    storeService = { findByClientId: jest.fn().mockResolvedValue(store) };
    merchantAccess = { permissionsOn: jest.fn().mockResolvedValue([]) };
    guard = new AdminStoreGuard(storeService as any, merchantAccess as any);
  });

  describe("a non-staff user signed in through a shared app", () => {
    const user = () => ({
      clientId: "commerce-admin",
      clientIsFirstParty: false,
      permissions: ["orders:read"],
    });

    it("opens a store whose client they hold permissions on, with those permissions", async () => {
      merchantAccess.permissionsOn.mockResolvedValue(["orders:read", "orders:write"]);
      const req: any = {
        user: user(),
        headers: { "x-client-id": "client-a", authorization: "Bearer tok" },
      };

      await expect(guard.canActivate(ctxFor(req))).resolves.toBe(true);

      expect(merchantAccess.permissionsOn).toHaveBeenCalledWith("tok", "client-a");
      expect(storeService.findByClientId).toHaveBeenCalledWith("client-a");
      expect(req.store).toBe(store);
      expect(req.user.permissions).toEqual(["orders:read", "orders:write"]);
    });

    it("is refused a store whose client they hold no permissions on", async () => {
      const req: any = {
        user: user(),
        headers: { "x-client-id": "client-b", authorization: "Bearer tok" },
      };

      await expect(guard.canActivate(ctxFor(req))).rejects.toBeInstanceOf(ForbiddenException);
      expect(storeService.findByClientId).not.toHaveBeenCalled();
      expect(req.user.permissions).toEqual(["orders:read"]);
    });

    it("is refused without a bearer token to check membership with", async () => {
      const req: any = { user: user(), headers: { "x-client-id": "client-a" } };

      await expect(guard.canActivate(ctxFor(req))).rejects.toBeInstanceOf(ForbiddenException);
      expect(merchantAccess.permissionsOn).not.toHaveBeenCalled();
    });
  });

  it("does not look up membership for staff", async () => {
    const req: any = {
      user: { clientId: "staff-client", clientIsFirstParty: true },
      headers: { "x-client-id": "client-a", authorization: "Bearer tok" },
    };
    await expect(guard.canActivate(ctxFor(req))).resolves.toBe(true);
    expect(merchantAccess.permissionsOn).not.toHaveBeenCalled();
  });

  it("resolves the merchant's own store from the token clientId", async () => {
    const req: any = { user: { clientId: "client-a" }, headers: {} };
    await expect(guard.canActivate(ctxFor(req))).resolves.toBe(true);
    expect(storeService.findByClientId).toHaveBeenCalledWith("client-a");
    expect(req.store).toBe(store);
  });

  it("rejects a merchant token that asks for another tenant via x-client-id", async () => {
    const req: any = {
      user: { clientId: "client-a" },
      headers: { "x-client-id": "client-b", authorization: "Bearer tok" },
    };
    await expect(guard.canActivate(ctxFor(req))).rejects.toBeInstanceOf(ForbiddenException);
    expect(storeService.findByClientId).not.toHaveBeenCalled();
  });

  it("rejects a truthy but non-boolean clientIsFirstParty", async () => {
    const req: any = {
      user: { clientId: "client-a", clientIsFirstParty: "true" },
      headers: { "x-client-id": "client-b" },
    };
    await expect(guard.canActivate(ctxFor(req))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("lets an operator select another tenant via x-client-id", async () => {
    const req: any = {
      user: { clientId: "staff-client", clientIsFirstParty: true },
      headers: { "x-client-id": "client-a" },
    };
    await expect(guard.canActivate(ctxFor(req))).resolves.toBe(true);
    expect(storeService.findByClientId).toHaveBeenCalledWith("client-a");
  });

  it("404s when the client has no store", async () => {
    storeService.findByClientId.mockResolvedValue(null);
    const req: any = { user: { clientId: "client-a" }, headers: {} };
    await expect(guard.canActivate(ctxFor(req))).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe("isOperator", () => {
  it("is true only for a strict boolean true", () => {
    expect(isOperator({ clientIsFirstParty: true })).toBe(true);
    expect(isOperator({ clientIsFirstParty: "true" })).toBe(false);
    expect(isOperator({ clientIsFirstParty: 1 })).toBe(false);
    expect(isOperator({})).toBe(false);
    expect(isOperator(undefined)).toBe(false);
  });
});
