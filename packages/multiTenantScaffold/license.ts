import { createHmac, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { enterpriseEdition } from "./edition";

export const licenseSchema = z.strictObject({
  product: z.literal("studioEnterprise"),
  id: z.uuid(),
  customer: z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/),
  site: z.string().regex(/^[a-f0-9]{64}$/),
  seats: z.number().int().min(1).max(1000000),
  expiresAt: z.number().int().positive().max(8640000000000000),
});
export function siteIdentifier(key: string) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(key)) throw new Error("站点密钥格式错误");
  return createHmac("sha256", Buffer.from(key, "base64")).update("studioEnterprise/site/v1").digest("hex");
}

export function verifyLicense(publicKey: string, certificate: string) {
  if (!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(publicKey)) throw new Error("请指定独立的签发公钥");
  const key = createPublicKey(publicKey);
  const [payload, signature, ...extra] = certificate.split(".");
  if (key.asymmetricKeyType !== "ed25519" || extra.length || !payload || !signature ||
    !verify(null, Buffer.from(payload), key, Buffer.from(signature, "base64url"))) throw new Error("企业授权签名无效");
  return licenseSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
}

// 签发公钥和客户证书随服务端发行物固定。站点密钥由启动入口读取后才能获取。
const publicKey = process.env.TOONFLOW_ISSUER_PUBLIC_KEY;
const certificate = process.env.TOONFLOW_SIGNED_LICENSE;
const license = enterpriseEdition && (publicKey || certificate) ? verifyLicense(publicKey ?? "", certificate ?? "") : null;
export function licenseStatus() {
  const site = siteIdentifier(process.env.TOONFLOW_MULTI_TENANT_SECRET?.trim() ?? "");
  const reason = !license ? "内部试点，未签发商业授权" : site !== license.site ? "授权与当前站点不匹配"
    : Date.now() >= license.expiresAt ? "企业授权已到期" : "";
  return { site, license, reason };
}
export function seatLimit() {
  if (!license) return null;
  const { reason } = licenseStatus();
  if (reason) throw Object.assign(new Error(reason), { status: 403 });
  return license.seats;
}
