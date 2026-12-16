<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ChevronLeftIcon, ChevronRightIcon } from '@lucide/vue';
import { ApiRequestError } from '@sp/shared';
import {
  BOM_SHIPMENT_MODE_LABELS,
  SHIPMENT_TRANSPORT_LABELS,
  type AdminBomOrderListItemType,
  type AdminBomShipmentCrossItemType,
  type AdminSmtTagType,
} from '@sp/api-contract';
import { fmtKstDate } from '@sp/utils';
import rowChevron from '@/assets/admin/chevron-row.svg';
import { useAdminBomOrders, useCompleteBomOrder, type AdminBomOrderFilters } from '@/admin/useAdminBomOrders';
import {
  useAdminBomPos,
  useAdminBomShipmentCross,
  type AdminBomShipmentCrossFilters,
} from '@/admin/useAdminBomPos';
import { smartbomFmtWon } from '@/admin/smartbom';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import { Input } from '@/next/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import ListPagination from '@/next/components/common/ListPagination.vue';
import OriginFilter from '@/next/components/common/OriginFilter.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import StatusChip from '@/next/components/common/StatusChip.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import ReceivingPanel from '@/next/components/smartbom/ReceivingPanel.vue';
import ShipmentDialog from '@/next/components/smartbom/ShipmentDialog.vue';
import CustomerShipDialog from '@/next/components/smartbom/logistics/CustomerShipDialog.vue';
import {
  bomShipmentRowBadge,
  orderCaseBadge,
  orderShipStateBadge,
  receivingScanVariant,
} from '@/next/components/smartbom/smartbom-badges';
import {
  activeOrderCases,
  allOrderCasesReceived,
  openShortageCount,
} from '@/next/components/smartbom/logistics/order-receipt';
import { confirmDialog } from '@/next/lib/dialog';
import { useAdminOrigin, useListOrigin } from '@/next/lib/admin-origin';
import { NEXT_SMARTBOM_ROUTES, smartbomCaseTo } from '@/next/smartbom-navigation';
import { smtQuoteTo } from '@/next/smt-navigation';

// 선적·배송 워크큐 — 물류 담당의 화면(옛 pages/admin/AdminSmartbomLogistics.vue 의 짝). 흐름이 위→아래로
// 이어진다: ① 조달 선적(내 차례→진행 중→입고 완료, D22 핑퐁) → ② 입고 끝난 주문을 고객에게 발송
// (배송 처리·구매확정 — 주문·결제 화면에서 이동해 온 D21-3 액션). 맨 위 통합 스캔 박스는 우리 포장 QR 과
// 공급사 봉투 라벨(D42)을 한 입력으로 받는다.
//
// 모양은 피그마 Samplepcb_Admin 「02-6 BOM_선적배송」(324:2366, 2026-12-10): 제목+설명 한 줄 → 스캔 제목 · 입력(36px)+
// [Search]+[입고 패널] · 안내 한 줄 → 「조달 선적」 제목 · 알약 탭 · 출처 고르기 · 표(행 50px) → 「고객 배송」 같은 틀.
// 시안과 다르게 둔 것:
//  - 조달 선적 표 머리의 '납기' 두 칸은 출고예정 · 입고일로 둔다(시안이 같은 이름을 두 번 썼다 — 값은 출고예정 · 입고일).
//  - 고객 배송 표 머리는 시안이 조달 선적 표 머리를 그대로 복사한 것이라, 주문 축의 기존 칸(주문번호 · 고객 · 받는 분 ·
//    연결 Case · 금액 · 상태 · 작업)을 같은 틀에 옮겨 담는다.
//  - 고객 배송의 출처 고르기는 그리지 않는다 — SMT 의뢰의 고객 배송은 SMT 「생산·납품」에서 해 이 주문 축에 SMT 건이 없다.
//    위 칸에서 고른 출처(주소의 ?origin=)는 두 칸이 함께 쓴다.
//  - 조달 선적 행 끝은 시안의 [배송 상세 >](Case 상세 · from=logistics) 앞에, 내 차례 행에만 [처리](선적 대화상자)를 둔다.

const route = useRoute();
const router = useRouter();

