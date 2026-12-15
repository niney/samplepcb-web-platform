<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { AdminBomOrderListItemType, AdminBomPoCrossItemType, AdminSmtTagType } from '@sp/api-contract';
import { fmtKstDate as fmtDate } from '@sp/utils';
import rowChevron from '@/assets/admin/chevron-row.svg';
import rowChevronWhite from '@/assets/admin/chevron-row-white.svg';
import { useAdminBomOrders, type AdminBomOrderFilters } from '@/admin/useAdminBomOrders';
import { useAdminBomPoCross, type AdminBomPoCrossFilters } from '@/admin/useAdminBomPos';
import { smartbomFmtWon } from '@/admin/smartbom';
import { useAdminOrigin } from '@/next/lib/admin-origin';
import { queryPage, queryTab, replaceListQuery } from '@/next/lib/list-query';
import { smartbomCaseTo } from '@/next/smartbom-navigation';
import { smtQuoteTo } from '@/next/smt-navigation';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import ListPagination from '@/next/components/common/ListPagination.vue';
import OriginFilter from '@/next/components/common/OriginFilter.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import { bomPoShipmentBadge, bomPoStatusBadge, type BomBadge } from '@/next/components/smartbom/smartbom-badges';

// 발주 워크큐 — 구매 담당의 화면. 큐 흐름: 발주 대기(결제 완료+미발주, 주문 축) → 구매 확인 대기(공급사 issued — 관리자가 구매
// 완료 처리) · 확인 대기(협력사 issued — 협력사가 확인) → 진행 중(confirmed) → 마감. 발주서 발행·상세 조작은 Case 상세(발주 패널)가
// 전담 — 여기선 큐와 진입만. issued 를 둘로 가른 까닭: 한 칸에 두면 관리자가 할 일이 협력사 차례에 섞여 배지에 잡히지 않는다(SMT §20).
//
// 모양은 피그마 Samplepcb_Admin 「02-4 BOM_발주」(324:1173, 2026-12-10): 제목+설명 한 줄 → 알약 탭 → 출처 고르기 → 1632px
// 기준 표(행 66px). 시안은 발주 대기 표만 그렸다(주문번호 · 고객명 · Case([BOM]·[SMT] + 제목 + '발주 전') · 주문 금액 ·
// [발주하기 >]). 발주서 축 탭(구매 확인 대기 · 확인 대기 · 진행 중 · 마감)은 같은 틀에 기존 칸을 옮겨 담는다. 시안 탭의 '빌주 대기'는 오타.

type TabKey = 'awaiting' | 'purchase' | 'reply' | 'confirmed' | 'closed';
const TAB_KEYS: readonly TabKey[] = ['awaiting', 'purchase', 'reply', 'confirmed', 'closed'];
const TAB_LABELS: Record<TabKey, string> = {
  awaiting: '발주 대기',
  purchase: '구매 확인 대기',
  reply: '확인 대기',
  confirmed: '진행 중',
  closed: '마감',
};

const route = useRoute();
const router = useRouter();
const tab = ref<TabKey>(queryTab(route.query.tab, TAB_KEYS, 'awaiting'));
const initialPage = queryPage(route.query.page);

// 발주 대기 = 주문 축(paid_unissued — PO 가 아직 없어 주문으로 센다). SMT 의뢰의 부품 파트도 여기 낀다 — 주문 칸은 SMT 주문의 것(§13.12).
const orderFilters = ref<AdminBomOrderFilters>({
  page: tab.value === 'awaiting' ? initialPage : 1,
  pageSize: 20,
  tab: 'paid_unissued',
});
const orderQuery = useAdminBomOrders(orderFilters);
const awaitingItems = computed(() => orderQuery.data.value?.data.items ?? []);
const awaitingTotal = computed(() => orderQuery.data.value?.data.total ?? 0);

// 구매 확인 대기/확인 대기/진행 중/마감 = 발주서 축(횡단 목록)
const poFilters = ref<AdminBomPoCrossFilters>({
  page: tab.value === 'awaiting' ? 1 : initialPage,
  pageSize: 20,
  tab: tab.value === 'awaiting' ? 'purchase' : tab.value,
});
const poQuery = useAdminBomPoCross(poFilters);
const poItems = computed(() => poQuery.data.value?.data.items ?? []);
const poTotal = computed(() => poQuery.data.value?.data.total ?? 0);
const poCounts = computed(() => poQuery.data.value?.data.counts ?? null);

