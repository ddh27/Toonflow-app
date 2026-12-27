# 企业创作工作台｜二次开发设计与私有化部署实施手册

**源码基线**　[Toonflow-app v2.1.0](https://github.com/HBAI-Ltd/Toonflow-app/commit/51faf98863adbcdfce8058bd8cf01cc772f4f53f) · `51faf98863adbcdfce8058bd8cf01cc772f4f53f` · 2026-12-20 同步

**制品版本**　以本包 `release.json` 中的源码提交、改动摘要及模块版本为准。第七节单列历史制品的验收结果。企业后台不安装通用站点更新。

**交付建议**　先为一家企业部署一套独立站点，面向受控内网或 VPN 内的员工。首期按部署、定制和年度运维服务报价，客户单独采购模型和算力。报价单列清并发目标、模型用量、备份周期、恢复时限和支持范围。第七节的必验项全部通过后再转生产。

## 一、范围和架构

每家客户独立使用域名、Compose 项目、服务账号、主密钥、持久卷、模型凭据和备份权限。同一企业内部复用原有团队、项目、成员授权和用量模块。默认采用单个 Bun 服务、SQLite 和本地文件卷，适合先做单站试点。禁止多个进程同时写入同一份本地工作区。

```text
员工浏览器 ── HTTPS ──┐
管理网 / VPN ─ HTTPS ─┴─ 企业反向代理 ── 127.0.0.1:10888 ── Web + Express
                          │ 后台网段限制                       ├─ 账号、团队、项目、账务 → SQLite
                          │ 登录限流                           ├─ 工作区、插件、配置 → 站点持久卷
                          └ 同域转发                           └─ 模型路由 → 企业批准的推理服务
```

**边界**　交付 Web 服务。E1.7 支持按站点签发的离线授权，续期须重新发行。桌面客户端、集群容灾、跨客户共享 SaaS、企业单点登录和自动收款均不在本期承诺内。首期使用全新数据目录。已有普通版、历史站点或其他企业的数据需另做迁移评估，不得直接挂载。默认包不含商用模型凭据、权重、域名证书或客户业务数据。

## 二、商业化前的问题与实现

| 交付风险 | 本版处理 | 对应源码或后续责任 |
|---|---|---|
| 误启动为单机版，绕开企业账号体系 | 构建时固定企业标记，服务端强制多租户模式。拒绝单机参数和部署向导。默认仅监听回环，移除通用跨域放行 | `apps/server/scripts/build.ts`、`apps/server/src/index.ts`、`app.ts` |
| 初始密码长期生效，重启覆盖管理员改密 | 新站需要主密钥和首个管理员。已有管理员时跳过初始化，首次启动单独挂载口令 | `apps/server/src/utils/multiTenant/accounts.ts`、`deploy/enterprise/bootstrap.yaml` |
| 公开注册或后台误开启注册 | 服务端拒绝自助注册，策略读值固定关闭，拒绝开启。管理员为成员开户 | `packages/multiTenantScaffold/accounts.ts`、`accountTables.ts`、`packages/multiTenant/auth` |
| 依赖官方云账号、云市场和在线预设 | 社区固定为本站，拒绝内置官方渠道和官方云模型配置。模型路由仅接受本站供应商，拒绝恢复含官方云目标的任务快照 | `apps/server/src/utils/channel`、`packages/multiTenant/market`、`packages/multiTenant/models/gateway.ts` |
| 产品归属和第三方许可不清 | 登录页使用企业默认名称和图标，沿用站点品牌设置，隐藏官方商务入口，提供开源声明。保留原始版权及必要技术标识 | `apps/web/src/bootstrap/multiTenant.ts`、`stores/multiTenant.ts`、`apps/server/scripts/packageEnterprise.ts` |
| 安装无法复现，故障后无法恢复 | 发行包内置模块经摘要校验，提供启动模板、反向代理样例、依赖清单和包外 SHA-256。备份、恢复与验收按下文执行 | 构建负责人、客户运维和软测联合留档 |

### 扩展约束

- 企业标记由服务端构建写入，前端通过 `GET /api/multiTenant/session` 获取 `enterpriseEdition`。界面只负责展示，权限和路由限制必须保留在服务端。普通版仍使用 `bun run build:server`。两种构建共用输出目录，发布时必须使用独立干净工作区。
- 已有账号、团队、模型、账务和市场模块沿用原接口与迁移机制。本次不修改表结构。后续数据库改动使用新迁移在原库升级，禁止重建表清空数据。插件和驱动按现有机制交付，企业定制模块需按站点审批和核对摘要。
- 本站供应商表示配置由本站管理，地址仍可能指向公网。模型调用可能传输剧本、图片、视频、语音及模型参数。按项目确定允许的服务商、地域、日志保留、训练用途和回调方式。涉及保密素材时只允许客户批准的内网端点。
- 管理员安装的插件、供应商源码、存储及支付驱动均按受信代码管理。管理员权限只授予受训人员。上线前审查源码、来源、摘要和外联地址，未审核的扩展不得安装。内置渠道开关无法代替网络隔离。

## 三、从源码构建到交付

### E1.7 商业授权与协作权限

签发前确认客户名称、站点、启用成员数、到期时刻及续期窗口。主密钥在签发前按第 4.1 节一次性生成，在客户侧保存。客户仅提供站点标识。下例各变量由对应负责人在自己的环境设置，路径用绝对路径。签发端和构建端使用已安装工作区依赖的同版本源码。

```bash
# 客户侧计算站点标识，交给签发方。也可从试点后台的账号列表复制。
bun --no-env-file apps/server/scripts/issueLicense.ts site "$STUDIO_SECRETS/siteKey"

# 发行方在受控签发机上仅首次执行 init，签发目录必须尚不存在
umask 077
bun --no-env-file apps/server/scripts/issueLicense.ts init "$issuerDir"
# siteId 为站点标识，seats 为正整数，expires 为 UTC 时间，如 2027-01-24T00:00:00.000Z
bun --no-env-file apps/server/scripts/issueLicense.ts issue "$issuerDir" "$siteId" "$customer" "$seats" "$expires" "$licenseFile"
```

私钥 private.pem 仅留在受控签发端，独立加密备份。传给构建机的只有 public.pem 和新签证书，独立核验公钥来源。证书含客户名，发行包按客户分发。签名与站点标识在应用内校验，镜像使用独立的可信交付渠道。主密钥轮换需要重新签发。离线机制依赖正确的系统时钟和受控镜像，不能阻止有主机权限的人替换应用、回拨时间或复制站点及密钥。应用授权与上游、模型、素材和第三方许可分别核对。

管理员在「用户管理 → 账号列表」查看客户、授权编号、站点标识、席位和到期时刻。到期前 30 天出现提醒。启用的普通成员每人计一席，管理员不计。满席拒绝新增和重新启用，停用释放席位，旧会话失效。超额、到期或站点不匹配时暂停成员登录与后续鉴权，后台仍可用。已开始任务和已建立的连接不承诺即时中止。续期或扩容按新证书重新构建，按运维手册在独立环境恢复并升级，核对授权与业务再切换。到期前安排成员导出和站点备份。无证书仅用于内部试点，打包须显式设置 TOONFLOW_PILOT_PACKAGE=1。

| 队长在「团队 → 管理 → 协作权限」分配的角色 | 共享项目 | 团队发布图片 |
|---|---|---|
| 项目与素材 | 可选全部或指定 | 预览、取用 |
| 项目协作 | 可选全部或指定 | 无 |
| 素材取用 | 无 | 预览、取用 |
| 未授权 | 无 | 无 |

升级前成员保留原范围。企业版新入队和重新入队默认为未授权。全部包括将来共享，指定列表最多 500 项，空列表不授权。停止共享时该项目不可访问，原项目再次共享后原有指定授权可能重新生效。队长交接使原共享和发布失效。项目授权包含项目内全部文件的读写与生成，素材授权覆盖当前团队所有发布图片。撤权不回收已有副本。个人项目、队长代付与协作角色分开管理，未授权协作也可消费代付余额，需要暂停代付时将累计限额设为 0。用量与预占达到正限额的 80% 时团队页面提醒，单位为站内 Credits。

管理员通过平台设置配置名称、Logo、登录图和公告。管理入口继续使用来源限制、验证码、失败锁定与独立会话。开启平台模块后，后台登录失败按未认证访客记录状态、时间和来源，不保存登录表单。网关拦截的请求查网关日志。团队授权变更不在后台管理员操作日志内。

### 3.1 构建机

使用干净的受控构建机，优先选择与生产相同的 Linux 架构。准备 Git、Bun 1.4.5、Node.js 24、tar 和锁文件所需的内网镜像或受控网络。先检查分支基线和本次企业版变更均已包含，单独检出上游标签不会得到企业版。

```bash
bun --version
node --version
bun install --frozen-lockfile --ignore-scripts --linker isolated
export TOONFLOW_ISSUER_FILE="$publicKeyFile" TOONFLOW_LICENSE_FILE="$licenseFile"
bun run build:enterprise
```

保留历史交付包时，可改用 `TOONFLOW_RELEASE_DIR=work/enterpriseRelease bun run build:enterprise`。目录相对于仓库根解析，父目录须已存在且与构建目录在同一文件系统上。目标目录必须是新目录，已存在时打包停止。后续在这个新目录中核对应用包与校验文件。

构建会更新仓库的 `build/`，不要把业务数据放在其中。企业命令固定 `TOONFLOW_EDITION=enterprise` 与版本号，依次构建节点、工具、扩展、Web 和服务端，校验预装模块摘要，再用独立目录组装发行包。不要直接交付整个构建目录。更新基线时同步审查根构建命令、打包版本校验、容器标签、内置插件版本及许可材料。

| 文件 | 用途 |
|---|---|
| `build/enterprise.tar.gz` 和同名 `.sha256` | 应用运行包和完整性摘要。通过独立可信渠道交接摘要并留档 |
| `build/enterpriseImage.tar.gz` 和同名 `.sha256` | 本次另行导出的 Linux amd64 Docker 镜像。离线部署还需应用包内的 Compose 与反向代理模板 |
| `build/enterpriseImagePackages.txt` | 本次镜像的 Bun 版本、FFmpeg 构建选项和 Debian 软件包版本，供交付审核 |
| `release.json` | 核对 `licenseId`、`sourceRevision`、`changesSha256` 及节点、模块清单。镜像内对应 `/app/release.json` |
| 解包后 `build/server/edition.json` | 应显示 `enterprise` 和 `2.1.0`。服务端入口为 `build/server/index.js` |
| `compose.yaml`、`bootstrap.yaml`、`container`、`ingress.conf` | 常态编排、一次性建站配置、镜像配方和 Nginx 示例 |
| `license.txt`、`lgplThree.txt`、`gplThree.txt`、`build/web/openSource.txt`、`thirdParty.json` | 原始许可、第三方声明和构建机已安装依赖清单 |
| `enterpriseDeployment.md` | 本手册的随包副本 |

**离线交付**　`bun run build:enterprise` 生成应用包和校验文件，Docker 镜像独立构建与导出。本版离线镜像标签按 `studioenterprise/studio:应用版本-源码提交前八位-改动摘要前八位-授权编号前八位` 生成（未签发时后缀为 `internal`），发版时须按此名称导出并另行交接镜像 ID。内置 Bun、FFmpeg、系统 CA、Noto CJK 和 whisper.cpp v1.8.2 的 CLI 及许可。联网构建时，随包的 `buildWhisper.ts` 下载并核对固定源码摘要，在独立阶段编译。断网部署直接导入镜像。模型权重、客户插件、TLS 证书和企业根 CA 另行交接。

打包需保留 Git 元数据。`changesSha256` 标识打包时相对 HEAD 的应用、工作区包、构建脚本、企业部署模板和指定根配置差异，含这些路径下未跟踪且未忽略的文件。它不覆盖文档和安装环境。正式发布仍须固定企业提交、校验归档并签名。

### 3.2 安装前准备

1. 约定一套独立域名和一组管理员来源网段。准备 HTTPS 证书、内网 DNS、NTP、加密卷和独立备份位置。主机仅向授权网段开放 HTTPS，应用端口只绑定宿主回环。
2. 按素材峰值、临时转码空间、备份保留和并发任务实测容量。监控数据卷、临时空间、内存和任务排队。推理 GPU 由所选推理服务单独规划。
3. 在出口防火墙或网关默认拒绝未经批准的服务端外联，分开管理浏览器出口。只放行审批后的模型、存储及必要基础服务。阻断云元数据、未授权管理地址和不必要的公网 DNS。隔离验证时检查域名解析及流量记录，覆盖插件、模型下载、素材 URL 和远程回调。
4. 下列示例使用 Linux、Docker Engine、Compose v2、OpenSSL、jq、curl 和同机 Nginx。以受控运维账号执行，涉及宿主文件所有权时使用相应管理权限。选择全新、非共享目录，在收到两个交付文件的目录内执行。

```bash
sha256sum -c enterprise.tar.gz.sha256
tar -xzf enterprise.tar.gz
cd enterprise
cat build/server/edition.json
export COMPOSE_PROJECT_NAME=studioa
export STUDIO_PORT=10888
export STUDIO_SECRETS=/srv/studioa/secrets
export STUDIO_ADMIN=siteAdmin
```

将项目名、端口和密钥目录记入客户资产台账。每次执行 Compose 的终端都要加载相同的前三个变量，`STUDIO_ADMIN` 仅首启使用。项目名决定卷名，误改可能看到空站。密钥目录必须位于解包目录和 Docker 构建上下文之外。

## 四、部署和首次交接

### 4.1 创建密钥、构建镜像

以下生成命令只在新站签发前执行一次。签发时已生成的站点跳过此代码块，沿用该目录及密钥。使用独占写入保护已有密钥，任何一条失败都要先核查，禁止覆盖重生。也可由客户密钥系统按相同格式提供文件。

```bash
(
  set -euC
  umask 077
  mkdir -p "$STUDIO_SECRETS"
  chmod 0700 "$STUDIO_SECRETS"
  openssl rand -base64 32 > "$STUDIO_SECRETS/siteKey"
  openssl rand -hex 24 > "$STUDIO_SECRETS/initialPassword"
)
```

```bash
docker compose -f compose.yaml -f bootstrap.yaml config --quiet
docker compose -f compose.yaml config --quiet
image="$COMPOSE_PROJECT_NAME/studio:2.1.0"
```

**选择一种镜像准备方式。** 使用随附的 Linux amd64 镜像时，把镜像及其校验文件放在应用压缩包旁，确认目标标签未被其他交付占用。在解包后的 `enterprise/` 中执行以下命令。

```bash
(cd .. && sha256sum -c enterpriseImage.tar.gz.sha256) &&
  docker load -i ../enterpriseImage.tar.gz &&
  docker tag "$(jq -er '"studioenterprise/studio:\(.appVersion)-\(.sourceRevision[:8])-\(.changesSha256[:8])-\((.licenseId // "internal")[:8])"' release.json)" "$image"
docker image inspect "$image" --format '{{.Os}}/{{.Architecture}} {{.Id}}'
```

与本次交接的架构和镜像 ID 核对，并用 `docker run --rm --network none --pull never --entrypoint cat "$image" /app/release.json | cmp - release.json` 比对镜像与应用包。若选择联网自行构建，跳过导入步骤，执行 `docker compose -f compose.yaml build studio`。自行构建时以本次生成的镜像 ID 和软件清单为准。两种方式均须确认镜像准备成功后再设置密钥文件权限。

```bash
groupId=$(docker run --rm --pull never --network none --entrypoint id "$image" -g)
chown "root:$groupId" "$STUDIO_SECRETS/siteKey" "$STUDIO_SECRETS/initialPassword"
chmod 0440 "$STUDIO_SECRETS/siteKey" "$STUDIO_SECRETS/initialPassword"
```

上述属组设置适用于常规 Linux rootful Docker。macOS Docker Desktop 实测在当前用户持有的 0700 目录内使用 0440 文件即可，无需在 Mac 上执行 Linux 的 `chown` 步骤。使用 rootless、用户命名空间重映射或 SELinux 时按宿主映射配置挂载，使容器内 `bun` 用户可读，其他不相关用户不可读。禁止通过全局可读权限排障。Compose 文件型 secret 依赖宿主权限，需另行保护宿主磁盘。

| 参数 | 含义与约束 |
|---|---|
| `TOONFLOW_MULTI_TENANT_SECRET_FILE` | 容器内 `/run/secrets/siteKey`。32 个随机字节的标准 Base64，长期保持一致。和 `TOONFLOW_MULTI_TENANT_SECRET` 二选一 |
| `TOONFLOW_ADMIN_USER`、`TOONFLOW_ADMIN_PASSWORD_FILE` | 首次管理员账号 1–64 个非空白字符。初始口令 12–128 个字符、单行。不要再同时传 `TOONFLOW_ADMIN_PASSWORD` |
| `TOONFLOW_DATA_DIR` | 样例为 `/app/data`，挂载命名卷 `studioData`。包含启动配置、SQLite、项目和已安装扩展等 |
| `TOONFLOW_MODE`、`TOONFLOW_SERVER_LOOPBACK` | 企业服务固定 `multiTenant`。原生运行默认回环。样例容器内显式设 `0` 以接收端口映射，宿主仍只发布到 `127.0.0.1` |
| `TOONFLOW_SERVER_PORT` | 容器内部固定 10888。宿主端口由 `STUDIO_PORT` 指定，变更后同步替换代理中的两处上游端口 |

站点主密钥用于保护供应商等敏感配置，需单独托管和演练恢复。它不加密所有项目文件。丢失主密钥可能导致已有凭据无法解密，重新生成无法恢复原密文。不要在工单、命令历史、镜像层或日志中记录密钥和明文密码。

### 4.2 首启与 HTTPS 入口

```bash
docker compose -f compose.yaml -f bootstrap.yaml up -d --no-build --pull never
docker compose -f compose.yaml -f bootstrap.yaml ps
curl -fsS "http://127.0.0.1:$STUDIO_PORT/api/multiTenant/ready"
docker compose -f compose.yaml -f bootstrap.yaml exec -T studio cat /app/data/startup.json | jq -er '.adminPath'
```

等待健康检查通过后继续。最后一条只在可信终端执行，结果形如 `/<32位小写十六进制>`。后台路径作为敏感运维信息保存，禁止写入公开链接、访问日志和交付截图。成员从域名根路径登录，管理员使用同一域名加后台路径，两个登录入口的会话相互独立。

将 `ingress.conf` 作为 Nginx 的 `http` 块片段部署。替换域名、证书路径、示例网段 `192.0.2.0/24` 及上游端口。多层代理只信任明确指定的前置代理，核实网关实际识别的客户端地址。保持 Host、原始路径与同源请求，避免改写成子路径。按客户容量调整 1 GiB 请求上限、登录限流和流式读取超时。执行 `nginx -t` 通过后按变更流程加载，验证管理网可达、普通网段被拒绝。不要公开容器内网地址。

1. 用密码库安全交接初始口令。管理员在 HTTPS 后台登录，使用账号菜单的「修改密码」，重新登录确认新密码有效。初始口令后续不再用于重置。
2. 在尚未开放成员访问时切换为常态配置，保留已有卷和主密钥。核实挂载中不再包含 `initialPassword`，将初始口令在密码管理系统中标为失效。

```bash
docker compose -f compose.yaml up -d --no-build --pull never --force-recreate
docker compose -f compose.yaml ps
curl -fsS "http://127.0.0.1:$STUDIO_PORT/api/multiTenant/ready"
```

3. 再次登录并确认管理路径、账号和站点状态保持一致。不要依赖启动环境变量找回管理员密码。上线前指定凭据托管人、双人审批和恢复演练流程，本版未提供遗忘密码的自助找回。

### 4.3 无容器时的单机试运行

准备 Bun 1.4.5、系统 FFmpeg 和独立非特权账号。该账号需能读取发行目录及两个密钥文件，并能写入单独的数据目录。以下命令在解包后的 `enterprise/` 目录执行，使用独立空目录，不能与容器共用正在运行的站点。

```bash
export NODE_ENV=production
export TOONFLOW_DATA_DIR=/srv/studioa/nativeData
export TOONFLOW_SERVER_PORT=10888
export TOONFLOW_MULTI_TENANT_SECRET_FILE="$STUDIO_SECRETS/siteKey"
TOONFLOW_ADMIN_USER="$STUDIO_ADMIN" \
TOONFLOW_ADMIN_PASSWORD_FILE="$STUDIO_SECRETS/initialPassword" \
bun --no-env-file build/server/index.js
```

首启完成并改密后，正常停止进程，仅执行 `bun --no-env-file build/server/index.js`，保留上面四个导出变量。正式托管需由服务管理器提供等效的非特权运行、只读程序目录、受限出口、日志和重启策略。

## 五、客户配置与业务验收路径

| 顺序 | 执行人 | 操作与验收证据 |
|---|---|---|
| 1 | 客户管理员 | 设置客户名称、已授权 Logo、登录图和公告。以无痕窗口核对标题、图标、开源声明、支持联系人和无自助注册入口。首次登录前默认为「企业创作工作台」 |
| 2 | 组织管理员 | 分别创建两个普通成员，分属两个项目。指定可共享项目和成员操作范围。验证对方私有项目不可见、分享后按授权访问、禁用后无法继续使用 |
| 3 | 模型管理员 | 在「供应商管理」手填兼容的文本服务协议、API 地址、凭据和模型 ID。图像、音频和视频按需导入经审核的媒体供应商文件或源码。确认凭据只保存在受控服务端 |
| 4 | 模型管理员 | 在「模型路由」新增公开模型名，指定本站目标和必要的备用模型。核实文本、图片、视频的实际用途及可用范围。无上游时不应承诺开箱生成 |
| 5 | 成本负责人 | 在「模型定价」「账户余额」配置内部计量单位、价格和可用预算。检查「充值与支付」保持关闭，不安装未审批的支付驱动。用「任务记录」核对成功、失败、取消和超时的费用，异常须能追溯 |
| 6 | 创作负责人 | 使用有授权的非敏感样片，完成建项目、导入文本、生成分镜与图片、生成短视频、导出和重新打开。记录模型版本、耗时、失败信息和费用，保留脱敏验收样本 |

对外部供应商要求最小权限的独立 API Key、额度上限和可撤销机制。确认服务商是否缓存输入、是否用于训练以及数据处理地域。跨团队共用路由不意味着可以跨项目读取数据。若客户要求严格隔离不同业务部门的模型密钥和账单，需要按需求增设独立站点或另行开发授权策略。

### 商业授权与数据合规

- 原项目采用 [MIT 许可](https://github.com/HBAI-Ltd/Toonflow-app/blob/v2.1.0/LICENSE)，交付软件副本或实质部分时保留原版权及许可文本。品牌、商标、素材、字体和模型权重逐项核权。合同中明确上游组件、定制代码、客户数据和生成作品各自的权利边界，避免承诺对上游享有独占权。
- `thirdParty.json` 来自 Bun 隔离安装目录，包含开发依赖。`openSource.txt` 汇总可识别的许可文件及节点声明。正式交付按实际镜像和运行包复核依赖、补齐缺失声明、生成最终软件物料清单并留存审计结果。对基础系统、Bun、字体、WASM、插件、模型和自定义代码单独审查。
- MP3 编码库 [@breezystack/lamejs 1.2.7 对应源码](https://github.com/shijinyu/lamejs/tree/1fb0ef5fa177413107e2e107d054a9b994e3f79c) 按 [LGPL v3](https://opensource.org/license/lgpl-3-0) 复核。服务端以独立目录 `build/server/node_modules/@breezystack/lamejs` 加载，保留替换能力。正式分发前应按交付方式备齐对应源码、修改说明和必要的替换或重链接材料，合同保留相应权利。仅附网址和许可文本不足以证明全部义务已履行。
- 核对最终镜像的 [FFmpeg 构建选项和许可](https://ffmpeg.org/legal.html)，保存 `ffmpeg -version`、`ffmpeg -buildconf`、系统包版本、对应源码获取及分发材料。选装 [RVM](https://github.com/PeterL1n/RobustVideoMatting)、[STTN 发布来源](https://github.com/KKenny0/videowipe) 等模型前区分代码、权重和训练数据权利。许可不明的功能不得列入商用合同或预装清单。
- 中国境内交付时，按实际服务对象核对[《生成式人工智能服务管理暂行办法》第二条](https://www.cac.gov.cn/2023-07/13/c_1690898327029107.htm)。企业内部研发应用且未向境内公众提供服务的情形与公众服务适用范围不同。涉及对外开放、生成内容发布传播或代运营时，重新评估[人工智能生成合成内容标识办法](https://www.cac.gov.cn/2025-03/14/c_1743654684782215.htm)、备案或登记、内容审核、投诉处置和个人信息保护等要求。未经评估不得把内网站点直接改为公众服务。
- 明确肖像、声音、剧本和素材的授权来源，确定存储、备份、访问审计、数据导出及合同终止后的处置责任。涉及个人信息或数据跨境时由客户法务结合实际数据流确认。本文用于工程评估，不能替代法律意见。

## 六、运维、备份与升级

E1.6 已配套[企业运维及客户交接手册](./enterpriseOperations.md)。四服务单机站点可用发行包中的 `enterpriseOps.js` 采集状态、告警、自动停机备份、隔离升级和回退。首次部署与 E1.5 手工迁移仍按本节处理。使用配置卷模式的站点请按运维手册管理该项目，避免用基础配置重建。

### 6.1 运营观察与异常处理

监控 `GET /api/multiTenant/ready` 的 HTTP 状态和响应时间。健康检查覆盖站点就绪、数据库与项目存储探测，模型端点是否可用需要另行验证。建立磁盘和临时空间水位、错误率、供应商延迟、任务消耗、余额、证书到期和备份失败告警。由客户确认告警阈值与值班人。

| 现象 | 优先排查 |
|---|---|
| 服务启动失败或提示主密钥无效 | 检查密钥文件挂载、属组、Base64 格式及来源是否重复。使用同一把已托管主密钥，禁止重新生成覆盖 |
| 提示未配置管理员或重启后出现空站 | 核对 Compose 项目名、卷名和数据路径。先停止错误实例，确认已挂载正确卷，再判断是否确属新站 |
| 登录失败、401 或 403 | 区分成员根路径与管理路径，检查 Host、Origin、Referer、HTTPS、安全 Cookie 和管理来源网段。自助注册被拒绝属于预期 |
| 就绪返回 503 | 检查磁盘、目录权限、数据库、存储连通性和模块迁移状态。保留原始数据，先隔离流量再处理 |
| 能登录但没有模型或生成失败 | 排查供应商、路由、定价、额度、出口策略、证书链、上游状态及任务记录。禁用未经批准的回退目标 |
| 大文件上传失败或长任务中断 | 核对反向代理请求上限、流式缓冲、超时、临时空间和 FFmpeg / FFprobe 可用性 |

日志按最小必要原则留存，禁止记录完整管理路径、会话 Cookie、模型凭据、初始口令和客户原文。样例入口关闭原始访问日志，正式环境接入脱敏审计，保留账号变更、授权、供应商切换、计费调整及发布记录。事故发生时先隔离入口、保全证据、评估影响，再按约定通知客户。

### 样片完整性与容量

工作区模块 1.6.1 继续使用数据版本 6。提审时选择本项目最多 32 张已登记图片，单张不超过 32 MiB，单份 MP4 不超过 128 MiB。审批通过和导出时会复核样片、图片内容及提审时的版本信息。退回仍可用于处理损坏的待审稿。校验通过仅表示本次核对一致，交接媒体时仍应逐项比对清单 SHA-256。

- HTTP 409 表示文件正在使用或提交内容有变化。先刷新审阅状态，核对文件及授权。确有变化时恢复正确版本或退回重提。
- HTTP 429 且提示素材处理繁忙时，待已有请求完成再试。单个工作区模块实例为提审、图片入库、复制及团队预览合计预留最多 256 MiB 的原文件缓冲额度。每次提审按 128 MiB 计，每次图片操作按 32 MiB 计。核对已有文件时分块读取。此额度不含转码、存储驱动、运行时和其他请求的内存。
- 此处的文件锁和缓冲额度仅在单进程内生效。多实例、共享存储和外部直接改写文件须单独评估。生产前应在目标机记录实际并发数、媒体大小、操作耗时、内存峰值和拒绝数。

### 6.2 备份与恢复演练

建议试点从每日备份、升级前额外快照开始。由客户签定最大可接受数据损失时间（RPO）及恢复耗时（RTO），以实测结果为准。以下示例适用于本地单卷部署。在维护窗口阻止新写入，确认没有进行中的生成、导入和转码任务，用常态 Compose 维护原站。备份目录放在独立的加密存储中。

```bash
(
  set -eu
  umask 077
  backup="/srv/studioBackups/$COMPOSE_PROJECT_NAME/$(date -u +%Y%m%dT%H%M%SZ)"
  mkdir -p "$(dirname "$backup")"
  mkdir "$backup"
  docker compose -f compose.yaml stop studio
  docker compose -f compose.yaml cp -a studio:/app/data "$backup/data"
  docker compose -f compose.yaml start studio
  tar -C "$backup" -czf "$backup/data.tar.gz" data
  (cd "$backup" && sha256sum data.tar.gz > data.tar.gz.sha256)
)
```

如果复制失败，原站可能仍停机。确认挂载和原数据完好后再恢复服务，核对就绪接口，排查原因并重做备份。同步保存发行包、镜像摘要、配置版本和脱敏操作记录。主密钥另库存放，限制备份读取权限。若另接 MySQL、OSS 或独立项目路径，需要同一业务时点的数据库和对象版本快照，单卷复制无法覆盖外部数据。

**恢复演练**　新建隔离网络、不同项目名和新空卷，禁止访问生产数据库、生产对象存储与真实扣费服务。先验证备份摘要，恢复数据到空卷并核对文件归属，再用原版本镜像、对应主密钥及常态配置启动。不得在生产目录原地解压。检查账号、项目、素材抽样摘要、模型配置可解密、权限和账务一致性，记录实际快照时间、数据损失窗口与恢复耗时。

**会话隔离**　浏览器 Cookie 不按端口分隔。实测在同一主机换端口恢复时，备份里的有效会话仍能访问副本。演练应使用独立主机名、网络及浏览器配置。恢复后先核对备份时点以来的改密、账号停用、团队和项目授权变更。若需收回旧会话，完成账号安全处置并验证旧会话失效后再开放访问。

以下示例仅适用于本手册的单卷备份。先从可信来源加载匹配镜像，准备对应的主密钥和隔离网络，替换备份目录、空闲端口、恢复项目名和密钥目录。恢复目录中只需要主密钥。示例在全新项目上创建容器，确认卷为空后再以 `bun` 用户解包。命令失败时保留卷查明原因，禁止覆盖原卷。

```bash
(
  set -eu
  export COMPOSE_PROJECT_NAME=studioarestore STUDIO_PORT=10889
  export STUDIO_SECRETS=/srv/studioarestore/secrets
  backup=/srv/studioBackups/studioa/替换为快照时间
  (cd "$backup" && sha256sum -c data.tar.gz.sha256)
  test -z "$(docker ps -aq --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME")"
  test -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME")"
  image="$COMPOSE_PROJECT_NAME/studio:2.1.0"
  docker tag "$(jq -er '"studioenterprise/studio:\(.appVersion)-\(.sourceRevision[:8])-\(.changesSha256[:8])-\((.licenseId // "internal")[:8])"' release.json)" "$image"
  docker compose -f compose.yaml create --no-build --pull never studio
  container=$(docker compose -f compose.yaml ps -aq studio)
  volume=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' "$container")
  test -n "$volume"
  docker run --rm --pull never -i --network none --user bun --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true --mount "type=volume,source=$volume,target=/app/data" \
    --entrypoint sh "$image" -ec 'test -z "$(ls -A /app/data)"
      tar --no-same-owner --keep-old-files --strip-components=1 -xzf - -C /app/data
      sha256sum /app/data/startup.json /app/data/multiTenant/multiTenant.sqlite' < "$backup/data.tar.gz"
)
```

在首次启动前核对输出摘要与备份对应文件一致。确认恢复环境已隔离后，使用同一恢复项目名、端口和密钥目录，在独立终端启动。

```bash
export COMPOSE_PROJECT_NAME=studioarestore STUDIO_PORT=10889
export STUDIO_SECRETS=/srv/studioarestore/secrets
docker compose -f compose.yaml up -d --no-build --pull never --wait --wait-timeout 120
curl -fsS "http://127.0.0.1:$STUDIO_PORT/api/multiTenant/ready"
```

**升级与回退**　先在恢复副本演练新版本和新增迁移，核对插件与模型兼容性。正式切换前冻结写入、留存完整快照，记录旧版本镜像摘要和密钥版本。新版本以单实例启动，重新核对就绪、登录、任务与账务，再放开流量。若迁移失败、凭据无法解密、权限异常或账务不一致，立即关闭写入口，保留故障副本，切回旧镜像与同一时点的升级前副本。禁止用旧程序直接打开已升级的库。切换后已有新增写入时先核对差异并由客户决定补录或恢复边界。

**数据保护**　不要使用带卷删除的停止命令。未经客户就环境、范围和影响明确授权，禁止删除线上 OSS 文件、对象版本、数据库、表或任何记录，禁止通过回滚、自动清理或迁移间接执行删除。

### 6.3 E1.5 单机 MySQL 与 Garage

面向一个应用实例，数据面使用独立 Docker 内网。MySQL、Garage 不向宿主发布端口。集中数据库与对象存储均在同一台主机上，仍有单机故障风险。MySQL 和 Garage 的应用连接仅在该内网联调，跨主机部署需配置可信 TLS、访问控制和独立备份。禁止将该网络接入不受信容器。

**交付前提**　使用 Linux amd64、Bash、Compose v2 和已验证的应用镜像。单独准备 `infrastructure.yaml` 和 `gateway.yaml` 指定摘要的 MySQL 8.0.46、Garage 2.1.0、Nginx 镜像。应用镜像归档不包含三项基础服务。断网交付前验证本地镜像引用、摘要和再分发材料。迁移采用内置管理入口，保留源库及源文件。下列新建步骤只供空的基础设施使用。恢复旧卷时直接跳到 6.5。

从已解包的 `enterprise/` 进入。先按第四节准备主密钥、应用镜像和站点，完成首启交接，或在隔离环境恢复单卷备份。记录原项目名及密钥目录。配置示例采用原项目名 `studioa`。在同一 Bash 会话定义以下函数，重新打开终端时重新加载。

```bash
set -eu
umask 077
export COMPOSE_PROJECT_NAME=studioa STUDIO_PORT=10888 STUDIO_TLS_PORT=8443
export STUDIO_SECRETS=/srv/studioa/secrets
studioCompose() { docker compose -f compose.yaml -f infrastructure.yaml "$@"; }
gatewayCompose() { docker compose -f compose.yaml -f infrastructure.yaml -f gateway.yaml "$@"; }
garageCtl() { studioCompose exec -T -e RUST_LOG=error garage /garage "$@"; }
```

**初始化**　以下操作会创建全新的基础服务。先检查无同名服务和数据卷。仅新建时执行一次。MySQL 跳过镜像通用初始化脚本，空库初始化期间仅有本地套接字管理员可用。禁止在未设置管理员密码前接入业务。失败时保留现场，确认执行到哪一步再处理。

```bash
(
set -euC
test -z "$(docker volume ls -q --filter name="${COMPOSE_PROJECT_NAME}_mysqlData")"
test -z "$(docker volume ls -q --filter name="${COMPOSE_PROJECT_NAME}_garageData")"
openssl rand -hex 32 > "$STUDIO_SECRETS/garageRpc"
openssl rand -hex 30 > "$STUDIO_SECRETS/mysqlRoot"
openssl rand -hex 28 > "$STUDIO_SECRETS/databasePassword"
chmod 0600 "$STUDIO_SECRETS/garageRpc"
# Linux rootful Docker 以 UID 1000 挂载，Docker Desktop 先核对映射
chown 1000:1000 "$STUDIO_SECRETS/garageRpc"
studioCompose config --quiet
studioCompose create --no-build --pull never mysql garage
docker run --rm --network none --pull never --read-only --cap-drop ALL --cap-add CHOWN --user 0 \
  -v "${COMPOSE_PROJECT_NAME}_garageData:/garage" --entrypoint sh "$COMPOSE_PROJECT_NAME/studio:2.1.0" \
  -ec 'test -z "$(ls -A /garage)" && chown 1000:1000 /garage'
studioCompose run --rm --no-deps mysql --initialize-insecure
studioCompose start mysql garage
studioCompose exec -T mysql mysqladmin -S /tmp/mysql.sock -uroot --wait=30 ping
printf "ALTER USER 'root'@'localhost' IDENTIFIED BY '%s';\nCREATE DATABASE studio CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;\nCREATE USER 'studio'@'%%' IDENTIFIED BY '%s';\nGRANT SELECT, INSERT, UPDATE, CREATE, ALTER, INDEX, REFERENCES ON studio.* TO 'studio'@'%%';\nSELECT version();\n" "$(cat "$STUDIO_SECRETS/mysqlRoot")" "$(cat "$STUDIO_SECRETS/databasePassword")" | studioCompose exec -T mysql mysql -S /tmp/mysql.sock -uroot
nodeId=$(garageCtl status | awk '/NO ROLE ASSIGNED/ {print $1}')
test -n "$nodeId"
garageCtl layout assign -z local -c 5G "$nodeId"
garageCtl layout apply --version 1
garageCtl bucket create studio
set -C
garageCtl key create studio > "$STUDIO_SECRETS/garageKey"
garageCtl bucket allow --read --write --key studio studio > /dev/null
garageCtl status
)
```

Garage 在此使用单节点、一个副本、5 GB 示例布局。按实际可用磁盘决定布局和告警阈值。桶不开放匿名访问。密钥保存在受控的 `garageKey` 文件内。数据库业务账号按本次迁移与读写授予权限，未授予删除或删表权限。需要删除的功能或后续迁移须另行评估并单独授权。参考 [MySQL 初始化说明](https://dev.mysql.com/doc/refman/8.0/en/data-directory-initialization.html) 和 [Garage 单节点配置](https://garagehq.deuxfleurs.fr/documentation/quick-start/)。

**迁移顺序**

1. 停止业务写入并完成备份。使用 `studioCompose up -d --no-build --pull never --no-deps studio` 接入内网，确认应用仍读原数据。迁移期间只在本机受控回环或受保护的管理入口操作。不要在未加密的远程 HTTP 上录入凭据。
2. 管理后台「平台设置 → 数据库」选 MySQL，主机 `mysql`，端口 `3306`，库名及账号均为 `studio`，口令来自 `databasePassword`。选择「迁移到这里」。记录成功行数及跳过表，确认无差异后执行 `studioCompose restart studio`。后台核对当前驱动已为 MySQL，待重启标记消失。
3. 「文件存储」选 Garage，S3 API 地址 `http://garage:3900`，区域 `garage`，桶名 `studio`，前缀留空。填写 `garageKey` 中的 Key ID、Secret key。选择迁移，确认冲突为零、文件全部核对完成，再重启应用。通过 `garageCtl bucket info studio` 核对数量，复查实际图片、样片和交付清单。仅保存配置不会复制业务数据。
4. 任一步失败均暂停切换。禁止清空目标重试。数据库部分写入后，保留失败库并另备空库。发生对象同名冲突时核对内容、前缀和归属。不要复用同一桶中相互包含的前缀。主密钥和数据库凭据分开托管，`startup.json` 及其备份按密钥材料保护。

### 6.4 HTTPS 入口与监控

`gateway.yaml` 需要 Compose 支持 [!reset](https://docs.docker.com/reference/compose-file/merge/)。启用后移除应用的 HTTP 端口映射，Nginx 仅发布宿主回环 HTTPS 端口。准备符合访问域名的证书和私钥。Linux 上让容器 UID 101 可读网关配置和证书，限制私钥读取。下面是本机模板，默认拒绝从宿主访问管理路径。企业管理网段需按可信代理与实际来源单独配置，不能把 Docker 网关地址当成管理员身份。

```bash
(
set -euC
sed -e 's/listen 443 ssl/listen 8443 ssl/' -e 's/studio.example.com/localhost/' \
  -e 's/127.0.0.1:10888/studio:10888/g' -e '/allow 192.0.2.0/d' ingress.conf > "$STUDIO_SECRETS/gateway.conf"
chown root:101 "$STUDIO_SECRETS"/{studio.key,studio.crt,gateway.conf}
chmod 0440 "$STUDIO_SECRETS"/{studio.key,studio.crt,gateway.conf}
gatewayCompose config --format json | jq -e '(.services.studio.ports // []) | length == 0'
gatewayCompose run --rm --no-deps gateway -t
gatewayCompose up -d --no-build --pull never --wait --wait-timeout 180
gatewayCompose ps
)
```

后续使用 `gatewayCompose` 管理整个站点。只用基础配置执行 up 可能重新发布明文端口。重建应用容器后，重启网关以重新解析服务地址。检查 HTTPS 证书、登录 Cookie 的 Secure 属性、普通入口对管理路径返回 403、数据端口没有宿主映射。[Nginx 访问控制](https://nginx.org/en/docs/http/ngx_http_access_module.html) 依据真实连接来源配置。

监控 HTTPS 下的 `/api/multiTenant/ready`、容器健康、磁盘、MySQL 连接和 `garageCtl status`。503 时暂停写入流量，分别检查数据库、对象存储、服务发现和权限。依赖恢复后连续确认就绪及已知清单，不凭容器运行状态恢复流量。迁移完成前或故障时不要让应用回退到本地 SQLite 或旧项目目录。

### 6.5 三卷停机备份与恢复

仅适用于本节的单节点 Compose，三卷都由同一项目创建，使用默认容器名和相同数据库、Garage、应用镜像。此操作包含整个数据卷，不能对运行中的 MySQL 直接打包。参考 [Docker 卷备份](https://docs.docker.com/engine/storage/volumes/) 与 [MySQL 备份方法](https://dev.mysql.com/doc/refman/8.0/en/backup-methods.html)。外部托管存储或多节点集群需使用对应的一致性备份流程。

**备份**　暂停任务并封闭写入口。使用 6.3 的 Bash 函数及实际环境变量，预先创建受控加密备份父目录。若未启用网关，省去网关操作，使用 studioCompose。只有所有数据服务正常退出时才打包。失败时保留各卷和失败归档，先检查停机状态和原因。

```bash
export backup="/srv/studioBackups/$COMPOSE_PROJECT_NAME/$(date -u +%Y%m%dT%H%M%SZ)"
(
set -euC
umask 077
mkdir "$backup"
image="$COMPOSE_PROJECT_NAME/studio:2.1.0"
date -u
gatewayCompose stop gateway
gatewayCompose stop studio
gatewayCompose stop mysql garage
docker inspect -f '{{.Name}} {{.State.Status}} {{.State.ExitCode}}' "$COMPOSE_PROJECT_NAME-studio-1" "$COMPOSE_PROJECT_NAME-mysql-1" "$COMPOSE_PROJECT_NAME-garage-1"
for service in studio mysql garage; do
  test "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$COMPOSE_PROJECT_NAME-$service-1")" = "exited 0"
done
for part in studioData mysqlData garageData; do
  volume="${COMPOSE_PROJECT_NAME}_$part"
  test "$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$volume")" = "$COMPOSE_PROJECT_NAME"
  docker run --rm --pull never --network none --user 0 --read-only --cap-drop ALL --cap-add DAC_OVERRIDE --security-opt no-new-privileges:true --mount "type=volume,source=$volume,target=/source,readonly" --entrypoint tar "$image" --numeric-owner --sparse -czf - -C /source . > "$backup/$part.tar.gz"
done
docker inspect -f '{{.Config.Image}} {{.Image}}' "$COMPOSE_PROJECT_NAME-studio-1" "$COMPOSE_PROJECT_NAME-mysql-1" "$COMPOSE_PROJECT_NAME-garage-1" > "$backup/images.txt"
(cd "$backup" && sha256sum studioData.tar.gz mysqlData.tar.gz garageData.tar.gz images.txt > checksums.txt && ls -lh)
date -u
gatewayCompose start mysql garage
gatewayCompose start studio gateway
)
```

保留 `backup` 路径、可信摘要、发行包和部署配置版本。主密钥、Garage RPC 密钥、证书、数据库及桶凭据另库存放，恢复时需要原密钥版本。快照含账号会话、启动凭据及业务内容，禁止随发行包分发。归档摘要只能发现内容变化，交接时另用可信渠道确认来源。

**恢复**　仅在封闭网络、全新项目、全新空卷操作。已加载完全相同镜像，使用同版本编排文件，按 6.3 定义函数，`backup` 指向同一时点的完整备份。恢复站密钥目录包含原 siteKey 和 garageRpc。禁止重新初始化数据库、重新分配 Garage 布局或复用原服务名以外的外部地址。

```bash
(
set -eu
export COMPOSE_PROJECT_NAME=studioarestore STUDIO_PORT=10889
export STUDIO_SECRETS=/srv/studioarestore/secrets
export ORIGIN="http://127.0.0.1:$STUDIO_PORT"
(cd "$backup" && sha256sum -c checksums.txt)
test -z "$(docker volume ls -q --filter name="$COMPOSE_PROJECT_NAME")"
test -z "$(docker ps -aq --filter label=com.docker.compose.project="$COMPOSE_PROJECT_NAME")"
image="$COMPOSE_PROJECT_NAME/studio:2.1.0"
test -z "$(docker image ls -q "$image")"
docker tag "$(awk 'NR==1 {print $2}' "$backup/images.txt")" "$image"
studioCompose create --no-build --pull never studio
for service in studio mysql garage; do
  actual=$(docker inspect -f '{{.Image}}' "$COMPOSE_PROJECT_NAME-$service-1")
  grep -Fq " $actual" "$backup/images.txt"
done
date -u
for part in studioData mysqlData garageData; do
  volume="${COMPOSE_PROJECT_NAME}_$part"
  test "$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$volume")" = "$COMPOSE_PROJECT_NAME"
  docker run --rm --pull never -i --network none --user 0 --read-only --cap-drop ALL --cap-add DAC_OVERRIDE --cap-add CHOWN --cap-add FOWNER --security-opt no-new-privileges:true --mount "type=volume,source=$volume,target=/restore" --entrypoint sh "$image" -ec 'test -z "$(ls -A /restore)"; tar --numeric-owner --same-owner --keep-old-files -xzpf - -C /restore' < "$backup/$part.tar.gz"
done
studioCompose start mysql garage
studioCompose start studio
curl --retry 30 --retry-delay 2 --retry-all-errors -fsS "$ORIGIN/api/multiTenant/ready"; echo
date -u
)
```

核对原快照时点的账号、权限、项目、样片状态、媒体摘要和余额。恢复核验结束后用恢复项目变量停止恢复站，保留卷。恢复站不要直接对客户开放，先核对快照之后的授权变动和已撤销会话，按 6.4 重新配置 HTTPS 与入口策略。升级失败时优先用这套方法恢复升级前的完整快照，评估停机窗口和新增业务数据差异后再回切。

## 七、生产准入与最终建议

### 7.1 本地验证记录

#### 2026-12-25 · E1.5 单机基础设施

在独立站点把 SQLite 的 40 张业务表、83 行数据迁入 MySQL 8.0.46，文件迁入 Garage 2.1.0 的独立桶，163 项共 40,997,144 字节。两次迁移均未跳过数据。已验同名写入冲突、既有样片审批及导出、三卷停机恢复、两种依赖故障及恢复、HTTPS 登录和后台访问限制。临时自签名证书仅限本机联调。未签收真实模型与供应商扣费、客户网络、持续大文件压力、多机容灾和再分发许可。

#### 2026-12-20 · 51faf988 企业候选版

本轮在 macOS x64、Docker Desktop Linux amd64 上使用独立项目、密钥和 SQLite 卷。未切换原站。镜像归档 SHA-256 为 `efe008096493a431d9513030bdb0c47d2f5cb68066fe9bd09e424f1b041e8b9d`。应用归档含本手册，摘要见随包的 `enterprise.tar.gz.sha256`。

| 项目 | 实测结果及边界 |
|---|---|
| 安装 | Server 类型检查、企业应用打包、镜像构建、导出、校验及导入通过。9 个节点、12 个多租户模块。管理员改密后撤下初始口令并重建，常态进程 UID 1000、只读根、丢弃全部 capabilities，只发布回环端口 |
| 权限 | 管理员和 3 个成员分别登录。匿名读取设置 401，自助注册及跨来源会话 403。队长创建两集项目，只共享第二集。协作成员入组后仅看到第二集，组外成员看不到两集。恢复副本撤销共享后，协作成员共享列表归零。禁用后旧会话失效，登录提示账号已禁用，随后重新启用。未覆盖并发撤权、直链和在途写入 |
| 团队媒体 | 协作成员新建“分镜·协作稿”。通用设置的节点菜单显示“视频”后，经视频节点上传 4 秒 H.264/AAC 文件，提取 MP3 并截出前 2 秒。刷新后两个视频节点和一个音频节点均保留。画布通用上传菜单的自动化文件选择失败，需单独复核。短片取自随包图片和合成音轨，未调用生成模型 |
| 运行依赖 | FFmpeg 7.1.6 成功烧录中文字幕，日志命中 Noto CJK。Whisper 源码校验、编译、CLI 帮助和许可通过，未加载权重实测转写。Linux 内 anydoc WASM 可将中文 CSV 转为 Markdown，未验大文档 |
| 恢复 | 首份备份恢复至空卷后，管理员用新密码登录，队长重开协作画布成功。第二份带媒体快照含 1 名管理员、3 名成员、1 个两人团队、2 个项目。SQLite 快速检查正常。恢复至断网新卷，启动前数据库、配置及 8 个项目文件摘要一致，就绪 200，启动后 8 个文件仍一致。FFprobe 确认原视频 4 秒、片段 2 秒、MP3 约 4.05 秒，路径均匹配画布引用。未验证非零余额与在途扣费 |
| 升级及回退 | 12 月 18 日旧站快照分别恢复至两个断网新卷。新版升级副本和旧镜像回退副本就绪均为 200，SQLite 快速检查均正常。旧快照只有管理员，仍需带历史项目及账务的升级演练 |
| 许可初核 | 983 项构建机依赖中，4 个 @stream-markdown 包、async、khroma、suncalc 按对应版本的许可文件补录，format 按旧式 licenses 字段记录并附说明。FFmpeg 启用了 `--enable-gpl`，镜像含 x264 和 x265。根据[官方许可说明](https://ffmpeg.org/legal.html)复核对应源码交付及编解码器适用条件。仍需核对实际分发范围、模型及素材权利并签收 |
| 待验 | 尚缺授权模型连接配置与预算。剧本到成片、多人同时编辑、异常计费、供应商回单、客户网络与容量、签名及正式许可审查待验。未对外发布 |

#### 2026-12-18 · cc45e7a8 历史记录

基线为 v2.1.0。2026-12-18 在 macOS x64 原生环境及 Docker Desktop 的 Linux amd64 环境手动核验。Docker Engine 24.0.7，Compose v2.23.3，Bun 1.4.5。两个容器站点均使用独立本地卷和 SQLite，目标客户环境仍需单独签收。

| 验证范围 | 结果 |
|---|---|
| 构建与类型 | `bun run build:enterprise` 通过。服务端、Web、多租户基座、账号、市场和模型模块既有类型检查通过。前端构建仍提示部分大文件及 3D 相关依赖的浏览器兼容处理，需在目标浏览器验证 |
| 发行物 | SHA-256 校验通过，包在仓库外解压后成功创建独立站点。包内未发现站点数据库、初始口令、主密钥或单机部署入口文件 |
| 启动保护 | 缺主密钥、新站缺初始管理员、指定单机模式、指定 `--deploy` 均以非零状态退出。已创建管理员的站点无需再传初始口令即可启动 |
| HTTP 和浏览器 | 就绪和会话返回 200，会话显示企业版、注册关闭、社区为本站。匿名读取设置 401，自助注册和跨来源会话请求 403。模块清单及开源声明返回 200。浏览器可见企业名称、图标、登录表单和开源声明，无注册入口 |
| 容器启动 | 发行包内的配方成功构建。首次启动、撤下初始口令后的容器重建、停机备份后的重启均为 healthy。常态容器只挂载主密钥和持久卷，进程 UID 为 1000，根文件系统只读，丢弃全部 Linux capabilities，宿主只发布回环端口 |
| HTTPS 和访问控制 | Nginx 1.30.9 对原模板执行 `nginx -t` 通过。实跑时使用临时证书，容器间上游改为 `studio:10888`。HTTPS 首页与就绪接口返回 200，后台允许来源返回 200，非管理来源返回 403。连续 14 次验证码请求中 11 次返回 200，3 次触发 429 |
| 媒体依赖 | FFmpeg 与 FFprobe 7.1.6 可执行。用发行包内一张 WebP 图片通过管道编码，FFprobe 识别为 H.264、320 × 180。该操作未覆盖完整视频生成流程 |
| 镜像及恢复 | 镜像导出、摘要核对、`docker load` 和新项目启动通过。停机复制数据卷，SQLite 快速检查返回 ok，包含 1 个管理员。备份恢复到另一空卷，启动前 SQLite 文件及启动配置的 SHA-256 与原备份一致。恢复站点未挂载初始口令，健康检查和匿名访问策略均通过 |
| 仍需客户验收 | 本次只验证新站数据。未登录管理员后台改密，未接入真实模型、客户数据库和 OSS，未演练业务项目与账务恢复、升级回退、并发压测和全站断网。离线镜像导入成功不代表所有运行期功能均可断网使用 |

### 7.2 上线签字清单

以下均为本次交付建议的生产准入条件。验收记录应包含客户、环境、构建摘要、执行人、日期、预期、实测、证据位置和遗留项负责人。涉及选配功能的项目若不适用，需在合同和验收单注明。

| 必验项 | 通过标准 | 签收角色 |
|---|---|---|
| 制品与许可 | 在受控目标架构构建或导入镜像，核对包、镜像和依赖摘要。第三方许可、对应源码、模型和素材权利清单审核完成 | 发布负责人、法务 |
| 运行边界 | 目标主机完成首次启动、改密、撤下初始挂载和重启。HTTPS、后台网段限制、限流、健康检查、非特权用户及卷权限有效 | 运维、安全 |
| 账号与项目隔离 | 完成管理员和两名成员的真实登录，验证禁用、注销、未授权访问、跨项目文件与协作隔离。自助注册和切回官方渠道均不可用 | 软测、客户管理员 |
| 网络与隐私 | 以实际插件和模型逐项核对浏览器与服务器出站记录。无未批准目的地，凭据和敏感素材未出现在错误响应或日志中 | 网络、安全、数据负责人 |
| 创作与成本 | 第五节样片可生成、导出、重新打开。按约定模型验证超时、失败和重复提交下的任务状态与费用，不出现重复扣费 | 业务、财务、软测 |
| 容量与可恢复性 | 按合同并发、最大素材和持续时长实测，记录延迟分位数、失败率和资源峰值。在独立环境完成备份恢复及升级回退，达到约定 RPO、RTO | 运维、软测 |
| 交接与支持 | 站点资产、监控、密钥托管、支持通道、故障升级流程、维护窗口和数据处置条款由双方确认 | 项目经理、客户负责人 |

### 7.3 实施阶段与范围控制

1. **技术试点**　先选一个创作团队、一条文本路由和一条媒体路由完成闭环。交付运行包、摘要、配置清单和样片验证记录。此阶段使用非敏感样本，禁止承诺未经实测的并发量。
2. **首家客户上线**　完成全部适用必验项及签收，按独立域名、密钥、卷和备份实施。上线观察期核对生成成功率、成本和恢复能力，存在权限、数据或计费异常时暂停扩容。
3. **后续按合同扩展**　客户明确要求后再规划企业 SSO、多因素认证、在线续签与集中审计。多实例部署前需单独验证并发写入、任务协调、数据库迁移和共享存储。公网 SaaS 需另行设计运营及合规方案。

**最终建议**　当前候选版可用于隔离联调。先完成真实创作、计费、权限和目标网络验收，再决定是否进入客户业务试点。生产交付还需完成适用的恢复、容量、许可审查和签收。
