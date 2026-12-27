import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { userInfo } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { appendFile, createReadStream, existsSync, lstat, mkdir, open, readFile, realpath, rename, writeAtomic } from "@toonflow/file";

const [action, source, expectedDigest, targetImage, ...extra] = process.argv.slice(2);
const project = process.env.COMPOSE_PROJECT_NAME ?? "";
const secrets = process.env.STUDIO_SECRETS ?? "";
const opsRoot = process.env.STUDIO_OPS_DIR ?? "";
const backupRoot = process.env.STUDIO_BACKUP_DIR ?? "";
const port = process.env.STUDIO_TLS_PORT ?? "8443";
const host = process.env.STUDIO_TLS_HOST ?? "localhost";
const roles = ["studio", "mysql", "garage", "gateway"] as const;
const volumes = { studio: "/app/data", mysql: "/var/lib/mysql", garage: "/var/lib/garage" };
const dataRoles = Object.keys(volumes) as (keyof typeof volumes)[];
const composeArgs = ["compose", "--env-file", "/dev/null", "-p", project, "-f", "compose.yaml", "-f", "infrastructure.yaml", "-f", "gateway.yaml"];
const ops = join(opsRoot, project);
const localCompose = join(ops, "compose.json");
const runId = randomUUID();
const command = promisify(execFile);

function fail(message: string): never { throw new Error(message); }
async function run(program: string, args: string[], timeout = 30000) {
  try {
    return (await command(program, args, { cwd: import.meta.dirname, timeout, encoding: "utf8" })).stdout.trim();
  } catch (cause) {
    // 不输出完整命令、环境变量或可能包含凭据的 Docker 错误正文。
    const code = (cause as NodeJS.ErrnoException).code;
    const step = args[0] === "compose" ? args.find(item => ["start", "stop", "config", "create"].includes(item)) : args[0];
    fail(`${program} ${step} 执行失败（${code ?? "超时"}）`);
  }
}
const docker = (...args: string[]) => run("docker", args);
const compose = (...args: string[]) => run("docker", [...(existsSync(localCompose)
  ? ["compose", "--env-file", "/dev/null", "-p", project, "-f", localCompose] : composeArgs), ...args], 300000);
const container = (role: string) => project + "-" + role + "-1";
const volume = (role: string) => project + "_" + role + "Data";
const imageId = (ref: string) => docker("image", "inspect", "--format", "{{.Id}}", ref);

async function event(result: string, detail: object = {}) {
  const entry = { at: new Date().toISOString(), project, runId, operator: userInfo().username, action, result, ...detail };
  const line = JSON.stringify(entry);
  await appendFile(join(ops, "events.jsonl"), line + "\n", { mode: 0o600 });
  console.log(line);
}

function threshold(name: string, fallback: number, max = 100) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) fail(name + " 超出允许范围");
  return value;
}

async function readiness() {
  const url = `https://${host}:${port}/api/multiTenant/ready`;
  const start = Date.now();
  const status = await run("curl", ["-q", "--silent", "--noproxy", "*", "--max-time", "6", "--cacert", join(secrets, "studio.crt"),
    "--resolve", host + ":" + port + ":127.0.0.1", "-o", "/dev/null", "-w", "%{http_code}", url]).catch(() => "000");
  return { http: Number(status), latencyMs: Date.now() - start };
}

