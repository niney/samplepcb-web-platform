<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  ADMIN_PCB_REMITTANCE_TAB_LABELS,
  ADMIN_PCB_REMITTANCE_TABS,
  type AdminPcbRemittanceItemType,
  type AdminPcbRemittanceTabType,
} from '@sp/api-contract';
import { fmtKstDate, kstToday } from '@sp/utils';
import rowChevron from '@/assets/admin/case/ic-chevron-more.svg';
import icSubtotal from '@/assets/admin/remit/ic-subtotal.svg';
import {
  useAdminPcbRemittancePartners,
  useAdminPcbRemittances,
  type AdminPcbRemittanceFilters,
} from '@/admin/useAdminPcbRemittances';
import { fmtPcbAmount } from '@/lib/pcb-money';
import { usePcbTrack } from '@/next/lib/pcb-track';
import { queryPage, queryString, queryTab, replacePcbListQuery } from '@/next/pcb-navigation';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import AdmDateFilter, { type AdmDatePreset } from '@/next/components/common/AdmDateFilter.vue';
import ListPagination from '@/next/components/common/ListPagination.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import SearchInput from '@/next/components/common/SearchInput.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import RemittancePanel from '@/next/components/pcb/RemittancePanel.vue';
import { pcbPoStatusBadge } from '@/next/components/pcb/pos/pos-badges';
import {
  PCB_FREE_AS_BADGE,
  pcbReorderRoundBadge,
  pcbRemittanceDueTiming,
  pcbRemittanceStatusBadge,
} from '@/next/components/pcb/remittance/remittance-badges';

// PCB 송금 워크큐(P3.11) — 경리·재무 역할 화면. 역할별 워크큐 교리(D12) 그대로 첫 탭이 대기 큐
// (= 발주됐는데 한 푼도 안 나간 건)이고 배지도 그 수다. '협력사별' 탭은 "파트너사에 송금했는지"
// 조감 — 통화별 잔액 한 줄.
//
// 모양은 피그마 Samplepcb_Admin 「02-5 PCB_PCB송금」(276:120886, 2026-12-06) — 진행현황 목록 골격에, 검색 왼쪽에
// 통화별 소계 상자(지갑 그림 · '통화별 소계 | USD : 발주 …, 송금 …, 잔액 … (n건) - 무상 A/S 제외'). 견적번호는 프로젝트
// 아래 줄로, 옛 '최근 송금' 칸은 송금액의 title 로 내렸다(최근 송금 날짜 조건은 남긴다 — 송금 대기 탭 밖에서).
// 사용자 결정(12-06): 송금 예정은 시안의 'D+2' 대신 지금 말(D-n · 오늘 · n일 지연), 행 끝 단추는 [송금 기록] + [주문상세].

type View = AdminPcbRemittanceTabType | 'partners';
const route = useRoute();
const router = useRouter();
const track = usePcbTrack();
const VIEW_KEYS: readonly View[] = [...ADMIN_PCB_REMITTANCE_TABS, 'partners'];
const initialView = queryTab(route.query.tab, VIEW_KEYS, 'pending');
const view = ref<View>(initialView);
const isPartnerView = computed(() => view.value === 'partners');

const searchText = ref(queryString(route.query.q));
const partnerIdParam = Number(queryString(route.query.partnerId));
const filters = ref<AdminPcbRemittanceFilters>({
  tab: initialView === 'partners' ? 'pending' : initialView,
  q: searchText.value,
  page: queryPage(route.query.page),
  pageSize: 20,
  lastRemittedFrom: queryString(route.query.lastRemittedFrom),
  lastRemittedTo: queryString(route.query.lastRemittedTo),
  ...(Number.isInteger(partnerIdParam) && partnerIdParam > 0 ? { partnerId: partnerIdParam } : {}),
});
const list = useAdminPcbRemittances(filters);
const partners = useAdminPcbRemittancePartners(isPartnerView);
const partnerRows = computed(() => partners.data.value?.data.rows ?? []);

