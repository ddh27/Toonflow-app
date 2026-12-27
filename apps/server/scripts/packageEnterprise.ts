import { $ } from "bun";
import { basename, dirname, resolve } from "node:path";
import { copyFile, cp, mkdir, readdir, readFile, rename, writeAtomic } from "@toonflow/file";
import { file } from "@toonflow/file/bun";
import { stageModules } from "./stageModules";

const root = resolve(import.meta.dirname, "../../..");
const build = resolve(root, "build");
const release = JSON.parse(await readFile(resolve(build, "server/edition.json"), "utf8"));
if (!release.licenseId && process.env.TOONFLOW_PILOT_PACKAGE !== "1") throw new Error("企业发行缺少商业授权，仅内部试点可指定 TOONFLOW_PILOT_PACKAGE=1");
if (release.edition !== "enterprise" || release.appVersion !== "2.1.0") throw new Error("请先构建 2.1.0 企业版");
const destination = process.env.TOONFLOW_RELEASE_DIR;
const archiveDirectory = destination === undefined ? build : resolve(root, destination);
if (destination !== undefined) await mkdir(archiveDirectory, { mode: 0o700 });
const modules = await stageModules();
const staging = dirname(modules);
const output = resolve(staging, "enterprise");
const runtime = resolve(output, "build");
await mkdir(runtime, { recursive: true });
await rename(modules, resolve(runtime, "multiTenant"));
for (const name of ["server", "web", "nodes", "tools", "ext", "skills"]) {
  const source = resolve(build, name);
  await cp(source, resolve(runtime, name), {
    recursive: true,
    filter: path => {
      if (name !== "server") return true;
      if (dirname(path) === resolve(source, "node_modules/@firecrawl")) return !/^anydoc-(darwin|win32)-/.test(basename(path));
      return dirname(path) !== source ||
        ["index.js", "edition.json", "ffmpegWorker.js", "localModelProcess.js", "sandboxProcess.js", "node_modules"].includes(basename(path));
    },
  });
}
const deployment = resolve(root, "deploy/enterprise");
const operations = await Bun.build({ entrypoints: [resolve(import.meta.dirname, "enterpriseOps.ts")], target: "bun" });
if (!operations.success || operations.outputs.length !== 1) throw new AggregateError(operations.logs, "企业运维工具打包失败");
await writeAtomic(resolve(output, "enterpriseOps.js"), await operations.outputs[0].text(), { exclusive: true });
for (const name of ["compose.yaml", "bootstrap.yaml", "infrastructure.yaml", "garage.toml", "gateway.yaml", "container", "ingress.conf", "lgplThree.txt", "gplThree.txt"]) {
  await copyFile(resolve(deployment, name), resolve(output, name));
}
await copyFile(resolve(root, "LICENSE"), resolve(output, "license.txt"));
await copyFile(resolve(import.meta.dirname, "buildWhisper.ts"), resolve(output, "buildWhisper.ts"));
const sourceRevision = (await $`git rev-parse HEAD`.cwd(root).text()).trim();
const changes = new Bun.CryptoHasher("sha256");
const paths = ["apps", "packages", "scripts", "deploy/enterprise", "package.json", "bun.lock", "appVersion.ts"];
changes.update((await $`git diff --binary HEAD -- ${paths}`.cwd(root).quiet()).stdout);
const extra = await $`git ls-files -z --others --exclude-standard -- ${paths}`.cwd(root).text();
for (const path of extra.split("\0").filter(Boolean).sort()) {
  changes.update(path + "\0");
  changes.update(Bun.SHA256.hash(await readFile(resolve(root, path))));
}
const nodes = [];
for (const name of (await readdir(resolve(runtime, "nodes"))).sort()) {
  if (!name.endsWith(".umd.js")) continue;
  const directory = basename(name, ".umd.js");
  const metadata = JSON.parse(await readFile(resolve(root, "packages/nodes", directory, "package.json"), "utf8"));
  nodes.push({ name: metadata.name, version: metadata.version, sha256: Bun.SHA256.hash(await readFile(resolve(runtime, "nodes", name)), "hex") });
}
const inventory = JSON.parse(await readFile(resolve(runtime, "multiTenant/installed.json"), "utf8"));
await writeAtomic(resolve(output, "release.json"), JSON.stringify({
  ...release, sourceRevision, changesSha256: changes.digest("hex"), nodes,
  operationsSha256: Bun.SHA256.hash(await readFile(resolve(output, "enterpriseOps.js")), "hex"),
  modules: inventory.map(({ packageId, version, digest }: { packageId: string; version: string; digest: string }) => ({ packageId, version, digest })),
}, null, 2));
await copyFile(resolve(root, "docs/enterpriseDeployment.md"), resolve(output, "enterpriseDeployment.md"));
await copyFile(resolve(root, "docs/enterpriseOperations.md"), resolve(output, "enterpriseOperations.md"));
const page = resolve(runtime, "web/index.html");
await writeAtomic(page, (await readFile(page, "utf8")).replace("<title>Toonflow</title>", "<title>企业创作工作台</title>"));

