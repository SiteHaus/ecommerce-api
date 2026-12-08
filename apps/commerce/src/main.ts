import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { MicroserviceOptions, Transport } from "@nestjs/microservices";
import "reflect-metadata";
import { AppModule } from "./app.module";
import { HttpToRpcExceptionFilter } from "./filters/http-to-rpc.filter";

async function bootstrap() {
  // The TCP transport has no authentication: anything that can connect can call
  // every MessagePattern with any storeId. Bind to loopback by default; Docker
  // deployments set TCP_HOST=0.0.0.0 so the gateway/worker can reach it over the
  // internal compose network (the port is never published).
  const host = process.env.TCP_HOST || "127.0.0.1";
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(AppModule, {
    transport: Transport.TCP,
    options: { host, port: 7021 },
  });

  app.useGlobalFilters(new HttpToRpcExceptionFilter());

  await app.listen();
  Logger.log(`Commerce service listening on ${host}:7021`, "Bootstrap");
}

bootstrap();
