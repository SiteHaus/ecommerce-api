import { MerchantAccessService } from "./merchant-access.service";

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe("MerchantAccessService", () => {
  let fetchSpy: jest.SpyInstance;
  let service: MerchantAccessService;

  beforeEach(() => {
    fetchSpy = jest.spyOn(global, "fetch");
    const config = {
      getOrThrow: (key: string) =>
        ({ IAM_URL: "https://iam.test", IAM_CLIENT_KEY: "commerce-admin" })[key],
    };
    service = new MerchantAccessService(config as any);
  });

  afterEach(() => fetchSpy.mockRestore());

  it("asks the IAM for the user's permissions on the target client", async () => {
    fetchSpy.mockResolvedValue(jsonResponse(200, { permissions: ["orders:read"] }));

    await expect(service.permissionsOn("tok", "client-a")).resolves.toEqual(["orders:read"]);

    expect(fetchSpy).toHaveBeenCalledWith("https://iam.test/auth/me", {
      headers: {
        authorization: "Bearer tok",
        "x-client-key": "commerce-admin",
        "x-client-id": "client-a",
      },
    });
  });

  it("returns no permissions when the IAM refuses", async () => {
    fetchSpy.mockResolvedValue(jsonResponse(401, { message: "Unauthorized" }));
    await expect(service.permissionsOn("tok", "client-a")).resolves.toEqual([]);
  });

  it("returns no permissions when the IAM cannot be reached", async () => {
    fetchSpy.mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(service.permissionsOn("tok", "client-a")).resolves.toEqual([]);
  });

  it("returns no permissions when the response has no permission list", async () => {
    fetchSpy.mockResolvedValue(jsonResponse(200, { permissions: "orders:read" }));
    await expect(service.permissionsOn("tok", "client-a")).resolves.toEqual([]);
  });

  it("caches an answer per token and client", async () => {
    fetchSpy.mockResolvedValue(jsonResponse(200, { permissions: ["orders:read"] }));

    await service.permissionsOn("tok", "client-a");
    await service.permissionsOn("tok", "client-a");
    await service.permissionsOn("tok", "client-b");
    await service.permissionsOn("other", "client-a");

    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("does not cache a failed lookup", async () => {
    fetchSpy.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, { permissions: ["orders:read"] }));

    await expect(service.permissionsOn("tok", "client-a")).resolves.toEqual([]);
    await expect(service.permissionsOn("tok", "client-a")).resolves.toEqual(["orders:read"]);
  });
});