const rows = computed(() => list.data.value?.data.items ?? []);
const total = computed(() => list.data.value?.data.total ?? 0);
const counts = computed(() => list.data.value?.data.counts ?? { pending: 0, partial: 0, done: 0, all: 0 });
/** 통화별 소계(서버 계산 — 페이지가 아니라 조건 전체). ₩와 $가 한 열에 섞이므로 합계는
 *  통화별로만 뜻이 있다 = 이게 없으면 이 화면에 "얼마 남았나"의 답이 없다. */
const byCurrency = computed(() => list.data.value?.data.byCurrency ?? []);

const tabs = computed<QueueTab<View>[]>(() => [
  ...ADMIN_PCB_REMITTANCE_TABS.map((key) => ({
    key,
    label: ADMIN_PCB_REMITTANCE_TAB_LABELS[key],
    count: counts.value[key],
    attention: key === 'pending',
  })),
  { key: 'partners', label: '협력사별' },
]);

/** 발주일로부터 며칠 지났나 — 결제조건(예: T/T 30 DAYS)과 짝이라야 뜻이 산다. */
const elapsedDays = (iso: string): number => {
  const ms = Date.now() - new Date(iso).getTime();
  return Math.max(0, Math.floor(ms / 86_400_000));
};

/** 미지급 잔액이 있는 행만 예정일의 남은 날/지연을 말한다(판정은 송금 팝업과 같은 pcbRemittanceDueTiming). */
const DUE_TONE_CLASS = {
  danger: 'text-adm-danger font-bold',
  warning: 'text-adm-chip-warning font-bold',
  info: 'text-adm-ink font-medium',
} as const;
const dueTiming = (row: AdminPcbRemittanceItemType): { label: string; className: string } | null => {
  const timing = pcbRemittanceDueTiming(row.remittanceDueOn, row.summary.balance);
  return timing === null ? null : { label: timing.label, className: DUE_TONE_CLASS[timing.tone] };
};

/** 송금액 칸의 title — 옛 '최근 송금' 칸과 송금 횟수를 여기로 내렸다. */
const paidTitle = (row: AdminPcbRemittanceItemType): string =>
  row.summary.lastRemittedOn === null
    ? '아직 송금 기록이 없습니다'
    : `최근 송금 ${fmtKstDate(row.summary.lastRemittedOn)} · 누적 ${String(row.summary.count)}회`;

// 최근 송금 날짜 조건 — 목록은 발주서 1행 + 전체 원장 누적이므로, 기간 중 임의 송금이 아니라
// summary.lastRemittedOn 을 검색한다. 송금 대기·협력사 집계에는 실제 송금일이 없어 띄우지 않는다.
const ymd = (date: Date): string => date.toISOString().slice(0, 10);
const todayUtc = (): Date => new Date(`${kstToday()}T00:00:00Z`);
const LAST_REMITTED_PRESETS: readonly AdmDatePreset[] = [
  { key: 'today', label: '오늘', range: () => ({ from: ymd(todayUtc()), to: ymd(todayUtc()) }) },
  {
    key: 'thisMonth',
    label: '이번 달',
    range: () => {
      const t = todayUtc();
      return { from: ymd(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1))), to: ymd(t) };
    },
  },
  {
    key: 'lastMonth',
    label: '지난달',
    range: () => {
      const t = todayUtc();
      return {
        from: ymd(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1, 1))),
        to: ymd(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 0))),
      };
    },
  },
];
const applyLastRemitted = (from: string, to: string): void => {
  filters.value = { ...filters.value, lastRemittedFrom: from, lastRemittedTo: to, page: 1 };
};
const clearLastRemitted = (): void => {
  filters.value = { ...filters.value, lastRemittedFrom: '', lastRemittedTo: '', page: 1 };
};

watch(view, (next) => {
  if (next === 'partners' || next === 'pending') {
    // 협력사별 집계·송금 대기에는 실제 송금일이 없다 — 최근 송금 조건을 떼고 넘어간다.
    filters.value = {
      ...filters.value,
      ...(next === 'pending' ? { tab: next } : {}),
      lastRemittedFrom: '',
      lastRemittedTo: '',
      page: 1,
    };
    return;
  }
  filters.value = { ...filters.value, tab: next, page: 1 };
});
const applySearch = (): void => {
  filters.value = { ...filters.value, q: searchText.value, page: 1 };
};
const setPage = (page: number): void => {
  filters.value = { ...filters.value, page };
};
watch(
  [view, filters],
  () => {
    replacePcbListQuery(router, route.query, {
      tab: view.value,
      page: filters.value.page,
      q: filters.value.q,
      extra: {
        lastRemittedFrom: filters.value.lastRemittedFrom,
        lastRemittedTo: filters.value.lastRemittedTo,
        partnerId: filters.value.partnerId,
      },
    });
  },
  { deep: true, immediate: true },
);

