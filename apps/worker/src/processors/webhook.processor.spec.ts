import { WebhookProcessor, webhookDeliveryBlockReason } from "./webhook.processor";

describe("webhookDeliveryBlockReason", () => {
  const publicDns = async () => [{ address: "93.184.216.34" }];

  it("allows an https URL that resolves to a public address", async () => {
    await expect(
      webhookDeliveryBlockReason("https://hooks.example.com/x", publicDns),
    ).resolves.toBeNull();
  });

  it.each([
    "https://127.0.0.1/hook",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/hook",
    "https://redis:6379/",
    "https://metadata.google.internal/",
  ])("blocks %s before any DNS lookup", async (url) => {
    const resolve = jest.fn(publicDns);
    await expect(webhookDeliveryBlockReason(url, resolve)).resolves.toEqual(expect.any(String));
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each(["10.0.0.5", "172.18.0.3", "127.0.0.1", "::ffff:169.254.169.254", "fd00::1"])(
    "blocks a hostname that resolves to %s",
    async (address) => {
      const reason = await webhookDeliveryBlockReason("https://rebind.example.com/", async () => [
        { address: "93.184.216.34" },
        { address },
      ]);
      expect(reason).toMatch(/private or reserved/);
    },
  );

  it("allows http only when NODE_ENV is development", async () => {
    const prev = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      await expect(
        webhookDeliveryBlockReason("http://hooks.example.com/x", publicDns),
      ).resolves.toMatch(/https/);
      process.env.NODE_ENV = "development";
      await expect(
        webhookDeliveryBlockReason("http://hooks.example.com/x", publicDns),
      ).resolves.toBeNull();
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it("blocks when DNS fails", async () => {
    const reason = await webhookDeliveryBlockReason("https://nx.example.com/", async () => {
      throw new Error("ENOTFOUND");
    });
    expect(reason).toMatch(/DNS lookup failed/);
  });
});

describe("WebhookProcessor deliver", () => {
  const originalFetch = global.fetch;
  let setSpy: jest.Mock;
  let processor: WebhookProcessor;

  beforeEach(() => {
    setSpy = jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(undefined) });
    const db: any = { update: jest.fn().mockReturnValue({ set: setSpy }) };
    processor = new WebhookProcessor(db, {} as any);
    global.fetch = jest.fn() as any;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("never fetches an internal URL and marks the delivery failed without retrying", async () => {
    const job: any = {
      name: "webhook.deliver",
      attemptsMade: 1,
      data: { deliveryId: "d1", url: "http://localhost:3003/health", secret: "s", body: "{}" },
    };

    await expect(processor.process(job)).resolves.toBeUndefined();

    expect(global.fetch).not.toHaveBeenCalled();
    expect(setSpy).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", responseStatus: null }),
    );
  });
});
