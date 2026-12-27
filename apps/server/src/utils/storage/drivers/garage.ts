import { z } from "zod";
import type { StorageDriver } from "@toonflow/file";
import { createS3Storage } from "@toonflow/file/s3";

// https://garagehq.deuxfleurs.fr/documentation/quick-start/ 采用 Garage 的路径式桶地址，区域与服务端 s3_region 一致。
const configSchema = z.strictObject({
  endpoint: z.string().trim().max(512).refine(value => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return /^https?:\/\/[^/?#@\\\s]+\/?$/.test(value) && url.pathname === "/";
  }, "请填写 Garage 的 HTTP 或 HTTPS 服务地址，不含桶名、路径或凭据").transform(value => new URL(value).origin),
  region: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,64}$/, "请填写 Garage 站点的区域").default("garage"),
  bucket: z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, "请填写 Garage 桶名"),
  accessKeyId: z.string().trim().min(1).max(512),
  secretAccessKey: z.string().min(1).max(512),
  prefix: z.string().trim().max(512).refine(value => !value || value.split("/").every(part => part && part !== "." && part !== ".." && !part.includes("\\")), "目录前缀中不能包含空层级、相对路径或反斜线").optional(),
});

const driver: StorageDriver = {
  name: "garage",
  displayName: "Garage",
  version: "1.0.0",
  description: "自建 Garage 对象存储。填写 S3 API 地址和站点区域，使用专用桶和访问密钥。跨主机连接请使用 HTTPS。",
  configRules: [
    { type: "input", field: "endpoint", title: "S3 API 地址", value: "", props: { placeholder: "https://storage.example.com" } },
    { type: "input", field: "region", title: "区域", value: "garage" },
    { type: "input", field: "bucket", title: "桶名", value: "" },
    { type: "input", field: "accessKeyId", title: "访问密钥 ID", value: "", props: { autocomplete: "off" } },
    { type: "input", field: "secretAccessKey", title: "访问密钥", value: "", props: { type: "password", showPassword: true, autocomplete: "new-password" } },
    { type: "input", field: "prefix", title: "目录前缀（可选）", value: "" },
  ],
  validateConfig(input) {
    const result = configSchema.safeParse(input);
    if (!result.success) throw new Error(result.error.issues[0]?.message ?? "Garage 存储配置无效");
    return result.data;
  },
  createStorage(config) {
    return createS3Storage(configSchema.parse(config));
  },
  migrationRoot(config) { return `${String(config.bucket)}/${String(config.prefix ?? "")}`; },
  describe(config) { return `${String(config.bucket)} · ${String(config.endpoint)}`; },
};

export default driver;