/** 협력사별 탭에서 행을 누르면 그 협력사의 발주만 추린다 — 조감 → 실행 동선. 검색어도 함께
 *  비운다(필터는 지워졌는데 입력창에 옛 검색어가 남으면 화면과 조건이 어긋난다). */
function drillPartner(partnerId: number): void {
  searchText.value = '';
  const next: AdminPcbRemittanceFilters = {
    tab: 'all',
    q: '',
    page: 1,
    pageSize: 20,
    lastRemittedFrom: '',
    lastRemittedTo: '',
    partnerId,
  };
  // filters 를 먼저 세운다 — 뒤따르는 view 감시가 {...filters} 를 펼쳐 쓰므로 partnerId 가 살아남는다.
  filters.value = next;
  view.value = 'all';
}
function clearPartnerFilter(): void {
  filters.value = {
    tab: filters.value.tab,
    q: filters.value.q,
    page: 1,
    pageSize: filters.value.pageSize,
    lastRemittedFrom: filters.value.lastRemittedFrom,
    lastRemittedTo: filters.value.lastRemittedTo,
  };
}

// 송금 기록 패널 — 발주서 1건의 원장을 열고 닫는다.
const panelPoId = ref<number | null>(null);
const openPanel = (row: AdminPcbRemittanceItemType): void => {
  panelPoId.value = row.poId;
};

function openCase(specId: number): void {
  void router.push(track.caseTo(specId, 'remittances', route.fullPath));
}
</script>

