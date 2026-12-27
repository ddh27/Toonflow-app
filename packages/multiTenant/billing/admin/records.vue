<template>
  <article class="adminPage recordsPage">
    <p class="pageDescription">{{ enterpriseEdition ? "项目成本按发起时的项目编号归集，仅已结算金额计入站内消耗。供应商采购成本待核对。" : translate("待结算的金额已预占，已释放的金额不会扣费。实际扣费请查看已结算的任务。") }}</p>
    <section class="settingCard">
    <el-form class="toolbar" @submit.prevent="submitSearch">
      <el-input id="adminRecordsSearch" v-model="search" :placeholder="translate('账号')" :aria-label="translate('账号')" :prefixIcon="IconSearch" :maxlength="64" autocomplete="off" clearable @clear="submitSearch" />
      <el-select id="adminRecordsStatus" v-model="status" :aria-label="translate('状态')" @change="submitSearch">
        <el-option value="all" :label="translate('全部状态')" />
        <el-option value="reserved" :label="translate('待结算')" />
        <el-option value="settled" :label="translate('已结算')" />
        <el-option value="released" :label="translate('已释放')" />
      </el-select>
      <el-input v-if="enterpriseEdition" v-model="projectId" placeholder="项目编号或未归属" aria-label="项目编号或未归属" clearable @clear="submitSearch" />
      <el-button type="primary" nativeType="submit" :disabled="loading">{{ translate("查询") }}</el-button>
      <el-button v-if="activeSearch || activeStatus !== 'all' || search || projectId || activeProject" :disabled="loading" @click="resetSearch">{{ translate("重置") }}</el-button>
      <el-button v-if="enterpriseEdition" :disabled="!total || loading || !!listError" :loading="exporting" @click="exportDetails">导出明细</el-button>
      <el-button class="toolbarEnd" :icon="IconRefresh" :loading="loading" @click="loadRecords">{{ translate("刷新") }}</el-button>
    </el-form>
    <el-alert v-if="listError" :title="listError" type="error" :closable="false" showIcon />
    <div v-if="!listError" v-loading="loading" class="recordsList" :aria-busy="loading">
      <h3 v-if="enterpriseEdition">项目汇总 · {{ billingUnit }}</h3>
      <el-table v-if="enterpriseEdition" :data="projects" maxHeight="280" emptyText="暂无项目消耗">
        <el-table-column label="项目（点击筛选）" minWidth="230">
          <template #default="{ row }">
            <el-button link type="primary" @click="filterProject(row.projectId)">{{ row.projectName || row.projectId || "未归属" }}</el-button>
            <div class="accountName">{{ row.projectId }}</div>
          </template>
        </el-table-column>
        <el-table-column label="请求数" prop="count" width="90" />
        <el-table-column label="已结算" prop="settled" minWidth="110" />
        <el-table-column label="待结算预占" prop="reserved" minWidth="120" />
        <el-table-column label="已释放" prop="released" minWidth="110" />
      </el-table>
      <h3 v-if="enterpriseEdition">请求明细</h3>
      <el-table :data="records" rowKey="id" :emptyText="activeSearch || activeStatus !== 'all' ? translate('没有符合筛选条件的任务') : translate('暂无任务记录')">
        <el-table-column :label="translate('时间')" minWidth="160">
          <template #default="{ row }"><span class="numberText">{{ formatTime(row.createdAt) }}</span></template>
        </el-table-column>
        <el-table-column v-if="enterpriseEdition" label="项目 / 请求编号" minWidth="182">
          <template #default="{ row }">
            <span>{{ row.projectName || row.projectId || "未归属" }}</span>
            <div class="accountName">{{ row.id }}</div>
          </template>
        </el-table-column>
        <el-table-column :label="translate('账号')" minWidth="140">
          <template #default="{ row }">
            <strong class="accountName">{{ row.userName }}</strong>
            <div v-if="row.payerUserId" class="accountName">{{ translate("队长代付") }} · {{ row.payerName || row.payerUserId }}</div>
          </template>
        </el-table-column>
        <el-table-column :label="translate('模型')" minWidth="140">
          <template #default="{ row }">{{ row.label }}</template>
        </el-table-column>
        <el-table-column :label="translate('类型')" width="90">
          <template #default="{ row }">{{ typeLabel(row.type) }}</template>
        </el-table-column>
        <el-table-column :label="translate('状态')" width="100">
          <template #default="{ row }"><el-tag :type="row.status === 'settled' ? 'success' : row.status === 'reserved' ? 'warning' : 'info'" size="small">{{ statusLabel(row.status) }}</el-tag></template>
        </el-table-column>
        <el-table-column :label="translate('金额')" minWidth="148" fixed="right">
          <template #default="{ row }"><span>{{ `${row.amount} ${billingUnit}` }}</span></template>
        </el-table-column>
      </el-table>
    </div>
    <el-pagination v-if="!listError && total" class="tableFooter" size="small" :currentPage="page" :pageSize="pageSize" :pageSizes="[10, 20, 50]" :total="total" :disabled="loading" :pagerCount="5" layout="total, sizes, prev, pager, next" @update:currentPage="changePage" @update:pageSize="changePageSize" />
    </section>
  </article>