async function monitor() {
  const limits = {
    disk: threshold("STUDIO_DISK_PERCENT", 85), memory: threshold("STUDIO_MEMORY_PERCENT", 85),
    cpu: threshold("STUDIO_CPU_PERCENT", 90, 100000), certificateDays: threshold("STUDIO_CERT_DAYS", 14, 3650),
    latencyMs: threshold("STUDIO_LATENCY_MS", 1500, 60000),
  };
  const interval = threshold("STUDIO_INTERVAL", 60, 86400);
  const statusFile = join(ops, "status.json");
  let previous = existsSync(statusFile) ? JSON.stringify(JSON.parse(await readFile(statusFile, "utf8")).alarms) : "";
  do {
    const alarms: string[] = [];
    const [ready, stats, disk, backupDisk, certificate, ...states] = await Promise.all([
      readiness(),
      docker("stats", "--no-stream", "--format", "{{.Name}} {{.CPUPerc}} {{.MemPerc}}", ...roles.map(container)).catch(() => ""),
      docker("exec", container("studio"), "df", "-Pk", volumes.studio).catch(() => ""),
      run("df", ["-Pk", backupRoot]).catch(() => ""),
      readFile(join(secrets, "studio.crt"), "utf8").then(value => new X509Certificate(value)).catch(() => null),
      ...roles.map(role => docker("inspect", "--format", '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', container(role)).catch(() => "unknown")),
    ]);
    if (ready.http !== 200) alarms.push("HTTPS 就绪探测失败");
    if (ready.latencyMs >= limits.latencyMs) alarms.push("就绪响应过慢");
    const certificateDays = certificate ? Math.floor((Date.parse(certificate.validTo) - Date.now()) / 86400000) : null;
    if (certificateDays === null || certificateDays <= limits.certificateDays) alarms.push("证书不可读或临近到期");
    function diskUsage(text: string, name: string) {
      const value = Number(text.split("\n").at(-1)?.match(/\s(\d+)%\s/)?.[1]);
      if (!Number.isFinite(value) || value >= limits.disk) alarms.push(name + "空间紧张或不可读");
      return Number.isFinite(value) ? value : null;
    }
    const services = roles.map((role, index) => {
      const state = states[index];
      if (state !== "running" && state !== "running healthy") alarms.push(role + " 服务异常");
      const values = stats.split("\n").find(row => row.startsWith(container(role) + " "))?.split(" ");
      const cpu = parseFloat(values?.[1] ?? "");
      const memory = parseFloat(values?.[2] ?? "");
      if (!Number.isFinite(cpu) || !Number.isFinite(memory)) alarms.push(role + " 资源指标不可读");
      if (cpu >= limits.cpu) alarms.push(role + " CPU 使用率过高");
      if (memory >= limits.memory) alarms.push(role + " 内存使用率过高");
      return { role, state, cpu, memory };
    });
    const report = { at: new Date().toISOString(), project, ...ready, certificateDays, services,
      dataDisk: diskUsage(disk, "应用卷"), backupDisk: diskUsage(backupDisk, "备份盘"), limits, alarms };
    await writeAtomic(statusFile, JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(JSON.stringify(report));
    const state = JSON.stringify(alarms);
    if (previous !== state && (alarms.length || previous)) await event(alarms.length ? "告警" : "恢复", { alarms });
    previous = state;
    if (action === "status") { if (alarms.length) process.exitCode = 2; return; }
    await delay(interval * 1000);
  } while (true);
}

async function digest(path: string) {
  if (!(await lstat(path)).isFile()) fail("快照只接受普通文件");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// 只使用受控站点的本地具名卷。恢复只写空卷，快照与卷不做自动清理。
async function transfer(dir: string, role: keyof typeof volumes, image: string, restore: boolean) {
  const name = volume(role);
  const projectLabel = await docker("volume", "inspect", "-f", '{{index .Labels "com.docker.compose.project"}}', name);
  if (projectLabel !== project || await docker("ps", "-q", "--filter", "volume=" + name)) fail(name + " 不属于空闲的目标站点");
  const handle = await open(join(dir, role + "Data.tar.gz"), restore ? "r" : "wx", 0o600);
  try {
    const args = ["run", "--rm", "--pull", "never", "--network", "none", "--user", "0", "--read-only", "--cap-drop", "ALL",
      "--cap-add", "DAC_OVERRIDE", "--security-opt", "no-new-privileges:true", "--mount",
      "type=volume,source=" + name + ",target=/snapshot" + (restore ? "" : ",readonly"), "--entrypoint", "sh"];
    if (restore) args.push("-i", "--cap-add", "CHOWN", "--cap-add", "FOWNER");
    args.push(image, "-ec", restore
      ? 'test -z "$(ls -A /snapshot)"; exec tar --numeric-owner --same-owner --keep-old-files -xzpf - -C /snapshot'
      : "exec tar --numeric-owner --sparse -czf - -C /snapshot .");
    const child = spawn("docker", args, { stdio: restore ? [handle.fd, "ignore", "inherit"] : ["ignore", handle.fd, "inherit"] });
    const [code] = await once(child, "close");
    if (code !== 0) fail(name + " 归档传输失败");
    if (!restore) await handle.sync();
  } finally { await handle.close(); }
}

async function site(stopped: boolean) {
  const services = [];
  for (const role of roles) {
    const format = '{{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}} {{.Config.Image}} {{.Image}} {{.State.Status}} {{.State.ExitCode}}';
    const [owner, service, tag, image, status, exit] = (await docker("inspect", "-f", format, container(role))).split(" ");
    if (owner !== project || service !== role || (stopped ? status !== "exited" || exit !== "0" : status !== "running")) {
      fail(role + " 的归属或运行状态异常");
    }
    if (role !== "gateway") {
      const mounted = await docker("inspect", "-f", '{{range .Mounts}}{{if eq .Destination "' + volumes[role] + '"}}{{.Name}}{{end}}{{end}}', container(role));
      if (mounted !== volume(role)) fail(role + " 的数据卷不匹配");
    } else if (!stopped && await docker("port", container(role), "8443/tcp") !== "127.0.0.1:" + port) {
      fail("网关端口与指定站点不匹配");
    }
    services.push({ role, tag, image });
  }
  return services;
}

async function waitReady() {
  for (let count = 0; count < 40; count++) {
    if ((await readiness()).http === 200) return;
    await delay(2000);
  }
  fail("HTTPS 未就绪，请检查依赖、端口和证书");
}

async function start() {
  await compose("start", "mysql", "garage");
  await compose("start", "studio", "gateway");
  await waitReady();
}

const files = [...dataRoles.map(role => role + "Data.tar.gz"), "images.txt"];
async function keyIdentity(image?: string) {
  const names = ["siteKey", "garageRpc"];
  const hashes = await Promise.all(names.map(name => digest(join(secrets, name))));
  if (image) {
    for (const [index, role] of ["studio", "garage"].entries()) {
      const mounted = await docker("run", "--rm", "--network", "none", "--pull", "never", "--read-only", "--cap-drop", "ALL",
        "--volumes-from", container(role) + ":ro", "--entrypoint", "sha256sum", image, "/run/secrets/" + names[index]);
      if (mounted.split(" ")[0] !== hashes[index]) fail("本地密钥与运行站点挂载不一致，未停机");
    }
  }
  return createHash("sha256").update(hashes.join(":")).digest("hex");
}

async function backup() {
  const running = await site(false);
  const keys = await keyIdentity(running[0].image);
  if ((await readiness()).http !== 200) fail("站点未就绪，未停机");
  const dir = join(backupRoot, project + "Backup" + Date.now());
  await mkdir(dir, { mode: 0o700 });
  await event("准备停机", { dir });
  try {
    await compose("stop", "gateway");
    await compose("stop", "studio");
    await compose("stop", "mysql", "garage");
    const stopped = await site(true);
    if (JSON.stringify(running) !== JSON.stringify(stopped)) fail("停机期间镜像已变化");
    for (const role of dataRoles) await transfer(dir, role, stopped[0].image, false);
    const images = stopped.map(item => item.tag + " " + item.image).join("\n") + "\n";
    await writeAtomic(join(dir, "images.txt"), images, { exclusive: true, mode: 0o600 });
    await writeAtomic(join(dir, "identity.txt"), keys, { exclusive: true, mode: 0o600 });
  } finally {
    await start();
  }
  let sums = "";
  for (const name of [...files, "identity.txt"]) sums += (await digest(join(dir, name))) + "  " + name + "\n";
  const manifest = join(dir, "checksums.txt");
  await writeAtomic(manifest, sums, { exclusive: true, mode: 0o600 });
  return { dir, sha256: await digest(manifest) };
}

// Docker Desktop 无法共享宿主目录时，按服务分卷，只在新站首次恢复时导入。凭据不写入编排或数据快照。
type Deployment = {
  services: Record<string, { volumes: { type: string; source: string; target: string; read_only?: boolean; volume?: { nocopy: boolean } }[];
    secrets?: unknown[]; environment?: Record<string, string> }>;
  volumes: Record<string, { name: string; external: boolean }>;
  secrets?: unknown;
};

async function provisionConfig(config: Deployment, image: string) {
  const inputs = [
    { role: "studio", uid: 1000, target: "/run/secrets", names: ["siteKey"] },
    { role: "garage", uid: 1000, target: "/run/secrets", names: ["garageRpc", "garage.toml"] },
    { role: "gateway", uid: 101, target: "/etc/nginx/conf.d", names: ["gateway.conf", "studio.crt", "studio.key"] },
  ];
  delete config.secrets;
  config.services.garage.environment = { GARAGE_CONFIG_FILE: "/run/secrets/garage.toml" };
  for (const { role, uid, target, names } of inputs) {
    const service = config.services[role];
    const key = role + "Config";
    const name = project + "_" + key;
    delete service.secrets;
    service.volumes = service.volumes.filter(item => item.type !== "bind");
    service.volumes.push({ type: "volume", source: key, target, read_only: true, volume: { nocopy: true } });
    config.volumes[key] = { name, external: true };
    await docker("volume", "create", "--label", "com.docker.compose.project=" + project, name);
    for (const file of names) {
      const path = join(file === "garage.toml" ? import.meta.dirname : secrets, file);
      let contents = await readFile(path);
      if (file === "gateway.conf") contents = Buffer.from(contents.toString().replaceAll("/etc/nginx/tls/", target + "/"));
      const child = Bun.spawn(["docker", "run", "--rm", "-i", "--network", "none", "--pull", "never", "--read-only",
        "--cap-drop", "ALL", "--cap-add", "CHOWN", "--user", "0", "--security-opt", "no-new-privileges:true",
        "--mount", "type=volume,source=" + name + ",target=/config", "--entrypoint", "sh", image,
        "-ec", 'umask 077; set -C; cat > "$1"; test -s "$1"; chown "$2:$2" "$1"', "sh", "/config/" + file, String(uid)],
        { stdin: contents, stdout: "ignore", stderr: "inherit" });
      if (await child.exited) fail("配置卷写入失败：" + role);
    }
  }
  await writeAtomic(localCompose, JSON.stringify(config, null, 2), { mode: 0o600, exclusive: true });
}

async function recover() {
  const dir = await realpath(resolve(source));
  const manifest = join(dir, "checksums.txt");
  if (await digest(manifest) !== expectedDigest) fail("备份清单摘要不符");
  const checksums = (await readFile(manifest, "utf8")).trimEnd().split("\n");
  // E1.5 手工三卷快照只有三个镜像，未记录站点密钥版本。
  const images = (await readFile(join(dir, "images.txt"), "utf8")).trim().split("\n").map(line => line.split(" ")[1]);
  if (![3, 4].includes(images.length) || images.some(id => !/^sha256:[a-f0-9]{64}$/.test(id))) fail("备份镜像清单无效");
  const names = images.length === 3 ? files : [...files, "identity.txt"];
  if (checksums.length !== names.length) fail("备份清单项目不完整");
  for (const name of names) {
    if (!checksums.includes((await digest(join(dir, name))) + "  " + name)) fail(name + " 摘要不符");
  }
  if (images.length === 4 && await readFile(join(dir, "identity.txt"), "utf8") !== await keyIdentity()) fail("站点主密钥或 Garage RPC 密钥与快照不一致");
  const tag = project + "/studio:2.1.0";
  if (existsSync(localCompose) || await docker("ps", "-aq", "--filter", "label=com.docker.compose.project=" + project) ||
      await docker("volume", "ls", "-q", "--filter", "name=^" + project + "_") || await docker("image", "ls", "-q", tag)) {
    fail("恢复和升级必须使用全新项目、空卷和未占用的应用标签");
  }
  const image = targetImage ?? images[0];
  if (await imageId(image) !== image) fail("请先加载指定的应用镜像");
  if (targetImage) {
    const release = await docker("run", "--rm", "--pull", "never", "--network", "none", "--read-only", "--cap-drop", "ALL", "--entrypoint", "cat", image, "/app/release.json");
    if (release !== (await readFile(join(import.meta.dirname, "release.json"), "utf8")).trim()) fail("升级镜像与当前发行包不一致");
  }
  const config = JSON.parse(await compose("config", "--format", "json"));
  if (config.services.studio.ports?.length || config.services.gateway.ports?.[0]?.host_ip !== "127.0.0.1") fail("恢复入口未隔离");
  for (const [i, role] of roles.entries()) {
    if (i && images[i] && await imageId(config.services[role].image) !== images[i]) fail(role + " 镜像与归档不一致");
  }
  await event("准备恢复", { dir, sha256: expectedDigest, image });
  if (process.env.STUDIO_CONFIG_VOLUMES === "1") await provisionConfig(config, image);
  await docker("tag", image, tag);
  await compose("create", "--no-recreate", "--no-build", "--pull", "never");
  for (const role of dataRoles) await transfer(dir, role, image, true);
  await start();
  await site(false);
  return { dir, image, sha256: expectedDigest };
}

async function main() {
  process.umask(0o077);
  const upgrading = action === "upgrade";
  const recovery = upgrading || action === "restore";
  if (!["status", "watch", "backup", "restore", "upgrade"].includes(action) || extra.length ||
    (recovery ? !source || !/^[a-f0-9]{64}$/.test(expectedDigest) || (upgrading ? !/^sha256:[a-f0-9]{64}$/.test(targetImage) : targetImage !== undefined)
      : source !== undefined)) fail("用法：status、watch、backup、restore 备份目录 清单摘要、upgrade 备份目录 清单摘要 目标镜像ID");
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(project) || !/^[a-z0-9][a-z0-9.-]*$/i.test(host) ||
    !/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535) fail("请核对站点名称、证书域名和 HTTPS 端口");
  for (const path of [secrets, backupRoot, opsRoot]) {
    if (!isAbsolute(path)) fail("请用绝对路径设置 STUDIO_SECRETS、STUDIO_BACKUP_DIR、STUDIO_OPS_DIR");
    const resolved = await realpath(path);
    const info = await lstat(resolved);
    if (!info.isDirectory() || info.mode & 0o077 || resolved === import.meta.dirname || resolved.startsWith(import.meta.dirname + "/")) {
      fail("密钥、备份和运维目录须在发行包外，且仅所有者可访问");
    }
  }
  await mkdir(ops, { recursive: true, mode: 0o700 });
  if (action === "status" || action === "watch") return monitor();
  const lock = join(ops, "active.json");
  const begin = Date.now();
  await writeAtomic(lock, JSON.stringify({ action, runId, begin, pid: process.pid }), { exclusive: true, mode: 0o600 }).catch(error => {
    if (error.code === "EEXIST") fail("站点存在未结束的运维操作，请核对 active.json");
    throw error;
  });
  try {
    await event("开始");
    const result = recovery ? await recover() : await backup();
    await event("成功", { ...result, elapsedMs: Date.now() - begin });
  } catch (error) {
    await event("失败", { reason: error instanceof Error ? error.message : "操作异常" });
    throw error;
  } finally {
    await rename(lock, join(ops, "run" + runId + ".json"));
  }
}
main().catch(error => {
  console.error(error instanceof Error ? error.message : "运维操作失败");
  process.exitCode = 1;
});
