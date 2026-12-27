# 企业版运维与客户交接手册

适用对象是管理单机 Docker 站点的值班员和发布负责人。适用架构为同一 Compose 项目的 studio、mysql、garage、gateway 四个服务，应用与两个数据服务使用各自的本地具名卷。首次安装和从 SQLite 迁移见[部署手册第 6.3 至 6.5 节](./enterpriseDeployment.md#六运维备份与升级)。已有站点先保留可回退的整套快照和发行包。

## 1. 交付前准备

- 应用包包含 `enterpriseOps.js`、两份手册、编排文件和 `release.json`。应用镜像、MySQL、Garage、Nginx 单独交接。记录各自的镜像 ID、版本、架构及来源。离线机器要先加载全部镜像。运维命令不会下载镜像。
- 工具运行在 Docker 宿主机。需要 Bash、Bun、Docker CLI 和支持 `!reset` 的 Compose v2、curl、df。验收环境为 Bun 1.4.5 与 Compose 2.23.3。只在受控运维账号下执行。不要给 Web 容器挂载 Docker 套接字。
- 使用可信渠道交接发行包和快照的 SHA-256。备份内含业务文件、数据库、会话、启动配置和凭据，使用加密磁盘及独立权限。将密钥另行托管。不要将客户数据、日志、快照、证书私钥或运维目录加入发行包或构建上下文。
- 在站点专用的受控主机或隔离网络操作。恢复出来的用户会话可能仍然有效。恢复演练前隔离模型、支付、外部回调与生产存储。禁止并行启动两套指向同一数据卷的应用。

进入已解包的 `enterprise/`，核对工具摘要。下面是 Bash 示例，路径、项目名、证书域名和端口按资产台账替换。目录须提前建好且只允许所有者访问。已有密钥目录不要重新初始化。

```bash
export COMPOSE_PROJECT_NAME=studioa STUDIO_TLS_HOST=localhost STUDIO_TLS_PORT=8443
export STUDIO_SECRETS=/srv/studioa/secrets
export STUDIO_OPS_DIR=/srv/studioOps STUDIO_BACKUP_DIR=/srv/studioBackups
umask 077
mkdir -p "$STUDIO_OPS_DIR" "$STUDIO_BACKUP_DIR"
printf '%s  enterpriseOps.js\n' "$(jq -er .operationsSha256 release.json)" | sha256sum -c -
studioOps() { bun --no-env-file ./enterpriseOps.js "$@"; }
studioOps status
```

使用 `siteKey`、`garageRpc`、`studio.key`、`studio.crt`、`gateway.conf` 五个站点文件。证书须匹配 STUDIO_TLS_HOST。探测固定连接到本机回环，用该域名进行 HTTPS 校验。自签名联调证书须明确受信；企业上线更换为客户信任的证书。使用私有 CA 时按客户策略配置宿主系统信任。禁止关闭证书验证。

## 2. 日常值守与告警

| 命令 | 行为 |
|---|---|
| `studioOps status` | 采集一次。退出码 0 表示本次未触发阈值，2 表示存在告警，1 表示工具执行失败 |
| `studioOps watch` | 持续采集，每轮完成后默认等待 60 秒，Ctrl+C 停止。由客户服务管理器负责拉起 |
| `studioOps backup` | 核对服务、卷与密钥，停机复制三卷，重新启动并等待 HTTPS 就绪，生成清单摘要 |
| `studioOps restore 目录 清单摘要` | 仅恢复到全新项目，使用备份前应用镜像和原依赖版本。用于恢复和版本回退 |
| `studioOps upgrade 目录 清单摘要 目标镜像ID` | 以指定新镜像在全新项目恢复。比对发行包与应用镜像的 release.json，保持基础服务版本一致 |

`$STUDIO_OPS_DIR/$COMPOSE_PROJECT_NAME/status.json` 记录最近一次采样，`events.jsonl` 追加告警变化、恢复和操作记录。记录含宿主账号、项目、时间、操作编号和结果。将事件文件交给客户日志系统，另监控采样时间是否过期、备份成功记录是否超期。默认只输出到本机，未自动开通外发通知或计划任务。日志未做防篡改签名，按合同另行归档。

| 环境变量 | 默认值 | 解释 |
|---|---|---|
| STUDIO_INTERVAL | 60 | 每轮间隔秒数 |
| STUDIO_CPU_PERCENT | 90 | 容器 CPU 百分比，多核时可超过 100 |
| STUDIO_MEMORY_PERCENT | 85 | Docker stats 报告的容器内存百分比 |
| STUDIO_DISK_PERCENT | 85 | 应用卷所在文件系统及宿主备份目录所在盘的使用率。独立的数据库盘和对象存储盘需另设监控 |
| STUDIO_CERT_DAYS | 14 | 本地证书剩余整天数，达到或低于阈值告警 |
| STUDIO_LATENCY_MS | 1500 | HTTPS 就绪请求耗时毫秒数 |

告警时先看四服务状态、数据库连接、Garage 状态与证书。依赖启动后还需要一段时间才能读写。先确认就绪接口稳定返回 200，再核对一份已知样片及账务。不要因探测失败而切到旧库。管理员业务审计继续使用后台操作日志，按账号和结果检索。运维事件另按操作编号追溯，禁止把口令或控制台完整回显贴入工单。

## 3. 冷备份、升级和回退

**备份前**　确认进入维护窗口，无活动生成任务、写入、迁移或其他发布。由一台运维机管理一个项目。运维锁按本机运维目录和项目名生效，不能代替多机协调。建议先核验备份盘剩余空间。启用计划备份前，明确停机时段、保留周期和失败通知方式。

```bash
studioOps backup
```

成功事件含 `dir`、`sha256` 和 `elapsedMs`。归档包括三个 tar.gz、镜像清单、密钥组合摘要和 checksums.txt。将成功事件中的清单摘要独立交接，勿用来源不明的快照自行计算后作为信任依据。备份不自动删除历史文件。失败时会尝试启动站点，仍须手工核对服务。无成功事件、缺清单或非正常停机的快照不得作为已完成备份。异常中断若留下 active.json，先核对 PID、容器、卷及任务，在确认无并发操作后归档该锁文件，保留日志。

**恢复预演**　使用新项目名、独立端口和原主密钥、RPC 密钥。保留原站。以下在已定义 studioOps 的 Bash 会话中执行，提前设置 BACKUP_PATH、MANIFEST_SHA256 和 TARGET_IMAGE_ID。后者必须是匹配当前发行包的完整 `sha256:…` 应用镜像 ID。

```bash
(
  set -eu
  export COMPOSE_PROJECT_NAME=studioaupgrade STUDIO_TLS_PORT=9443
  studioOps upgrade "$BACKUP_PATH" "$MANIFEST_SHA256" "$TARGET_IMAGE_ID"
  studioOps status
)
```

**故障回退**　先冻结新站写入并核对新增数据差异。若原站仍可用，核对恢复时点后由发布负责人决定切回。否则使用升级前的完整快照和原应用镜像，在空项目恢复。

```bash
(
  set -eu
  export COMPOSE_PROJECT_NAME=studioarecovery STUDIO_TLS_PORT=10443
  studioOps restore "$BACKUP_PATH" "$MANIFEST_SHA256"
  studioOps status
)
```

E1.5 手工三卷快照没有密钥版本和网关镜像记录，需人工核对原密钥和网关版本。E1.6 备份增加这两项核对。恢复失败时已有的目标卷、镜像标签和日志保留，排查后另选新项目。不要把旧程序接到升级后的卷。工具不自动改变域名、代理流量或原站状态。切流前必须确认会话撤销、角色、样片、账本、插件与对外调用范围。

### 无宿主目录挂载的环境

在首次恢复或升级命令前设置 `export STUDIO_CONFIG_VOLUMES=1`。工具把站点配置按服务导入三个独立的 Docker 配置卷，服务以只读方式挂载。站点密钥与 Garage RPC 密钥不放进应用镜像。运维目录下的 `compose.json` 是该项目后续管理入口。禁止混用基础编排重新创建此站。

```bash
docker compose -p "$COMPOSE_PROJECT_NAME" -f "$STUDIO_OPS_DIR/$COMPOSE_PROJECT_NAME/compose.json" ps
```

配置卷是首次导入时的副本，修改宿主文件不会自动同步。轮换证书前准备使用新证书的新站，按上述恢复流程验证后切流。配置卷需按生产密钥保护，不能作为额外的数据卷随客户备份分发。配置卷模式仍须另存原文件和密钥版本。

### E1.8 商业交付验收顺序

全程使用授权的隔离站，关闭外部流量并单独保管试点账号。操作前记录恢复点和允许的账号变化，避免把演练成员或旧会话带入生产。以下步骤不需要发起模型调用。

1. **并发占席。** 两个同版应用进程使用独立应用目录、同一试点 MySQL 和对象存储。分别登录后台，核对授权编号和席位数。预留一个席位及两个停用成员，同时从两端启用不同成员，再交换成员与实例重做。每轮应有一个 200、一个 409，刷新后两端启用总数均等于上限。记录成员状态并停止附加进程。两次请求不能证明持续吞吐量。
2. **续签切换。** 从后台抄录站点标识，按部署手册第三节签发新证书。复核客户名、席位、新到期时刻和发行包授权编号。冻结业务写入并冷备份。注意备份完成会自动复机，切换前须再次隔离或停用旧入口。保留旧镜像和快照，进入新包目录，使用新项目名和新端口执行升级。核对站点标识不变、授权编号已更新，原成员状态和占用数量不变。启用新增席位并重新读取计数。TLS 证书须另查有效期。
3. **浏览器流程。** 管理员使用受控入口正常登录，查看用户管理中的席位数、到期时间并刷新。队长进入团队，核验授权范围与成员名单。普通成员检查已授权共享项目、素材和个人项目，核对切换角色前后的可见范围。记录所用浏览器、实际入口和未覆盖步骤。禁止为演练关闭验证码或放宽正式网关。
4. **恢复与回退。** 从续签后站点冷备份，用同一发行镜像恢复到空项目。比对镜像、授权、成员数、项目、样片摘要和用量。另从切换前备份用原镜像演练回退，确认原授权和席位数。回退到过期版本不会延长授权。复核新写入的差异后才可决定是否切流。

如果升级在启动阶段中止，先查看运维事件及各服务状态，区分数据导入失败和服务未就绪。只在确认三卷已完整导入、镜像与卷归属正确后处理未启动的服务。核验应用健康状态、网关回环端口和 HTTPS 就绪，再由业务负责人复验。已创建的项目不能重复执行导入。人工恢复须单独标记，保留原失败事件。

**地址池耗尽时处理。** 如果 Docker 创建网络时报 `could not find an available, non-overlapping IPv4 address pool`，核对 Docker 网络、宿主路由、局域网和 VPN。由网络管理员分配两段互不重叠的私网。保留失败项目，另建站点目录和项目名，把发行包中的 `enterpriseOps.js`、`release.json`、`compose.yaml`、`gateway.yaml`、`garage.toml` 和 `infrastructure.yaml` 复制到该目录。仅修改该目录中的 `infrastructure.yaml`，将原有顶层 networks 段替换为下列结构。示例网段须按现场分配替换，不能照抄到不同站点。

```yaml
networks:
  default:
    ipam:
      config: [{subnet: 10.243.178.0/28}]
  backend:
    internal: true
    ipam:
      config: [{subnet: 10.243.178.16/28}]
```

在新目录中运行 `docker compose -f compose.yaml -f infrastructure.yaml -f gateway.yaml config --quiet`，确认后使用新目录里的运维工具恢复。检查 backend 仍为内部网络，网关仍只映射回环端口。使用配置卷后，以该项目运维目录生成的 compose.json 为准。不要清理原站网络来腾出地址。

## 4. 培训与交接签收

| 责任人 | 现场操作与证据 |
|---|---|
| 发布负责人 | 记录基线、发行包校验值、四个镜像 ID、依赖许可清单、客户域名和证书到期日 |
| 客户管理员 | 完成改密和成员权限核对，核实管理网段允许访问、普通入口拒绝，演示操作日志检索及敏感信息脱敏 |
| 制作负责人 | 复核团队素材预览与授权、退回重提、最新审批版交付清单和样片摘要 |
| 财务 | 比对项目已结算、预占、释放与供应商回单。没有真实模型时把实扣留为待验 |
| 值班运维 | 演示采样、触发和解除告警、备份、隔离恢复、回退。登记恢复时点、停机时间和告警联系人 |
| 软测与安全 | 按目标并发、素材大小、持续时间记录成功率、429、延迟分位数和资源峰值。核对客户出口策略、日志保留和授权变动 |

每次交接记录客户、站点、日期、负责人、验收证据、遗留事项、责任人和复验期限。真实扣费、数据恢复、容量或权限有未决风险时，维持试点范围。