// ACT: 按 Bun 隔离安装目录收集构建机依赖的许可，包含开发依赖。容器系统包、选装模型与客户插件须另行核对。
const notices = [
  "企业创作工作台 · 基于 Toonflow-app v2.1.0 二次开发", await readFile(resolve(root, "LICENSE"), "utf8"),
  "Linux 镜像使用 whisper.cpp，许可见 /usr/local/share/doc/whisper.cpp/LICENSE。系统包许可见 /usr/share/doc/ 对应软件包目录。",
  "MP3 编码使用 @breezystack/lamejs 1.2.7（LGPL-3.0）。https://lame.sourceforge.io/",
  "源码 https://github.com/shijinyu/lamejs/tree/1fb0ef5fa177413107e2e107d054a9b994e3f79c",
  "可在停机后替换 build/server/node_modules/@breezystack/lamejs 下的兼容实现，再启动服务或重建镜像。",
];
for (const path of ["deploy/enterprise/lgplThree.txt", "deploy/enterprise/gplThree.txt", "packages/i18n/src/elementPlus/license.txt"]) {
  notices.push(path, await readFile(resolve(root, path), "utf8"));
}
for (const node of ["trumanMap", "audioNode", "audioGenerationNode"]) {
  const source = await readFile(resolve(root, "packages/nodes", node, "readme.md"), "utf8");
  const start = source.indexOf(node === "trumanMap" ? "## 许可" : "<summary>demucs-web");
  if (start < 0) throw new Error("请核对节点许可 " + node);
  notices.push(node, source.slice(start).replace(/<\/?(summary|details)>/g, "").trim());
}
const packages: { name: string; version: string; license: unknown; notices: string[] }[] = [];
const dependencies = resolve(root, "node_modules/.bun");
const seen = new Set<string>();
// 仅补充已逐一核对随包许可文本的版本，升级后需重新核对。
const reviewedLicenses = new Map([
  ["@stream-markdown/code@1.1.0", "MIT"], ["@stream-markdown/core@1.1.0", "MIT"],
  ["@stream-markdown/math@1.1.0", "MIT"], ["@stream-markdown/mermaid@1.1.0", "MIT"],
  ["async@0.2.10", "MIT"], ["khroma@2.1.0", "MIT"], ["suncalc@2.1.1", "BSD-2-Clause"],
]);
for (const folder of (await readdir(dependencies)).sort()) {
  // Bun 的隔离目录名为 包名@版本+摘要，作用域和包名之间用 + 分隔。
  const separator = folder.indexOf("@", 1);
  if (separator < 1) continue;
  const directory = resolve(dependencies, folder, "node_modules", folder.slice(0, separator).replace("+", "/"));
  const entries = await readdir(directory, { withFileTypes: true });
  const metadata = JSON.parse(await readFile(resolve(directory, "package.json"), "utf8"));
  const id = metadata.name + "@" + metadata.version;
  if (seen.has(id)) continue;
  seen.add(id);
  const files = entries.filter(entry => entry.isFile() && /^(licen[cs]e|copying|notice|third.party.notices)([._-]|$)/i.test(entry.name))
    .map(entry => entry.name).sort();
  if (id === "format@0.2.2") files.push("Readme.md");
  const license = metadata.license ?? metadata.licenses?.[0]?.type ?? reviewedLicenses.get(id) ?? null;
  packages.push({ name: metadata.name, version: metadata.version, license, notices: files });
  for (const name of files) notices.push(id + " / " + name, await readFile(resolve(directory, name), "utf8"));
}
if (!seen.has("@breezystack/lamejs@1.2.7")) throw new Error("请核对 MP3 编码器版本与许可声明");
await writeAtomic(resolve(runtime, "web/openSource.txt"), notices.join("\n\n"));
await writeAtomic(resolve(output, "thirdParty.json"), JSON.stringify({ ...release, scope: "installedDependencies", packages }, null, 2));
const archive = resolve(archiveDirectory, "enterprise.tar.gz");
const temporary = resolve(staging, "enterprise.tar.gz");
await $`tar -czf ${temporary} enterprise`.cwd(staging).env({ ...process.env, COPYFILE_DISABLE: "1" });
const hash = new Bun.CryptoHasher("sha256");
for await (const chunk of file(temporary).stream()) hash.update(chunk);
await rename(temporary, archive);
await writeAtomic(archive + ".sha256", hash.digest("hex") + "  " + basename(archive) + "\n");
console.log("企业版发行包", archive, "依赖清单", packages.length, "项");