// QR 리더기(키보드 입력)·라벨 수기 코드를 같은 진입점으로 받는다. 휴대폰 카메라로 QR URL을 읽으면
// 이 입력을 거치지 않고 패키지 라우트로 바로 온다.
const packageScan = ref('');
const packageScanError = ref('');

function normalizePackageCode(raw: string): string {
  const value = raw.trim();
  if (value === '') return '';
  if (value.toUpperCase().startsWith('SPB1:')) return value.slice(5).trim();
  try {
    const url = new URL(value);
    return decodeURIComponent(url.pathname.split('/').filter(Boolean).at(-1) ?? '');
  } catch {
    return value;
  }
}

// 통합 스캔 박스(D42) — 우리 포장 QR/라벨(PKG-…·64자 토큰·QR URL)은 추적 화면으로, 공급사 봉투
// 라벨(ECIA [)>… ·1D)은 아래 입고 패널로.
const scanInput = ref<{ $el: HTMLInputElement } | null>(null);
const receivingPanel = ref<{ scan: (raw: string) => Promise<void> } | null>(null);
const receivingOpen = ref(false);

function isPackageCode(raw: string): boolean {
  const value = raw.trim();
  if (/^SPB1:/i.test(value) || /^PKG-/i.test(value) || /^[a-f0-9]{64}$/i.test(value)) return true;
  try {
    return new URL(value).pathname.includes('/smartbom/packages/');
  } catch {
    return false;
  }
}

function focusScanInput(): void {
  void nextTick(() => scanInput.value?.$el.focus());
}

function openPackageScan(): void {
  const raw = packageScan.value;
  if (raw.trim() === '') {
    packageScanError.value = 'QR·라벨 코드 또는 공급사 봉투 바코드를 입력해 주세요.';
    return;
  }
  packageScanError.value = '';
  if (isPackageCode(raw)) {
    const code = normalizePackageCode(raw);
    void router.push({ name: NEXT_SMARTBOM_ROUTES.package, params: { code } });
    return;
  }
  // 공급사 봉투 라벨 → 입고 패널(대조·기록). 입력은 비우고 포커스는 패널이 끝나면 되돌린다.
  packageScan.value = '';
  receivingOpen.value = true;
  void receivingPanel.value?.scan(raw);
}

// ── ① 조달 선적 — 횡단 목록 + 선적 대화상자(대표 발주서 경유) ─────────────────
type ShipTab = AdminBomShipmentCrossFilters['tab'];
const shipFilters = ref<AdminBomShipmentCrossFilters>({ page: 1, pageSize: 20, tab: 'admin_pending' });
const shipQuery = useAdminBomShipmentCross(shipFilters);
const shipItems = computed(() => shipQuery.data.value?.data.items ?? []);
const shipTotal = computed(() => shipQuery.data.value?.data.total ?? 0);
const shipCounts = computed(() => shipQuery.data.value?.data.counts ?? null);
const shipTab = computed<ShipTab>({
  get: () => shipFilters.value.tab,
  set: (tab) => {
    shipFilters.value = { ...shipFilters.value, tab, page: 1 };
  },
});
const shipTabs = computed<QueueTab<ShipTab>[]>(() => [
  { key: 'admin_pending', label: '내 차례', count: shipCounts.value?.adminPending ?? null, attention: true },
  { key: 'active', label: '진행 중', count: shipCounts.value?.active ?? null },
  { key: 'received', label: '입고 완료', count: shipCounts.value?.received ?? null },
]);

// 선적 처리 = Case 상세와 같은 선적 대화상자 — 대표 발주서(quoteId+poId)로 연다.
const selected = ref<{ quoteId: string; poId: number } | null>(null);
const shipmentTableScroll = ref<HTMLElement | null>(null);
const orderTableScroll = ref<HTMLElement | null>(null);

function moveTable(target: 'shipment' | 'order', direction: -1 | 1): void {
  const element = target === 'shipment' ? shipmentTableScroll.value : orderTableScroll.value;
  element?.querySelector<HTMLElement>('[data-slot="table-container"]')?.scrollBy({ left: direction * 300, behavior: 'smooth' });
}
const selectedQuoteId = computed(() => selected.value?.quoteId ?? null);
const selectedPoQuery = useAdminBomPos(selectedQuoteId);
const selectedPo = computed(() => {
  if (selected.value === null) return null;
  const pos = selectedPoQuery.data.value?.data.pos ?? [];
  return pos.find((po) => po.poId === selected.value?.poId) ?? null;
});

