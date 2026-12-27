import { $ } from "bun";
import { cp, mkdir, readFile, realpath, rm, writeAtomic } from "@toonflow/file";
import { dirname, resolve } from "node:path";
import { appVersion } from "../../../appVersion";
import { enterpriseEdition } from "@toonflow/multi-tenant-scaffold";
import { verifyLicense } from "@toonflow/multi-tenant-scaffold/license";
import copyDocumentPackages from "../../../scripts/copyDocumentPackages";
import copySandboxPackages from "../../../scripts/copySandboxPackages";

const issuer = enterpriseEdition && process.env.TOONFLOW_ISSUER_FILE;
const licenseFile = enterpriseEdition && process.env.TOONFLOW_LICENSE_FILE;
const publicKey = issuer ? await readFile(issuer, "utf8") : "";
const certificate = licenseFile ? (await readFile(licenseFile, "utf8")).trim() : "";
const license = issuer || licenseFile ? verifyLicense(publicKey, certificate) : null;
const projectDir = resolve(import.meta.dirname, "../../..");
const outputDirectory = resolve(projectDir, "build/server");
const agentDirectory = dirname(await realpath(Bun.resolveSync("@earendil-works/pi-coding-agent", resolve(projectDir, "apps/server"))));
const photonDirectory = dirname(Bun.resolveSync("@silvia-odwyer/photon-node", agentDirectory));
// ACT: 团队暂不打包，恢复时取消注释。
// await $`${process.execPath} run build:teams`.cwd(projectDir);
await $`${process.execPath} run build`.cwd(resolve(projectDir, "packages/mcp"));
await mkdir(outputDirectory, { recursive: true });
// ACT: 移除旧版构建遗留的宿主 SDK，避免增量构建继续把它带入发布目录。
await rm(resolve(outputDirectory, "pluginSdk"), { recursive: true, force: true });
// ACT: Photon、anydoc 与沙盒依赖保留运行时目录，WASM/Worker 不依赖源码目录或启动位置。
const edition = enterpriseEdition ? "enterprise" : "standard";
const external = enterpriseEdition ? ["--external", "@breezystack/lamejs"] : [];
await $`${process.execPath} build src/index.ts src/clusterWorker.ts src/startSite.ts --target=bun --minify --external @silvia-odwyer/photon-node --external @firecrawl/anydoc --external @firecrawl/anydoc-wasm --external just-bash ${external} --define ${`process.env.TOONFLOW_EDITION:${JSON.stringify(edition)}`} --define ${`process.env.TOONFLOW_ISSUER_PUBLIC_KEY:${JSON.stringify(publicKey)}`} --define ${`process.env.TOONFLOW_SIGNED_LICENSE:${JSON.stringify(certificate)}`} --define ${`process.env.appVersion:${JSON.stringify(appVersion)}`} --outdir ${outputDirectory}`.cwd(resolve(projectDir, "apps/server"));
if (enterpriseEdition) {
  // 保留可独立替换的 LGPL 库，避免将 MP3 编码器压入服务端单文件。
  const lame = dirname(await realpath(Bun.resolveSync("@breezystack/lamejs/package.json", resolve(projectDir, "apps/server"))));
  await cp(lame, resolve(outputDirectory, "node_modules/@breezystack/lamejs"), { recursive: true });
}
await $`${process.execPath} build packages/ffmpeg/src/ffmpegWorker.ts --target=bun --minify --outdir ${outputDirectory}`.cwd(projectDir);
await $`${process.execPath} build apps/server/src/utils/localModel/onnx/localModelProcess.ts --target=bun --minify --outdir ${outputDirectory}`.cwd(projectDir);
await $`${process.execPath} build packages/tools/sandbox/src/sandboxProcess.ts --target=bun --minify --external just-bash --outdir ${outputDirectory}`.cwd(projectDir);
await writeAtomic(resolve(outputDirectory, "siteInfo.json"), JSON.stringify({ version: appVersion, platform: process.platform, arch: process.arch }), { mode: 0o644 });
const photonOutput = resolve(projectDir, "build/server/node_modules/@silvia-odwyer/photon-node");
await rm(photonOutput, { recursive: true, force: true });
await cp(photonDirectory, photonOutput, { recursive: true });
await copyDocumentPackages(resolve(projectDir, "build/server/node_modules"));
await copySandboxPackages(resolve(projectDir, "build/server/node_modules"));
const skillsOutput = resolve(projectDir, "build/skills");
await rm(skillsOutput, { recursive: true, force: true });
await cp(resolve(projectDir, "packages/skills"), skillsOutput, { recursive: true });
// ACT: 内置供应商改为在线获取，清除旧构建副本，避免增量发布继续携带静态源码。
await rm(resolve(projectDir, "build/providers"), { recursive: true, force: true });
await writeAtomic(resolve(outputDirectory, "edition.json"), JSON.stringify({ edition, appVersion, ...(enterpriseEdition && { licenseId: license?.id ?? null }) }));