const tabCount = (key: TabKey): number | null => {
  if (key === 'awaiting') {
    const counts = orderQuery.data.value?.data.counts ?? null;
    return counts === null ? null : counts.paidUnissued;
  }
  return poCounts.value === null ? null : poCounts.value[key];
};
// 발주 대기와 구매 확인 대기가 구매 담당의 "지금 할 일" 칸이다.
const ATTENTION: readonly TabKey[] = ['awaiting', 'purchase'];
const tabs = computed<QueueTab<TabKey>[]>(() =>
  TAB_KEYS.map((key) => ({ key, label: TAB_LABELS[key], count: tabCount(key), attention: ATTENTION.includes(key) })),
);

watch(tab, (key) => {
  if (key === 'awaiting') orderFilters.value = { ...orderFilters.value, page: 1 };
  else poFilters.value = { ...poFilters.value, tab: key, page: 1 };
});
const currentPage = computed(() => (tab.value === 'awaiting' ? orderFilters.value.page : poFilters.value.page));
watch(
  [tab, currentPage],
  ([key, page]) => {
    replaceListQuery(router, route.query, { tab: key, page, q: '' });
  },
  { immediate: true },
);
// 출처를 바꾸면 두 축 모두 첫 쪽부터(고른 값은 OriginFilter 가 주소의 ?origin= 에 둔다).
const onOriginChange = (): void => {
  orderFilters.value = { ...orderFilters.value, page: 1 };
  poFilters.value = { ...poFilters.value, page: 1 };
};

// 발행·조작은 Case 상세 발주 패널로 — from=pos 는 발주 섹션만 펼친다(§6.12).
// SMT 메뉴의 탭에서 열었으면 그 목록으로 돌아오게 지금 주소를 실어 보낸다.
const embedded = useAdminOrigin();
const poCaseTo = (quoteId: string) => smartbomCaseTo(quoteId, 'pos', undefined, embedded === 'smt' ? route.fullPath : null);
const firstUnissued = (item: AdminBomOrderListItemType): string | null =>
  (item.cases.find((entry) => entry.poCount === 0) ?? item.cases[0])?.quoteId ?? null;
// 선적 배지는 있을 수도 없을 수도 있어 0~1개 배열로 그린다(템플릿에서 null 분기 없이).
const shipmentBadges = (item: AdminBomPoCrossItemType): BomBadge[] => {
  const badge = bomPoShipmentBadge(item);
  return badge === null ? [] : [badge];
};
function openCasePo(quoteId: string): void {
  void router.push(poCaseTo(quoteId));
}

// [SMT] 표지 — 그 의뢰로 가는 링크(돌아올 주소를 실어 보낸다). 의뢰 행이 없으면 글자만. e2e 가 data-testid=smt-tag 로 찾는다.
const smtTo = (smt: AdminSmtTagType) => (smt.quoteRowId === null ? null : smtQuoteTo(smt.quoteRowId, route.fullPath));
const smtTitle = (smt: AdminSmtTagType): string => `SMT 의뢰 ${smt.title ?? smt.orderId} — 눌러서 의뢰 열기`;
// SMT 파트 제목은 서버가 '[SMT] ' 를 붙여 저장해(lib/smartsmt-parts) 표지와 겹치지 않게 뗀다.
const bareTitle = (title: string): string => title.replace(/^\[SMT\]\s*/, '');

// 표 — Table variant 'adm'. 발주 대기 열 폭은 시안 상자 폭(160·150·350·120·발주하기)에 칸 사이 몫(약 188px)을 더한 것,
// Case 칸이 남는 폭을 갖는다. 발주서 축은 시안이 없어 같은 틀에 칸 폭만 내용에 맞췄다.
</script>