function openShipment(item: AdminBomShipmentCrossItemType): void {
  const primary = item.groupPos.find((entry) => entry.isPrimary) ?? item.groupPos[0];
  if (primary === undefined) return;
  selected.value = { quoteId: item.quoteId, poId: primary.poId };
}

// 배송 상세 = Case 상세(from=logistics — 선적 칸을 맨 위로, §6.12).
// SMT 메뉴의 탭에서 열었으면 그 목록으로 돌아오게 지금 주소를 실어 보낸다.
const logisticsCaseTo = (quoteId: string) => smartbomCaseTo(quoteId, 'logistics', undefined, embedded ? route.fullPath : null);

// [SMT] 표지 — 그 의뢰로 가는 링크(돌아올 주소를 실어 보낸다). 의뢰 행이 없으면 글자만. e2e 가 data-testid=smt-tag 로 찾는다.
const smtTo = (smt: AdminSmtTagType) => (smt.quoteRowId === null ? null : smtQuoteTo(smt.quoteRowId, route.fullPath));
const smtTitle = (smt: AdminSmtTagType): string => `SMT 의뢰 ${smt.title ?? smt.orderId} — 눌러서 의뢰 열기`;
// SMT 파트 제목은 서버가 '[SMT] ' 를 붙여 저장해(lib/smartsmt-parts) 표지와 겹치지 않게 뗀다.
const bareTitle = (title: string): string => title.replace(/^\[SMT\]\s*/, '');

// ── ② 고객 배송 — 주문 축(to_ship=배송 처리 대기 / shipping=배송 중) ─────────
type OrderTab = 'to_ship' | 'shipping';
const orderFilters = ref<AdminBomOrderFilters>({ page: 1, pageSize: 20, tab: 'to_ship' });
// SMT 메뉴의 탭 안(§13.20)에서는 이 칸을 그리지 않는다 — SMT 의뢰의 고객 배송은 SMT 「생산·납품」에서 한다(SMT 파트는 이 주문 축에 없다).
const embedded = useAdminOrigin() !== null;
const listOrigin = useListOrigin();
const orderQuery = useAdminBomOrders(orderFilters, !embedded);
const orderItems = computed(() => orderQuery.data.value?.data.items ?? []);
const orderTotal = computed(() => orderQuery.data.value?.data.total ?? 0);
const orderTab = computed<OrderTab>({
  get: () => (orderFilters.value.tab === 'shipping' ? 'shipping' : 'to_ship'),
  set: (tab) => {
    orderFilters.value = { ...orderFilters.value, tab, page: 1 };
  },
});
const orderTabs = computed<QueueTab<OrderTab>[]>(() => {
  const counts = orderQuery.data.value?.data.counts ?? null;
  return [
    { key: 'to_ship', label: '배송 처리 대기', count: counts?.toShip ?? null, attention: true },
    { key: 'shipping', label: '배송 중', count: counts?.shipping ?? null },
  ];
});

// 출처를 바꾸면 두 칸 모두 첫 쪽부터(고른 값은 OriginFilter 가 주소의 ?origin= 에 둔다).
const onOriginChange = (): void => {
  shipFilters.value = { ...shipFilters.value, page: 1 };
  orderFilters.value = { ...orderFilters.value, page: 1 };
};

const actionError = ref('');
const actionFeedback = ref<{ tone: 'success' | 'warning'; text: string } | null>(null);
const shipTarget = ref<AdminBomOrderListItemType | null>(null);
const completeMut = useCompleteBomOrder();

function openShip(item: AdminBomOrderListItemType): void {
  actionFeedback.value = null;
  shipTarget.value = item;
}
function onShipped(feedback: { tone: 'success' | 'warning'; text: string }): void {
  actionFeedback.value = feedback;
  shipTarget.value = null;
}