</template>

<script setup lang="ts">
import { locale, translate } from "@toonflow/i18n/vue";
import { computed, inject, onBeforeUnmount, onMounted, ref } from "vue";
import { IconRefresh, IconSearch } from "@tabler/icons-vue";
import { ElAlert, ElButton, ElForm, ElInput, ElOption, ElPagination, ElSelect, ElTable, ElTableColumn, ElTag, vLoading } from "element-plus";
import { enterpriseEditionKey, type AdminRequest } from "@toonflow/multi-tenant-scaffold/admin/types";
import { billingUnit, type BillingCharge, type ChargeReport, type ProjectCost } from "../config";
import "element-plus/es/components/alert/style/css";
import "element-plus/es/components/button/style/css";
import "element-plus/es/components/form/style/css";
import "element-plus/es/components/input/style/css";
import "element-plus/es/components/loading/style/css";
import "element-plus/es/components/option/style/css";
import "element-plus/es/components/pagination/style/css";
import "element-plus/es/components/select/style/css";
import "element-plus/es/components/table/style/css";
import "element-plus/es/components/table-column/style/css";
import "element-plus/es/components/tag/style/css";

type ChargeStatus = "all" | BillingCharge["status"];
const props = defineProps<{ request: AdminRequest; enabled: boolean; saving: boolean; creationUrl: string }>();
const emit = defineEmits<{ sessionExpired: [] }>();
const enterpriseEdition = inject(enterpriseEditionKey, false);
const records = ref<BillingCharge[]>([]);
const projects = ref<ProjectCost[]>([]);
const projectId = ref("");
const activeProject = ref("");
const exporting = ref(false);
const search = ref("");
const status = ref<ChargeStatus>("all");
const activeSearch = ref("");
const activeStatus = ref<ChargeStatus>("all");
const page = ref(1);
const pageSize = ref(20);
const total = ref(0);
const loading = ref(false);
const listError = ref("");
const timeFormat = computed(() => new Intl.DateTimeFormat(locale.value, {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}));
let listRequest: AbortController | undefined;
let disposed = false;

function formatTime(value: number) {
  const date = new Date(value);
  return value > 0 && Number.isFinite(date.getTime()) ? timeFormat.value.format(date) : translate("未记录");
}

function typeLabel(value: string) {
  if (value === "text") return translate("文本");
  if (value === "image") return translate("图片");
  if (value === "video") return translate("视频");
  return value === "audio" ? translate("音频") : value;
}

function statusLabel(value: BillingCharge["status"]) {
  if (value === "reserved") return translate("待结算");
  return value === "settled" ? translate("已结算") : translate("已释放");
}