<template>
  <div class="flex flex-col">
    <PageHeader title="발주" inline description="구매 담당의 큐 — 발주서 발행·상세 조작은 Case 상세의 발주 패널에서 합니다." />

    <QueueTabs v-model="tab" :tabs="tabs" variant="pill" class="mt-[22px]" />

    <div class="mt-4 flex flex-wrap items-end justify-between gap-3">
      <OriginFilter variant="adm" direct-label="BOM" @change="onOriginChange" />
    </div>

    <!-- 발주 대기 — 결제 완료 주문의 미발주 Case (주문 축) -->
    <template v-if="tab === 'awaiting'">
      <Table variant="adm" font="sans" class="mt-5 min-w-[1300px] table-fixed">
        <colgroup>
          <col class="w-[362px]">
          <col class="w-[339px]">
          <col>
          <col class="w-[309px]">
          <col class="w-[112px]">
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead>주문번호</TableHead>
            <TableHead>고객명</TableHead>
            <TableHead>Case</TableHead>
            <TableHead>주문 금액</TableHead>
            <TableHead><span class="sr-only">작업</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow
            v-for="item in awaitingItems"
            :key="`${item.odId}:${String(item.smt?.orderRowId ?? 0)}`"
            class="h-[66px]"
            data-testid="bom-po-awaiting-row"
          >
            <TableCell>
              <span class="leading-4 tabular-nums">{{ item.odId }}</span>
            </TableCell>
            <TableCell>
              <CustomerCell :name="item.customerName" :mb-id="item.mbId" stacked />
            </TableCell>
            <TableCell>
              <ul class="flex flex-col gap-1 py-2">
                <li v-for="entry in item.cases" :key="entry.quoteId" class="flex min-w-0 items-center gap-1.5">
                  <span class="min-w-0 truncate leading-5 font-medium" :title="entry.title">
                    <template v-if="item.smt !== null">
                      <RouterLink
                        v-if="smtTo(item.smt) !== null"
                        :to="smtTo(item.smt) ?? ''"
                        :title="smtTitle(item.smt)"
                        class="text-adm-primary font-bold hover:underline"
                        data-testid="smt-tag"
                      >[SMT]</RouterLink><span v-else class="text-adm-primary font-bold" :title="smtTitle(item.smt)" data-testid="smt-tag">[SMT]</span>
                    </template>
                    <span v-else class="text-adm-primary font-bold">[BOM]</span>
                    <RouterLink :to="poCaseTo(entry.quoteId)" class="ml-1 hover:underline">{{ bareTitle(entry.title) }}</RouterLink>
                  </span>
                  <StatusChip v-if="entry.poCount === 0" variant="warning" class="shrink-0">발주 전</StatusChip>
                </li>
              </ul>
            </TableCell>
            <TableCell>
              <span class="leading-4 font-bold tabular-nums">{{ smartbomFmtWon(item.cartPrice) }}</span>
            </TableCell>
            <TableCell class="text-right">
              <Button
                v-if="firstUnissued(item) !== null"
                variant="adm-primary"
                size="adm-xs"
                @click="openCasePo(firstUnissued(item) ?? '')"
              >
                발주하기
                <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                  <img :src="rowChevronWhite" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                </span>
              </Button>
            </TableCell>
          </TableRow>
          <TableEmptyRow
            v-if="awaitingItems.length === 0"
            :colspan="5"
            :loading="orderQuery.isFetching.value"
            text="발주 대기 주문이 없습니다."
          />
        </TableBody>
      </Table>
      <ListPagination
        variant="numbers"
        class="mt-[26px]"
        :page="orderFilters.page"
        :page-size="orderFilters.pageSize"
        :total="awaitingTotal"
        @update:page="(p: number) => (orderFilters = { ...orderFilters, page: p })"
      />
    </template>

    <!-- 구매 확인 대기/확인 대기/진행 중/마감 — 발주서 축(횡단) -->
    <template v-else>
      <Table variant="adm" font="sans" class="mt-5 min-w-[1400px] table-fixed">
        <colgroup>
          <col class="w-[126px]">
          <col>
          <col class="w-[206px]">
          <col class="w-[86px]">
          <col class="w-[146px]">
          <col class="w-[126px]">
          <col class="w-[126px]">
          <col class="w-[136px]">
          <col class="w-[136px]">
          <col class="w-[126px]">
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead>발주번호</TableHead>
            <TableHead>Case</TableHead>
            <TableHead>구매처</TableHead>
            <TableHead>품목</TableHead>
            <TableHead>발주 금액</TableHead>
            <TableHead>발행일</TableHead>
            <TableHead>확인일</TableHead>
            <TableHead><span class="block w-30 text-center">상태</span></TableHead>
            <TableHead><span class="block w-30 text-center">선적</span></TableHead>
            <TableHead><span class="sr-only">작업</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="item in poItems" :key="item.poId" class="h-[66px] cursor-pointer" @click="openCasePo(item.quoteId)">
            <TableCell>
              <span class="leading-4 tabular-nums">PO-{{ item.poId }}</span>
            </TableCell>
            <TableCell>
              <span class="block truncate leading-5 font-medium" :title="item.quoteTitle">
                <template v-if="item.smt !== null">
                  <RouterLink
                    v-if="smtTo(item.smt) !== null"
                    :to="smtTo(item.smt) ?? ''"
                    :title="smtTitle(item.smt)"
                    class="text-adm-primary font-bold hover:underline"
                    data-testid="smt-tag"
                    @click.stop
                  >[SMT]</RouterLink><span v-else class="text-adm-primary font-bold" :title="smtTitle(item.smt)" data-testid="smt-tag">[SMT]</span>
                </template>
                <span v-else class="text-adm-primary font-bold">[BOM]</span> <span>{{ bareTitle(item.quoteTitle) }}</span>
              </span>
              <!-- SMT 의뢰의 부품은 이름이 같은 것이 여럿일 수 있다(같은 파일로 다시 낸 의뢰) — 의뢰 번호와 고객으로 가른다. -->
              <span v-if="item.smt !== null" class="text-adm-ink-4 block truncate text-xs leading-4" data-testid="bom-po-smt-ref">
                <span class="font-mono">{{ item.smt.orderId }}</span> · {{ item.smt.ownerName ?? item.smt.ownerMbId ?? '고객 모름' }}
              </span>
            </TableCell>
            <TableCell>
              <span class="flex min-w-0 items-center gap-1.5">
                <span class="truncate leading-5" :title="item.partnerName">{{ item.partnerName }}</span>
                <StatusChip v-if="item.supplierCode !== null" variant="secondary" class="shrink-0">공급사</StatusChip>
              </span>
            </TableCell>
            <TableCell>
              <span class="leading-4 tabular-nums">{{ item.itemCount }}</span>
            </TableCell>
            <TableCell>
              <span class="leading-4 font-bold tabular-nums">{{ smartbomFmtWon(item.totalAmount) }}</span>
            </TableCell>
            <TableCell>
              <span class="text-adm-ink-2 leading-4 tabular-nums">{{ fmtDate(item.issuedAt) }}</span>
            </TableCell>
            <TableCell>
              <span class="text-adm-ink-2 leading-4 tabular-nums">{{ fmtDate(item.confirmedAt) }}</span>
            </TableCell>
            <TableCell>
              <span class="flex w-30 justify-center">
                <StatusChip :variant="bomPoStatusBadge(item).variant">{{ bomPoStatusBadge(item).label }}</StatusChip>
              </span>
            </TableCell>
            <TableCell>
              <span class="flex w-30 justify-center">
                <StatusChip v-for="badge in shipmentBadges(item)" :key="badge.label" :variant="badge.variant">
                  {{ badge.label }}
                </StatusChip>
                <span v-if="item.shipment === null" class="text-adm-ink-4 leading-4">—</span>
              </span>
            </TableCell>
            <TableCell class="text-right">
              <Button variant="adm-outline" size="adm-xs" @click.stop="openCasePo(item.quoteId)">
                발주 상세
                <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                  <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                </span>
              </Button>
            </TableCell>
          </TableRow>
          <TableEmptyRow
            v-if="poItems.length === 0"
            :colspan="10"
            :loading="poQuery.isFetching.value"
            text="해당 상태의 발주서가 없습니다."
          />
        </TableBody>
      </Table>
      <ListPagination
        variant="numbers"
        class="mt-[26px]"
        :page="poFilters.page"
        :page-size="poFilters.pageSize"
        :total="poTotal"
        @update:page="(p: number) => (poFilters = { ...poFilters, page: p })"
      />
    </template>
  </div>
</template>