<template>
  <div class="flex flex-col">
    <PageHeader :title="`${track.noun} 송금`" inline>
      <template #description>
        협력사에 나가는 돈을 발주서 단위로 기록합니다. 부분·분할 송금이 가능하며 미지급 잔액 = 발주가 − 송금 합계입니다.
      </template>
    </PageHeader>

    <QueueTabs v-model="view" :tabs="tabs" variant="pill" class="mt-[22px]" />

    <!-- ── 발주서별 지급 목록 ─────────────────────────────────────────── -->
    <template v-if="!isPartnerView">
      <div class="mt-4 flex flex-wrap items-start gap-3.5">
        <!-- 통화별 소계 — 목록 한 열에 ₩·$가 섞이므로 합계는 통화별로만 뜻이 있다(조건 전체, 무상 A/S 제외) -->
        <!-- ui-audit-allow: 피그마 02-5 의 검색 줄 안 36px 정보 상자(검색 상자와 같은 테두리) — Panel 은 카드 여백·모서리가 달라 줄 높이가 깨진다 -->
        <div class="border-adm-line-strong flex min-h-9 items-center gap-2 rounded-md border bg-white px-3.5 py-1.5 font-sans text-adm-sm" data-remit-subtotal>
          <img :src="icSubtotal" alt="" class="size-4.5 shrink-0">
          <span class="text-adm-ink whitespace-nowrap">통화별 소계</span>
          <span class="text-adm-ink-2">|</span>
          <span class="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            <span v-if="byCurrency.length === 0" class="text-adm-ink-4">해당 발주 없음</span>
            <span v-for="c in byCurrency" :key="c.currency" class="whitespace-nowrap tabular-nums">
              <span class="font-semibold text-black">{{ c.currency }}</span>
              <span class="text-adm-ink"> : </span>
              <span class="text-adm-ink-2">발주 <span class="font-medium">{{ fmtPcbAmount(c.currency, c.poAmount) }}</span>,
                송금 <span class="font-medium">{{ fmtPcbAmount(c.currency, c.paidAmount) }}</span>, 잔액 </span>
              <span class="font-medium" :class="c.balance > 0 ? 'text-adm-danger' : 'text-adm-ink-2'">
                {{ fmtPcbAmount(c.currency, c.balance) }}
              </span>
              <span class="text-adm-ink font-semibold"> ({{ c.poCount }}건)</span>
            </span>
            <span class="text-adm-ink-2 whitespace-nowrap">- 무상 A/S 제외</span>
          </span>
        </div>
        <AdmDateFilter
          v-if="view !== 'pending'"
          :from="filters.lastRemittedFrom"
          :to="filters.lastRemittedTo"
          :labels="{ single: '최근 송금일', range: '최근 송금 기간' }"
          :presets="LAST_REMITTED_PRESETS"
          hint="발주서별 가장 최근 실제 송금일 기준입니다(기간은 양끝 날짜 포함). 송금액·잔액은 발주별 전체 누적입니다."
          @apply="applyLastRemitted"
          @clear="clearLastRemitted"
        />
        <SearchInput
          v-model="searchText"
          variant="boxed"
          input-class="sm:w-[260px]"
          placeholder="프로젝트, 협력사, 고객명, 견적번호 검색"
          @search="applySearch"
        />
        <p v-if="filters.partnerId !== undefined" class="text-adm-ink-2 flex h-9 items-center gap-1.5 text-adm-sm">
          협력사 필터가 걸려 있습니다.
          <Button variant="adm-link" size="adm-inline" @click="clearPartnerFilter">전체 보기</Button>
        </p>
      </div>

      <!-- 표 — 1632px 기준 열 폭(칸 폭 + 사이 17px 를 오른쪽에). 프로젝트 칸이 남는 폭을 갖는다. -->
      <Table variant="adm" class="mt-5 min-w-[1500px] table-fixed">
        <colgroup>
          <col>
          <col class="w-[117px]">
          <col class="w-[117px]">
          <col class="w-[97px]">
          <col class="w-[117px]">
          <col class="w-[167px]">
          <col class="w-[137px]">
          <col class="w-[107px]">
          <col class="w-[107px]">
          <col class="w-[107px]">
          <col class="w-[97px]">
          <col class="w-[163px]">
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead>프로젝트</TableHead>
            <TableHead>고객명</TableHead>
            <TableHead>협력사</TableHead>
            <TableHead class="text-center">상태</TableHead>
            <TableHead>결제조건</TableHead>
            <TableHead>송금 예정</TableHead>
            <TableHead>발주일</TableHead>
            <TableHead>발주가</TableHead>
            <TableHead>송금액</TableHead>
            <TableHead>잔액</TableHead>
            <TableHead class="text-center">지급</TableHead>
            <TableHead><span class="sr-only">동작</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow
            v-for="row in rows"
            :key="row.poId"
            class="h-[50px] cursor-pointer"
            :data-remit-row="row.poId"
            @click="openPanel(row)"
          >
            <TableCell>
              <span class="font-noto flex min-w-0 flex-col gap-0.5">
                <span class="flex min-w-0 items-center gap-1.5">
                  <span class="text-adm-ink truncate text-sm leading-5 font-medium" :title="row.projectName">{{ row.projectName }}</span>
                  <!-- A/S 회차 — 같은 프로젝트가 회차만큼 여러 줄로 선다(Case·포털과 같은 배지) -->
                  <StatusChip v-if="row.reorderRound > 0" :variant="pcbReorderRoundBadge(row.reorderRound).variant">
                    {{ pcbReorderRoundBadge(row.reorderRound).label }}
                  </StatusChip>
                </span>
                <span class="flex items-center gap-1.5 text-xs leading-4">
                  <span class="text-adm-ink-4">Q{{ row.specId }}</span>
                  <span v-if="row.isLegacy" class="text-adm-ink-4" title="레거시 이관 건">· 이관</span>
                </span>
              </span>
            </TableCell>
            <TableCell>
              <CustomerCell :name="row.customerName" :mb-id="row.mbId" :smt="row.smt" stacked />
            </TableCell>
            <TableCell>
              <span class="text-adm-ink block truncate text-sm leading-5" :title="row.partnerName">{{ row.partnerName }}</span>
            </TableCell>
            <TableCell class="text-center">
              <StatusChip :variant="pcbPoStatusBadge(row.poTrack, row.poStatus).variant">
                {{ pcbPoStatusBadge(row.poTrack, row.poStatus).label }}
              </StatusChip>
            </TableCell>
            <!-- 결제조건·경과일 — "언제까지 줘야 하나"를 이 화면에서 판단하려면 필요하다 -->
            <TableCell>
              <span class="text-adm-ink block truncate text-sm leading-5" :title="row.paymentTerms ?? ''">
                {{ row.paymentTerms ?? '-' }}
              </span>
            </TableCell>
            <TableCell>
              <span class="font-noto inline-flex items-center gap-1.5 text-sm leading-4 whitespace-nowrap tabular-nums">
                <span class="text-adm-ink-2">{{ fmtKstDate(row.remittanceDueOn) }}</span>
                <span v-if="dueTiming(row) !== null" :class="dueTiming(row)?.className">{{ dueTiming(row)?.label }}</span>
              </span>
            </TableCell>
            <TableCell>
              <span class="font-noto inline-flex items-center gap-1.5 text-sm leading-4 whitespace-nowrap tabular-nums">
                <span class="text-adm-ink-2">{{ fmtKstDate(row.issuedAt) }}</span>
                <span class="text-adm-ink font-medium">D+{{ elapsedDays(row.issuedAt) }}</span>
              </span>
            </TableCell>
            <TableCell>
              <span class="text-adm-ink text-sm leading-4 font-bold tabular-nums">
                {{ fmtPcbAmount(row.summary.currency, row.summary.poAmount) }}
              </span>
            </TableCell>
            <TableCell>
              <span class="text-adm-ink text-sm leading-4 font-bold tabular-nums" :title="paidTitle(row)" data-remit-paid>
                {{ fmtPcbAmount(row.summary.currency, row.summary.paidAmount) }}
              </span>
            </TableCell>
            <TableCell>
              <span
                class="text-sm leading-4 font-bold tabular-nums"
                :class="row.summary.balance > 0 && !row.isFreeAs ? 'text-adm-danger' : 'text-adm-ink-4'"
              >
                {{ fmtPcbAmount(row.summary.currency, row.summary.balance) }}
              </span>
            </TableCell>
            <TableCell class="text-center">
              <!-- 무상 A/S 회차 — 지급 대상이 아니다(잔액 0 취급). 지급 상태 대신 배지로. -->
              <StatusChip
                v-if="row.isFreeAs"
                :variant="PCB_FREE_AS_BADGE.variant"
                title="무상 A/S 재생산 — 지급 대상이 아닙니다(발주가는 원가 참고)"
              >
                {{ PCB_FREE_AS_BADGE.label }}
              </StatusChip>
              <StatusChip v-else :variant="pcbRemittanceStatusBadge(row.summary.status).variant">
                {{ pcbRemittanceStatusBadge(row.summary.status).label }}
              </StatusChip>
            </TableCell>
            <TableCell class="text-right">
              <span class="inline-flex items-center gap-1.5">
                <Button variant="adm-soft" size="adm-xs" class="w-[65px]" @click.stop="openPanel(row)">송금 기록</Button>
                <Button variant="adm-outline" size="adm-xs" @click.stop="openCase(row.specId)">
                  주문상세
                  <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                    <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                  </span>
                </Button>
              </span>
            </TableCell>
          </TableRow>
          <TableEmptyRow
            v-if="rows.length === 0"
            variant="adm"
            :colspan="12"
            :loading="list.isFetching.value"
            text="해당하는 발주가 없습니다."
          />
        </TableBody>
      </Table>

      <ListPagination
        variant="numbers"
        class="mt-[26px]"
        :page="filters.page"
        :page-size="filters.pageSize"
        :total="total"
        @update:page="setPage"
      />
    </template>

    <!-- ── 협력사별 잔액 조감 ─────────────────────────────────────────── -->
    <template v-else>
      <p class="text-adm-ink-2 mt-4 text-adm-md leading-6">
        협력사마다 통화가 달라 통화별로 나눠 셉니다. KRW 환산 잔액은 발주서의 회계 박제(발주 시점 환율) 기준 참고값이고,
        실지급은 송금 원장의 실제 환율로 나간 금액 합입니다 — 기준이 다르므로 둘의 합이 발주 총액과 맞지 않는 것이
        정상이며 그 차이가 환차입니다. 무상 A/S 회차는 모수에서 제외됩니다.
      </p>
      <Table variant="adm" class="mt-5 min-w-[1100px] table-fixed">
        <colgroup>
          <col class="w-[260px]">
          <col>
          <col class="w-[260px]">
          <col class="w-[140px]">
          <col class="w-[140px]">
          <col class="w-[160px]">
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead>협력사</TableHead>
            <TableHead>통화별 발주 · 송금 · 잔액</TableHead>
            <TableHead class="text-right">KRW 환산 잔액</TableHead>
            <!-- '미착수'는 한 푼도 안 나간 건만 센다 — 이름을 사실대로 하고 잔여를 함께 낸다 -->
            <TableHead class="text-right">미착수 발주</TableHead>
            <TableHead class="text-right">잔여 발주</TableHead>
            <TableHead class="text-right">최근 송금</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow
            v-for="p in partnerRows"
            :key="p.partnerId"
            class="h-[50px] cursor-pointer"
            @click="drillPartner(p.partnerId)"
          >
            <TableCell>
              <span class="flex min-w-0 items-baseline gap-1.5">
                <span class="text-adm-ink truncate text-sm leading-5 font-medium">{{ p.partnerName }}</span>
                <span v-if="p.country !== null" class="text-adm-ink-4 text-xs">{{ p.country }}</span>
              </span>
            </TableCell>
            <TableCell>
              <div class="py-2">
                <div v-for="c in p.byCurrency" :key="c.currency" class="text-adm-ink-2 text-adm-sm leading-5 tabular-nums">
                  <span class="mr-1 font-semibold text-black">{{ c.currency }}</span>
                  {{ fmtPcbAmount(c.currency, c.poAmount) }} · {{ fmtPcbAmount(c.currency, c.paidAmount) }} ·
                  <span class="font-semibold" :class="c.balance > 0 ? 'text-adm-danger' : 'text-adm-ink-4'">
                    {{ fmtPcbAmount(c.currency, c.balance) }}
                  </span>
                  <span class="ml-1">({{ c.poCount }}건)</span>
                </div>
              </div>
            </TableCell>
            <TableCell class="text-right">
              <span class="text-sm leading-5 font-bold tabular-nums" :class="p.krwBalance > 0 ? 'text-adm-danger' : 'text-adm-ink-4'">
                {{ fmtPcbAmount('KRW', p.krwBalance) }}
              </span>
              <!-- 실지급은 원장 실합(비례배분 추정 아님) — 환차가 여기서 드러난다 -->
              <span class="text-adm-ink-4 block text-xs leading-4">
                실지급 {{ fmtPcbAmount('KRW', p.krwPaidAmount) }}
                <span
                  v-if="p.krwPaidRateMissing"
                  class="text-adm-chip-warning ml-1 font-semibold"
                  title="환율을 적지 않은 송금이 있어 실지급 합계에서 빠졌습니다"
                >일부 환율 미기입</span>
              </span>
            </TableCell>
            <TableCell class="text-right">
              <span class="text-sm tabular-nums" :class="p.unpaidPoCount > 0 ? 'text-adm-ink font-bold' : 'text-adm-ink-4'">
                {{ p.unpaidPoCount }}
              </span>
            </TableCell>
            <TableCell class="text-right">
              <span class="text-sm tabular-nums" :class="p.openPoCount > 0 ? 'text-adm-danger font-bold' : 'text-adm-ink-4'">
                {{ p.openPoCount }}
              </span>
            </TableCell>
            <TableCell class="text-right">
              <span class="text-adm-ink-2 text-sm tabular-nums">{{ p.lastRemittedOn === null ? '-' : fmtKstDate(p.lastRemittedOn) }}</span>
            </TableCell>
          </TableRow>
          <TableEmptyRow
            v-if="partnerRows.length === 0"
            variant="adm"
            :colspan="6"
            :loading="partners.isFetching.value"
            text="발주가 있는 협력사가 없습니다."
          />
        </TableBody>
      </Table>
    </template>

    <RemittancePanel
      v-if="panelPoId !== null"
      :po-id="panelPoId"
      case-link
      @close="panelPoId = null"
      @open-case="openCase"
    />
  </div>
</template>
