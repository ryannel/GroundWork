import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanRepository } from "../src/index.js";

function makeTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-dto-test-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

describe("Multi-language route request/response contract schema extraction", () => {
  it("extracts Spring Web Java DTO request_body, responses, and parameters", async () => {
    const repo = makeTempRepo({
      "pom.xml": "<project><dependencies><dependency><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>",
      "src/main/java/com/acme/CalcRequest.java": `package com.acme;
import jakarta.validation.constraints.NotNull;
public record CalcRequest(@NotNull String market, double amount) {}
`,
      "src/main/java/com/acme/CalcResponse.java": `package com.acme;
public class CalcResponse {
  private String quoteId;
  private double monthlyPayment;
}
`,
      "src/main/java/com/acme/PricingController.java": `package com.acme;
import org.springframework.web.bind.annotation.*;
import io.swagger.v3.oas.annotations.responses.ApiResponse;

@RestController
@RequestMapping("/v1/calculations")
public class PricingController {
  @PostMapping("/")
  @ApiResponse(responseCode = "200", description = "OK", useReturnTypeSchema = true)
  public BaseResponse<CalcResponse> calculate(@RequestBody CalcRequest req, @RequestParam("currency") String currency) {
    return null;
  }
}
`,
    });

    const res = await scanRepository(repo);
    const route = res.inventory.surfaces.find((s) => s.kind === "route" && s.extractor === "spring-web");
    expect(route).toBeDefined();
    const d = route!.details as Record<string, any>;
    expect(d.request_body).toMatchObject({ schema_name: "CalcRequest" });
    expect(d.request_body.fields.map((f: any) => f.name)).toEqual(["market", "amount"]);
    expect(d.responses[0]).toMatchObject({ status: "200", schema_name: "CalcResponse" });
    expect(d.responses[0].fields.map((f: any) => f.name)).toEqual(["quoteId", "monthlyPayment"]);
    expect(d.parameters).toEqual([expect.objectContaining({ name: "currency", in: "query" })]);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("extracts NestJS TypeScript DTO request_body and responses", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({ name: "nest-demo", dependencies: { "@nestjs/common": "^10.0.0" } }),
      "src/orders.dto.ts": `export class CreateOrderDto {
  sku: string;
  quantity?: number;
}
export interface OrderDto {
  id: string;
  status: string;
}
`,
      "src/orders.controller.ts": `import { Controller, Post, Body, Param } from "@nestjs/common";
import { CreateOrderDto, OrderDto } from "./orders.dto";

@Controller("orders")
export class OrdersController {
  @Post(":tenantId")
  async create(@Param("tenantId") tenantId: string, @Body() dto: CreateOrderDto): Promise<OrderDto> {
    return { id: "1", status: "ok" };
  }
}
`,
    });

    const res = await scanRepository(repo);
    const route = res.inventory.surfaces.find((s) => s.kind === "route" && s.extractor === "nestjs");
    expect(route).toBeDefined();
    const d = route!.details as Record<string, any>;
    expect(d.request_body).toMatchObject({ schema_name: "CreateOrderDto" });
    expect(d.request_body.fields.map((f: any) => f.name)).toEqual(["sku", "quantity"]);
    expect(d.responses[0]).toMatchObject({ status: "201", schema_name: "OrderDto" });
    expect(d.responses[0].fields.map((f: any) => f.name)).toEqual(["id", "status"]);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("extracts Go struct request_body and responses from handlers", async () => {
    const repo = makeTempRepo({
      "go.mod": "module acme.com/orders\nrequire github.com/gin-gonic/gin v1.9.0\n",
      "main.go": `package main
import "github.com/gin-gonic/gin"

type CreateOrderReq struct {
  Market string \`json:"market"\`
  Total  float64 \`json:"total,omitempty"\`
}

type OrderResp struct {
  ID string \`json:"id"\`
}

func main() {
  r := gin.Default()
  r.POST("/v1/orders", createOrder)
}

func createOrder(c *gin.Context) {
  var req CreateOrderReq
  _ = c.ShouldBindJSON(&req)
  resp := OrderResp{ID: "123"}
  c.JSON(200, resp)
}
`,
    });

    const res = await scanRepository(repo);
    const route = res.inventory.surfaces.find((s) => s.kind === "route" && s.extractor === "go-router");
    expect(route).toBeDefined();
    const d = route!.details as Record<string, any>;
    expect(d.request_body).toMatchObject({ schema_name: "CreateOrderReq" });
    expect(d.request_body.fields.map((f: any) => f.name)).toEqual(["market", "total"]);
    expect(d.responses[0]).toMatchObject({ status: "200", schema_name: "OrderResp" });
    expect(d.responses[0].fields.map((f: any) => f.name)).toEqual(["id"]);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("extracts FastAPI Pydantic request_body and response_model schemas", async () => {
    const repo = makeTempRepo({
      "pyproject.toml": '[project]\ndependencies = ["fastapi", "pydantic"]\n',
      "app.py": `from fastapi import FastAPI
from pydantic import BaseModel

class QuoteIn(BaseModel):
    vin: str
    term_months: int = 36

class QuoteOut(BaseModel):
    quote_id: str
    monthly: float

app = FastAPI()

@app.post("/quotes", response_model=QuoteOut)
async def create_quote(payload: QuoteIn) -> QuoteOut:
    return QuoteOut(quote_id="q1", monthly=499.0)
`,
    });

    const res = await scanRepository(repo);
    const route = res.inventory.surfaces.find((s) => s.kind === "route" && s.extractor === "fastapi");
    expect(route).toBeDefined();
    const d = route!.details as Record<string, any>;
    expect(d.request_body).toMatchObject({ schema_name: "QuoteIn" });
    expect(d.request_body.fields.map((f: any) => f.name)).toEqual(["vin", "term_months"]);
    expect(d.responses[0]).toMatchObject({ status: "201", schema_name: "QuoteOut" });
    expect(d.responses[0].fields.map((f: any) => f.name)).toEqual(["quote_id", "monthly"]);
    fs.rmSync(repo, { recursive: true, force: true });
  });
});
