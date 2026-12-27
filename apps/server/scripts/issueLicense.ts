import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { resolve } from "node:path";
import { mkdir, readFile, writeAtomic } from "@toonflow/file";
import { licenseSchema, siteIdentifier, verifyLicense } from "@toonflow/multi-tenant-scaffold/license";

const [action, location, site, customer, seats, expires, output] = process.argv.slice(2);
const options = { exclusive: true, mode: 0o600 };
if (action === "site" && location) {
  console.log(siteIdentifier((await readFile(location, "utf8")).trim()));
} else if (action === "init" && location) {
  await mkdir(location, { mode: 0o700 });
  const keys = generateKeyPairSync("ed25519");
  await writeAtomic(resolve(location, "private.pem"), keys.privateKey.export({ type: "pkcs8", format: "pem" }), options);
  await writeAtomic(resolve(location, "public.pem"), keys.publicKey.export({ type: "spki", format: "pem" }), options);
} else if (action === "issue" && location && output) {
  const expiresAt = Date.parse(expires);
  if (!Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== expires || expiresAt <= Date.now()) {
    throw new Error("请指定未来的 UTC 到期时间，使用含毫秒的 ISO 格式");
  }
  const license = licenseSchema.parse({ product: "studioEnterprise", id: randomUUID(), site, customer, seats: Number(seats), expiresAt });
  const payload = Buffer.from(JSON.stringify(license)).toString("base64url");
  const key = await readFile(resolve(location, "private.pem"), "utf8");
  const certificate = payload + "." + sign(null, Buffer.from(payload), key).toString("base64url");
  verifyLicense(await readFile(resolve(location, "public.pem"), "utf8"), certificate);
  await writeAtomic(output, certificate, options);
  console.log(license.id);
} else {
  throw new Error("使用 site 站点密钥文件、init 签发目录 或 issue 签发目录 站点标识 客户名 席位数 UTC到期时间 输出文件");
}