async function completeOrder(item: AdminBomOrderListItemType): Promise<void> {
  if (!(await confirmDialog({ message: `주문 ${item.odId} 을 구매확정(완료) 처리할까요?`, confirmLabel: '구매확정' }))) return;
  actionError.value = '';
  try {
    await completeMut.mutateAsync(item.odId);
  } catch (e) {
    actionError.value = e instanceof ApiRequestError ? e.message : '구매확정에 실패했습니다.';
  }
}

const shipStateBadge = (item: AdminBomOrderListItemType) =>
  orderShipStateBadge(item.odStatus === '배송', allOrderCasesReceived(item), openShortageCount(item));

// 표 — Table variant 'adm'(Pretendard). 조달 선적 열 폭은 시안 상자 폭(150·350·150·200·120·200·120·76)에 칸 사이 몫(약 33px)을
// 더한 것, Case 칸이 남는 폭을 갖는다. 끝 칸은 [처리]가 [배송 상세] 앞에 설 자리만큼 넓혔다.
</script>

<template>
  <div class="flex flex-col">
    <PageHeader
      title="선적·배송"
      inline
      :description="
        embedded
          ? '조달 선적을 입고까지 처리합니다. SMT 의뢰의 고객 배송은 「생산·납품」에서 합니다.'
          : '위에서 아래로 이어지는 물류 흐름 — 조달 선적을 입고까지 처리하고, 입고 끝난 주문을 고객에게 발송합니다.'
      "
    />

    <!-- 통합 스캔 박스(D42) — 우리 포장 QR 은 추적 화면으로, 공급사 봉투 라벨은 입고 패널로. -->
    <section class="mt-[22px] flex flex-col" data-testid="logistics-scan-box">
      <h2 class="text-adm-heading text-adm-base font-sans font-semibold">
        스캔 — 부품 QR·라벨 조회 / 공급사 봉투 입고
      </h2>
      <div class="mt-4 flex flex-wrap items-center gap-2.5">
        <span class="min-w-64 flex-1 sm:w-[600px] sm:flex-none">
          <Input
            ref="scanInput"
            v-model="packageScan"
            type="text"
            variant="adm"
            autocomplete="off"
            spellcheck="false"
            class="w-full"
            aria-label="스캔 — 부품 QR·라벨 코드 또는 공급사 봉투 바코드"
            data-testid="receiving-scan-input"
            placeholder="우리 QR(PKG-…)은 추적 화면으로, DigiKey·Mouser 봉투 2D 바코드는 입고 기록으로 (Enter)"
            @keyup.enter="openPackageScan"
          />
        </span>
        <Button variant="adm-action" size="adm-md" class="shrink-0" @click="openPackageScan">Search</Button>
        <Button
          variant="adm-action-outline"
          size="adm-md"
          class="shrink-0"
          :aria-expanded="receivingOpen"
          data-testid="receiving-toggle"
          @click="receivingOpen = !receivingOpen"
        >
          {{ receivingOpen ? '입고 패널 접기' : '입고 패널' }}
        </Button>
      </div>
      <ul class="text-adm-ink-4 mt-3 list-disc ps-4.5 font-sans text-xs leading-4">
        <li>
          휴대폰 카메라로 인쇄된 QR을 읽으면 추적 화면이 바로 열립니다. 공급사 봉투 라벨(ECIA 2D)은 API 없이 읽어 발주 품목
          입고로 남깁니다.
        </li>
      </ul>
      <Alert v-if="packageScanError !== ''" variant="destructive" size="sm" class="mt-3">
        <AlertDescription>{{ packageScanError }}</AlertDescription>
      </Alert>
      <div v-show="receivingOpen" class="mt-4">
        <ReceivingPanel ref="receivingPanel" @settled="focusScanInput" />
      </div>
    </section>

    <!-- ① 조달 선적 -->
    <section class="mt-6 flex flex-col" data-ship-section="procurement">
      <h2 class="text-adm-heading text-adm-base font-sans font-semibold">조달 선적 — 입고까지</h2>

      <QueueTabs v-model="shipTab" :tabs="shipTabs" variant="pill" class="mt-4" />

      <div class="mt-4 flex flex-wrap items-end justify-between gap-3">
        <OriginFilter variant="adm" direct-label="BOM" @change="onOriginChange" />
      </div>

      <div ref="shipmentTableScroll" class="mt-5">
        <!-- 좁은 화면 — 표가 넓어 오른쪽 열(출고예정·운송장·입고일·처리)이 가려진다. -->
        <div class="text-adm-ink-3 mb-2 flex items-center gap-2 font-sans text-xs xl:hidden">
          <span class="min-w-0 flex-1">좌우로 이동해 출고예정·운송장·입고일과 처리 버튼을 확인하세요.</span>
          <Button variant="outline" size="icon-xs" aria-label="조달 선적 표 왼쪽으로 이동" @click="moveTable('shipment', -1)">
            <ChevronLeftIcon />
          </Button>
          <Button variant="outline" size="icon-xs" aria-label="조달 선적 표 오른쪽으로 이동" @click="moveTable('shipment', 1)">
            <ChevronRightIcon />
          </Button>
        </div>
        <Table variant="adm" font="sans" class="min-w-[1300px] table-fixed">
          <colgroup>
            <col class="w-[183px]">
            <col>
            <col class="w-[150px]">
            <col class="w-[233px]">
            <col class="w-[153px]">
            <col class="w-[233px]">
            <col class="w-[153px]">
            <col class="w-[160px]">
          </colgroup>
          <TableHeader>
            <TableRow>
              <TableHead class="whitespace-nowrap">구매처</TableHead>
              <TableHead>Case</TableHead>
              <TableHead>구분</TableHead>
              <TableHead><span class="block text-center">상태</span></TableHead>
              <TableHead>출고예정</TableHead>
              <TableHead>운송장</TableHead>
              <TableHead>입고일</TableHead>
              <TableHead><span class="sr-only">작업</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="item in shipItems" :key="item.shipmentId" class="h-[50px]">
              <TableCell>
                <span class="block truncate leading-5 font-medium" :title="item.partnerName">{{ item.partnerName }}</span>
              </TableCell>
              <TableCell>
                <span class="flex min-w-0 items-center gap-1.5">
                  <span class="min-w-0 truncate leading-5 font-medium" :title="item.quoteTitle">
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
                    <RouterLink :to="logisticsCaseTo(item.quoteId)" class="ml-1 hover:underline">{{ bareTitle(item.quoteTitle) }}</RouterLink>
                  </span>
                  <StatusChip
                    v-if="item.groupPos.length > 1"
                    variant="info"
                    class="shrink-0"
                    title="한 박스에 여러 발주서가 묶여 갑니다."
                  >
                    {{ item.groupPos.length }}건 묶음
                  </StatusChip>
                </span>
              </TableCell>
              <TableCell>
                <span class="leading-5">{{ BOM_SHIPMENT_MODE_LABELS[item.mode] }}</span>
              </TableCell>
              <TableCell>
                <span class="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 py-1.5">
                  <StatusChip :variant="bomShipmentRowBadge(item).variant">{{ bomShipmentRowBadge(item).label }}</StatusChip>
                  <StatusChip v-if="item.adminPending" variant="warning">처리 필요</StatusChip>
                  <StatusChip
                    v-if="item.caseRefPending"
                    variant="warning"
                    title="협력사가 샘플피씨비 운송의 발송 참조번호(Case ID)를 기다리고 있습니다."
                  >
                    Case ID 요청
                  </StatusChip>
                  <!-- 공급사 봉투 스캔 누적(D42) — 공급사 발주서만. 전량이면 완료, 초과면 문제 -->
                  <StatusChip
                    v-if="item.receiving !== null"
                    :variant="receivingScanVariant(item.receiving.scannedQty, item.receiving.orderedQty)"
                    title="공급사 봉투 라벨 스캔 누적 / 발주 수량"
                    data-testid="receiving-badge"
                  >
                    입고 스캔 {{ item.receiving.scannedQty }}/{{ item.receiving.orderedQty }}
                  </StatusChip>
                </span>
              </TableCell>
              <TableCell>
                <span class="text-adm-ink-2 leading-4 tabular-nums">
                  {{ item.mode === 'international' ? fmtKstDate(item.shipDate) : '—' }}
                </span>
              </TableCell>
              <TableCell>
                <!-- 운송수단 — 해상은 리드타임이 항공과 자릿수로 다르다(08-16). 박제된 값이 있을 때만
                     (null 은 이 축 도입 전 발송이다). -->
                <span class="text-adm-ink-2 block truncate leading-4">
                  <template v-if="item.transport !== null">{{ SHIPMENT_TRANSPORT_LABELS[item.transport] }} · </template>
                  <span v-if="item.trackingNumber !== null" class="tabular-nums">{{ item.carrier ?? '' }} {{ item.trackingNumber }}</span>
                  <template v-else>—</template>
                </span>
              </TableCell>
              <TableCell>
                <span class="text-adm-ink-2 leading-4 tabular-nums">{{ fmtKstDate(item.receivedAt) }}</span>
              </TableCell>
              <TableCell class="text-right">
                <span class="inline-flex items-center gap-1.5">
                  <Button v-if="item.adminPending" variant="adm-primary" size="adm-xs" @click="openShipment(item)">처리</Button>
                  <Button variant="adm-outline" size="adm-xs" as-child>
                    <RouterLink :to="logisticsCaseTo(item.quoteId)">
                      배송 상세
                      <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                        <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                      </span>
                    </RouterLink>
                  </Button>
                </span>
              </TableCell>
            </TableRow>
            <TableEmptyRow
              v-if="shipItems.length === 0"
              variant="adm"
              :colspan="8"
              :loading="shipQuery.isFetching.value"
              text="해당 상태의 선적이 없습니다."
            />
          </TableBody>
        </Table>
      </div>
      <ListPagination
        variant="numbers"
        class="mt-[26px]"
        :page="shipFilters.page"
        :page-size="shipFilters.pageSize"
        :total="shipTotal"
        @update:page="(page: number) => (shipFilters = { ...shipFilters, page })"
      />
    </section>

    <!-- ② 고객 배송 -->
    <section v-if="!embedded" class="mt-6 flex flex-col" data-ship-section="customer">
      <h2 class="text-adm-heading text-adm-base font-sans font-semibold">고객 배송 — 입고 끝난 주문 발송</h2>

      <QueueTabs v-model="orderTab" :tabs="orderTabs" variant="pill" class="mt-4" />
      <Alert v-if="actionError !== ''" variant="destructive" size="sm" class="mt-4">
        <AlertDescription>{{ actionError }}</AlertDescription>
      </Alert>
      <Alert v-if="actionFeedback !== null" :variant="actionFeedback.tone" size="sm" class="mt-4">
        <AlertDescription>{{ actionFeedback.text }}</AlertDescription>
      </Alert>

      <div ref="orderTableScroll" class="mt-5">
        <div class="text-adm-ink-3 mb-2 flex items-center gap-2 font-sans text-xs xl:hidden">
          <span class="min-w-0 flex-1">좌우로 이동해 배송지·입고 상태·주문 금액과 작업 버튼을 확인하세요.</span>
          <Button variant="outline" size="icon-xs" aria-label="고객 배송 표 왼쪽으로 이동" @click="moveTable('order', -1)">
            <ChevronLeftIcon />
          </Button>
          <Button variant="outline" size="icon-xs" aria-label="고객 배송 표 오른쪽으로 이동" @click="moveTable('order', 1)">
            <ChevronRightIcon />
          </Button>
        </div>
        <Table variant="adm" font="sans" class="min-w-[1300px] table-fixed">
          <colgroup>
            <col class="w-[183px]">
            <col class="w-[183px]">
            <col class="w-[400px]">
            <col>
            <col class="w-[153px]">
            <col class="w-[153px]">
            <col class="w-[112px]">
          </colgroup>
          <TableHeader>
            <TableRow>
              <TableHead>주문번호</TableHead>
              <TableHead>고객명</TableHead>
              <TableHead>받는 분 · 배송지</TableHead>
              <TableHead>연결 Case · 입고</TableHead>
              <TableHead>주문 금액</TableHead>
              <TableHead>상태</TableHead>
              <TableHead><span class="sr-only">작업</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="item in orderItems" :key="item.odId" class="h-[66px]">
              <TableCell>
                <span class="leading-4 tabular-nums">{{ item.odId }}</span>
              </TableCell>
              <TableCell>
                <!-- 주문 이메일 = 배송 안내 메일이 가는 곳 — 배송 처리 전에 눈으로 확인한다(옛 화면부터 있던 줄, e2e 1호 B12). -->
                <span class="flex min-w-0 flex-col gap-0.5">
                  <CustomerCell :name="item.customerName" :mb-id="item.mbId" stacked />
                  <span class="text-adm-ink-4 truncate text-xs leading-4" :title="item.customerEmail">{{ item.customerEmail || '이메일 없음' }}</span>
                </span>
              </TableCell>
              <TableCell>
                <span class="flex min-w-0 flex-col gap-0.5">
                  <span class="truncate leading-5 font-medium">
                    {{ item.recipientName || '받는 분 미입력' }} · {{ item.recipientPhone || '연락처 없음' }}
                  </span>
                  <span
                    class="text-adm-ink-4 truncate text-xs leading-4"
                    :title="`${item.recipientZip === '' ? '' : `[${item.recipientZip}] `}${item.recipientAddress}`"
                  >
                    <template v-if="item.recipientZip !== ''">[{{ item.recipientZip }}] </template>{{ item.recipientAddress || '배송지 미입력' }}
                  </span>
                </span>
              </TableCell>
              <TableCell>
                <ul class="flex flex-col gap-1 py-2">
                  <li
                    v-for="entry in activeOrderCases(item)"
                    :key="`${entry.quoteId}-${String(entry.ctId)}`"
                    class="flex min-w-0 items-center gap-1.5"
                  >
                    <RouterLink
                      :to="logisticsCaseTo(entry.quoteId)"
                      :title="entry.title"
                      class="min-w-0 truncate leading-5 font-medium hover:underline"
                    >
                      <span class="text-adm-primary font-bold">[BOM]</span><span class="ml-1">{{ entry.title }}</span>
                    </RouterLink>
                    <StatusChip :variant="orderCaseBadge(entry).variant" class="shrink-0">{{ orderCaseBadge(entry).label }}</StatusChip>
                  </li>
                </ul>
              </TableCell>
              <TableCell>
                <span class="leading-4 font-bold tabular-nums">{{ smartbomFmtWon(item.orderPrice) }}</span>
              </TableCell>
              <TableCell>
                <StatusChip :variant="shipStateBadge(item).variant">{{ shipStateBadge(item).label }}</StatusChip>
              </TableCell>
              <TableCell class="text-right">
                <Button v-if="orderTab === 'to_ship'" variant="adm-primary" size="adm-xs" @click="openShip(item)">배송 처리</Button>
                <Button
                  v-else
                  variant="adm-primary"
                  size="adm-xs"
                  :disabled="completeMut.isPending.value"
                  @click="void completeOrder(item)"
                >
                  구매확정
                </Button>
              </TableCell>
            </TableRow>
            <TableEmptyRow
              v-if="orderItems.length === 0"
              variant="adm"
              :colspan="7"
              :loading="orderQuery.isFetching.value"
              text="해당 상태의 주문이 없습니다."
            >
              <template v-if="listOrigin === 'smt'">SMT 의뢰의 고객 배송은 SMT 「생산·납품」에서 합니다.</template>
              <template v-else-if="orderTab === 'to_ship'">
                배송 처리 대기 주문이 없습니다.<br>
                입고확인이 끝나면 여기로 들어옵니다.
              </template>
              <template v-else>배송 중인 주문이 없습니다.</template>
            </TableEmptyRow>
          </TableBody>
        </Table>
      </div>
      <ListPagination
        variant="numbers"
        class="mt-[26px]"
        :page="orderFilters.page"
        :page-size="orderFilters.pageSize"
        :total="orderTotal"
        @update:page="(page: number) => (orderFilters = { ...orderFilters, page })"
      />
    </section>

    <!-- 선적 처리(Case 상세와 같은 대화상자) -->
    <ShipmentDialog
      :open="selected !== null && selectedPo !== null"
      :quote-id="selectedQuoteId ?? ''"
      :po="selectedPo"
      @close="selected = null"
    />
    <!-- 배송 처리(D21-3) — 운송장 입력 → 준비(필요 시)→배송 전이 -->
    <CustomerShipDialog :item="shipTarget" @close="shipTarget = null" @done="onShipped" />
  </div>
</template>
