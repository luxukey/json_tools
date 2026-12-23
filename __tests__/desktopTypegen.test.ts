import { describe, expect, it } from "vitest";
import { generateTypes, TYPE_TARGETS } from "../desktop/lib/typegen";

const sample = {
  id: 1,
  name: "Ada",
  active: true,
  "display-name": "Ada Lovelace",
  zip: null,
  values: ["a", null],
  address: { city: "Paris", geo: { lat: 1.5, lng: 2.5 } },
  items: [
    { sku: "x", qty: 1 },
    { sku: "y", qty: 2, note: "extra" },
  ],
  mixed: [1, "a"],
};

describe("desktop typegen", () => {
  it("typescript: nested objects, arrays, optional fields, nullable and sanitized keys", () => {
    const { code, warnings } = generateTypes(sample, { target: "typescript", rootName: "Order" });
    expect(code).toContain("export interface Order {");
    expect(code).toContain("address: OrderAddress;");
    expect(code).toContain("items: Array<OrderItems>;");
    expect(code).toContain("note?: string;");
    expect(code).toContain("display_name: string;");
    expect(code).toContain("zip: null;");
    expect(code).toContain("values: Array<string | null>;");
    expect(code).toContain("mixed: Array<number | string>;");
    expect(code).toContain("export interface OrderAddressGeo {");
    expect(warnings.join("\n")).toMatch(/not a valid/i);
    expect(warnings.join("\n")).not.toContain("Unsupported");
  });

  it("typescript: root array merges object items and marks missing keys optional", () => {
    const { code } = generateTypes([{ a: 1 }, { a: 2, b: "x" }], { target: "typescript", rootName: "User" });
    expect(code).toContain("export type User = Array<UserItem>;");
    expect(code).toContain("export interface UserItem {");
    expect(code).toContain("a: number;");
    expect(code).toContain("b?: string;");
  });

  it("supports every advertised target with non-empty, structurally valid output", () => {
    expect(TYPE_TARGETS).toHaveLength(11);
    for (const target of TYPE_TARGETS) {
      const { code, warnings } = generateTypes(sample, { target, rootName: "Order" });
      expect(code.length, target).toBeGreaterThan(30);
      expect(code, target).not.toContain("undefined");
      expect(code, target).not.toContain("[object Object]");
      expect(warnings.join(" "), target).not.toContain("Unsupported");
    }
  });

  it("emits language-specific markers and sanitized identifiers", () => {
    const go = generateTypes(sample, { target: "go", rootName: "Order" }).code;
    expect(go).toContain("type Order struct {");
    expect(go).toContain('json:"display-name"');
    expect(go).toContain('json:"note,omitempty"');
    expect(go).toContain("Items []OrderItems");

    const rust = generateTypes(sample, { target: "rust", rootName: "Order" }).code;
    expect(rust).toContain("pub struct Order {");
    expect(rust).toContain('#[serde(rename = "display-name")]');
    expect(rust).toContain("pub note: Option<String>,");
    expect(rust).toContain("use serde::{Deserialize, Serialize};");

    const python = generateTypes(sample, { target: "python", rootName: "Order" }).code;
    expect(python).toContain("@dataclass");
    expect(python).toContain("class Order:");
    expect(python).toContain("from dataclasses import dataclass");

    const java = generateTypes(sample, { target: "java", rootName: "Order" }).code;
    expect(java).toContain("public class Order {");
    expect(java).toContain("import java.util.List;");

    const kotlin = generateTypes(sample, { target: "kotlin", rootName: "Order" }).code;
    expect(kotlin).toContain("data class Order(");
    expect(kotlin).toContain("val note: String? = null,");

    const csharp = generateTypes(sample, { target: "csharp", rootName: "Order" }).code;
    expect(csharp).toContain("public class Order");
    expect(csharp).toContain('[JsonPropertyName("display-name")]');
    expect(csharp).toContain("using System.Collections.Generic;");

    const swift = generateTypes(sample, { target: "swift", rootName: "Order" }).code;
    expect(swift).toContain("struct Order: Codable {");
    expect(swift).toContain("enum CodingKeys: String, CodingKey {");
    expect(swift).toContain('case displayName = "display-name"');

    const dart = generateTypes(sample, { target: "dart", rootName: "Order" }).code;
    expect(dart).toContain("class Order {");
    expect(dart).toContain("factory Order.fromJson(Map<String, dynamic> json)");
    expect(dart).toContain('json["display-name"]');
    expect(dart).toContain("OrderAddress.fromJson");

    const ruby = generateTypes(sample, { target: "ruby", rootName: "Order" }).code;
    expect(ruby).toContain("class Order");
    expect(ruby).toContain("attr_accessor");
    expect(ruby).toContain('@display_name = args["display-name"]');

    const php = generateTypes(sample, { target: "php", rootName: "Order" }).code;
    expect(php).toContain("class Order");
    expect(php).toContain("public $displayName;");
    expect(php).toContain('$data["display-name"]');
  });

  it("reports mixed arrays and handles invalid input without throwing", () => {
    const mixed = generateTypes({ x: [1, true, { a: 1 }] }, { target: "typescript" });
    expect(mixed.warnings.join("\n")).toMatch(/Heterogeneous|Mixed/);
    const invalid = generateTypes(1, { target: "not-a-target" as never });
    expect(invalid.code).toBe("");
    expect(invalid.warnings[0]).toContain("Unsupported");
    const scalar = generateTypes("hello", { target: "typescript", rootName: "Greeting" });
    expect(scalar.code).toContain("export type Greeting = string;");
    expect(scalar.warnings.length).toBeGreaterThan(0);
  });
});