async function loadRecords(): Promise<void> {
  listRequest?.abort();
  const request = new AbortController();
  listRequest = request;
  loading.value = true;
  listError.value = "";
  try {
    const result = await props.request<ChargeReport>({
      method: "GET", url: "/api/multiTenant/billing/charges", signal: request.signal,
      params: { ...filters(), ...(enterpriseEdition ? { report: "summary" } : {}), page: page.value, pageSize: pageSize.value },
    });
    if (disposed || request.signal.aborted || listRequest !== request) return;
    total.value = result.total;
    const lastPage = Math.max(1, Math.ceil(result.total / result.pageSize));
    if (result.page > lastPage) {
      page.value = lastPage;
      await loadRecords();
      return;
    }
    records.value = result.items;
    projects.value = result.projects;
  } catch (cause) {
    if (disposed || request.signal.aborted || listRequest !== request) return;
    if ((cause as { status?: number } | null)?.status === 401) emit("sessionExpired");
    records.value = [];
    listError.value = cause instanceof Error ? cause.message : translate("读取失败，请重试");
  } finally { if (listRequest === request) loading.value = false; }
}

function filters(): Record<string, string> {
  return { search: activeSearch.value, status: activeStatus.value,
    ...activeProject.value ? { projectId: activeProject.value === "未归属" ? "unassigned" : activeProject.value } : {} };
}
function filterProject(id: string | null) {
  projectId.value = id ?? "未归属";
  submitSearch();
}
function csvCell(value: string | null) {
  const text = value ?? "";
  return '"' + (/^\s*[=+@-]/.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
}

async function exportDetails() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const result = await props.request<ChargeReport>({ method: "GET", url: "/api/multiTenant/billing/charges",
      params: { ...filters(), report: "export", page: 1, pageSize: 100 } });
    if (disposed) return;
    const rows = result.items.map(item => [new Date(item.createdAt).toISOString(), new Date(item.updatedAt).toISOString(),
      item.projectId ?? "未归属", item.projectName, item.id, item.submissionId, item.userId, item.userName,
      item.payerUserId ?? item.userId, item.payerName || item.payerUserId || item.userName, item.teamId,
      item.routeId, item.label, item.type, statusLabel(item.status), item.reserved,
      item.status === "reserved" ? item.reserved : "0", item.settled, item.released, billingUnit,
      ...["input", "output", "cacheRead", "cacheWrite", "requests", "seconds"].map(key => String(item.usage[key] ?? "")),
      item.status === "settled" ? (item.capped ? "是" : "否") : "", "待核对"].map(csvCell).join(","));
    const header = "发起时间,更新时间,项目编号,发起时项目名,请求编号,提交编号,操作人编号,操作人,付款人编号,付款人,团队编号,路由编号,模型,类型,状态,初始预占,当前预占,实际消耗,已释放,单位,输入Token,输出Token,缓存读取Token,缓存写入Token,调用次数,秒数,计费封顶,供应商成本";
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob(["\ufeff", header, "\r\n", rows.join("\r\n")], { type: "text/csv;charset=utf-8" }));
    link.download = "projectCosts.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } catch (error) {
    if ((error as { status?: number })?.status === 401) emit("sessionExpired");
    listError.value = error instanceof Error ? error.message : "导出失败";
  } finally { exporting.value = false; }
}

function resetSearch() {
  projectId.value = "";
  search.value = "";
  status.value = "all";
  submitSearch();
}

function submitSearch() {
  activeProject.value = projectId.value.trim();
  activeSearch.value = search.value.trim();
  activeStatus.value = status.value;
  page.value = 1;
  void loadRecords();
}

function changePage(value: number) {
  if (value === page.value) return;
  page.value = value;
  void loadRecords();
}

function changePageSize(value: number) {
  if (value === pageSize.value) return;
  pageSize.value = value;
  page.value = 1;
  void loadRecords();
}

onMounted(() => { void loadRecords(); });
onBeforeUnmount(() => {
  disposed = true;
  listRequest?.abort();
});
</script>

<style lang="scss" scoped>
.recordsPage {
  .toolbar { flex-wrap: wrap; }
  .recordsList {
    h3 { margin: 16px 0 8px; font-size: 14px; }
    min-width: 0;

    .accountName { font-weight: 600; overflow-wrap: anywhere; }
    .numberText { font-variant-numeric: tabular-nums; white-space: nowrap; }
  }
  @media (max-width: 600px) {
    .toolbar { .el-input, .el-select { width: 100%; } }
  }
}
</style>
