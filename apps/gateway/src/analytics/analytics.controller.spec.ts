import { EMPTY } from "rxjs";
import { AnalyticsController } from "./analytics.controller";

describe("AnalyticsController.trackEvent", () => {
  it("returns 204 when the commerce handler completes without emitting (void)", async () => {
    // The commerce trackEvent handler returns void, so the TCP observable
    // completes empty. This used to throw EmptyError -> 500 on every event.
    const commerce = { send: jest.fn().mockReturnValue(EMPTY) };
    const controller = new AnalyticsController(commerce as any);
    const req = { store: { id: "store-1" }, anonSession: { sub: "sess-1" } } as any;

    const handler: any = controller.trackEvent(req);
    const result = await handler({ body: { event: "product_viewed" } });

    expect(result.status).toBe(204);
  });

  it("never lets the body override storeId/sessionId/userId", async () => {
    const commerce = { send: jest.fn().mockReturnValue(EMPTY) };
    const controller = new AnalyticsController(commerce as any);
    const req = {
      store: { id: "store-1" },
      anonSession: { sub: "sess-1" },
      user: { userId: "user-1" },
    } as any;

    const handler: any = controller.trackEvent(req);
    await handler({
      body: { event: "product_viewed", storeId: "other", sessionId: "x", userId: "y" },
    });

    expect(commerce.send).toHaveBeenCalledWith(
      "analytics.trackEvent",
      expect.objectContaining({ storeId: "store-1", sessionId: "sess-1", userId: "user-1" }),
    );
  });
});
