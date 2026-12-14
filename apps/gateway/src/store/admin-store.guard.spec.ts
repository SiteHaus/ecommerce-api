import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { AdminStoreGuard, isOperator } from "./admin-store.guard";

function ctxFor(req: any): any {
  return { switchToHttp: () => ({ getRequest: () => req }) };
}

describe("AdminStoreGuard", () => {
  const store = { id: "store-1", clientId: "client-a" };
  let storeService: { findByClientId: jest.Mock };
  let guard: AdminStoreGuard;

  beforeEach(() => {
    storeService = { findByClientId: jest.fn().mockResolvedValue(store) };
    guard = new AdminStoreGuard(storeService as any);
  });

  it("resolves the merchant's own store from the token clientId", async () => {
    const req: any = { user: { clientId: "client-a" }, headers: {} };
    await expect(guard.canActivate(ctxFor(req))).resolves.toBe(true);
    expect(storeService.findByClientId).toHaveBeenCalledWith("client-a");
    expect(req.store).toBe(store);
  });

  it("rejects a merchant token that asks for another tenant via x-client-id", async () => {
    const req: any = { user: { clientId: "client-a" }, headers: { "x-client-id": "client-b" } };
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
