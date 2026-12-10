<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  ADMIN_BOM_LIVE_SUPPLIERS,
  type AdminBomLiveSupplierType,
  type AdminBomRfqViewType,
  type BomQuoteItemType,
} from '@sp/api-contract';
import { fmtKstDate } from '@sp/utils';
import icCopy from '@/assets/admin/case/ic-copy.svg';
import icLink from '@/assets/admin/case/ic-link.svg';
import icQuote from '@/assets/admin/case/ic-quote.svg';
import { smartbomFmtDate } from '@/admin/smartbom';
import { childReplyCountText, isForeignCurrency, partnerAmountText } from '@/admin/bom-partner-money';
import { partnerPortalActAsUrl } from '@/admin/useAdminPartners';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import AdmEmpty from '@/next/components/common/AdmEmpty.vue';
import AdmSection from '@/next/components/common/AdmSection.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { confirmDialog, promptDialog } from '@/next/lib/dialog';
import SelectedProcurementDialog from './SelectedProcurementDialog.vue';
import { bomRfqStatusBadge, procurementKindBadge, type ProcurementProviderKind } from './smartbom-badges';

// Case 상세의 협력사 견적요청 섹션 — 옛 components/admin/smartbom/BomRfqPanel.vue 의 짝(같은 props·emits).
// 발송·회신 현황 + 대리 입력 진입 + 선정 공급처 요약. 공급사 시세는 여기 없다(후보/구매 조건 원장 파생 —
// 부품행의 선정 구매 조건이 그 자리, D6).
// 모양은 피그마 Samplepcb_Admin 「02-1-1 BOM_진행현황 상세」(324:4454, 2026-12-10): 제목에 협력사·회신·회신 대기 수,
// 선정 공급사 카드(173px — API 초록 · RFQ 파랑 테두리 알약), 그 아래 adm 표(열 시작 = 시안 x 좌표). 진입 맥락이 접으면 머리 줄만.
// 납기 열은 회신 납기 하나다 — PCB 의 '제시 → 회신' 과 달리 BOM 견적요청에는 제시 납기가 없다.

const props = defineProps<{
  collapsed?: boolean;
  rfqs: AdminBomRfqViewType[];
  scopeItems: BomQuoteItemType[];
  supplierComparisonTargetCount: number;
  loading: boolean;
  canSend: boolean; // reviewing 에서만 발송·선정 가능
  /** 품목 표에서 체크한 다음 발송 행 수(§6.13) — 0=전체 발송. 버튼에 보여 체크가 걸려 있음을 알린다. */
  selectedItemCount?: number;
  busy?: boolean;
  actionNotice?: string;
  actionError?: string;
}>();
const emit = defineEmits<{
  expand: [];
  send: [];
  reply: [rfq: AdminBomRfqViewType];
  compare: [];
  reissueLink: [rfq: AdminBomRfqViewType]; // 매직링크 재발급(§6.9 — 구 토큰 즉시 무효)
}>();

// 매직링크 [복사](§6.9) — 메일 유실·전화 안내 시 수동 전달용. URL 은 현재 origin 기준.
const copiedRfqId = ref<number | null>(null);
async function copyMagicLink(rfq: AdminBomRfqViewType): Promise<void> {
  if (rfq.magicToken === null) return;
  const url = `${window.location.origin}/app/rfq-reply/${rfq.magicToken}`;
  try {
    await navigator.clipboard.writeText(url);
    copiedRfqId.value = rfq.rfqId;
    window.setTimeout(() => {
      if (copiedRfqId.value === rfq.rfqId) copiedRfqId.value = null;
    }, 1500);
  } catch {
    // 클립보드가 막힌 환경 — 링크를 입력칸에 담아 직접 복사하게 한다(옛 window.prompt 자리).
    await promptDialog({
      title: '링크 복사에 실패했습니다',
      description: '아래 링크를 직접 복사하세요.',
      fields: [{ name: 'url', label: `${rfq.partnerName} 회신 링크`, value: url }],
      confirmLabel: '닫기',
    });
  }
}

async function reissue(rfq: AdminBomRfqViewType): Promise<void> {
  if (
    !(await confirmDialog({
      message: `${rfq.partnerName}의 회신 링크를 재발급할까요?\n기존에 보낸 링크는 즉시 무효가 됩니다.`,
      confirmLabel: '재발급',
      tone: 'danger',
    }))
  ) {
    return;
  }
  emit('reissueLink', rfq);
}

const activeQuotedCount = computed(() => props.rfqs.filter((r) => r.status === 'quoted').length);
const comparisonAvailable = computed(() => activeQuotedCount.value > 0 || props.supplierComparisonTargetCount > 0);
const repliedCount = computed(() => props.rfqs.filter((r) => r.respondedAt !== null).length);
const pendingCount = computed(() => props.rfqs.filter((r) => r.status === 'requested').length);

interface SelectedProcurementProvider {
  key: string;
  name: string;
  kind: ProcurementProviderKind;
  items: BomQuoteItemType[];
}

const LIVE_SUPPLIER_NAMES: Record<AdminBomLiveSupplierType, string> = {
  digikey: 'DigiKey',
  mouser: 'Mouser',
  unikeyic: 'UniKeyIC',
};

// 선정 공급처 묶음 — API 3사는 늘 칸을 두고(0건이면 '미선정'), 협력사 회신·기타 구매처는 선정 품목이 있을 때만.
const selectedProcurementProviders = computed<SelectedProcurementProvider[]>(() => {
  const groups = new Map<string, SelectedProcurementProvider>();
  for (const supplier of ADMIN_BOM_LIVE_SUPPLIERS) {
    groups.set(`supplier:${supplier}`, {
      key: `supplier:${supplier}`,
      name: LIVE_SUPPLIER_NAMES[supplier],
      kind: 'supplier',
      items: [],
    });
  }
  const rfqProviderByOfferKey = new Map<string, SelectedProcurementProvider>();
  for (const rfq of props.rfqs) {
    const key = `partner:${String(rfq.rfqId)}`;
    const provider = groups.get(key) ?? { key, name: rfq.partnerName, kind: 'partner' as const, items: [] };
    groups.set(key, provider);
    for (const reply of rfq.items) {
      rfqProviderByOfferKey.set(`rfq:${String(reply.rfqItemId)}`, provider);
    }
  }
  for (const item of props.scopeItems) {
    const offer = item.selectedOffer;
    if (offer === null) continue;
    const offerKey = offer.offerKey;
    let provider = offerKey === null ? undefined : rfqProviderByOfferKey.get(offerKey);
    if (provider === undefined && offerKey?.startsWith('rfq:') === true) {
      const key = `partner:unresolved:${offer.supplier.toLocaleLowerCase()}`;
      provider = groups.get(key) ?? { key, name: offer.supplier, kind: 'partner', items: [] };
      groups.set(key, provider);
    }
    if (provider === undefined) {
      const supplier = ADMIN_BOM_LIVE_SUPPLIERS.find((code) => code === offer.supplier.toLocaleLowerCase());
      if (supplier !== undefined) provider = groups.get(`supplier:${supplier}`);
    }
    if (provider === undefined) {
      const key = `other:${offer.supplier.toLocaleLowerCase()}`;
      provider = groups.get(key) ?? { key, name: offer.supplier, kind: 'other', items: [] };
      groups.set(key, provider);
    }
    provider.items.push(item);
  }
  const suppliers = ADMIN_BOM_LIVE_SUPPLIERS.flatMap((supplier) => {
    const provider = groups.get(`supplier:${supplier}`);
    return provider === undefined ? [] : [provider];
  });
  const others = [...groups.values()]
    .filter((provider) => provider.kind !== 'supplier' && provider.items.length > 0)
    .sort((left, right) => left.name.localeCompare(right.name, 'ko'));
  return [...suppliers, ...others];
});

const selectedProcurementItemCount = computed(() => props.scopeItems.filter((item) => item.selectedOffer !== null).length);
const selectedProcurementTotal = computed(() =>
  props.scopeItems.reduce((sum, item) => sum + (item.selectedOffer === null ? 0 : (item.lineTotalKrw ?? 0)), 0),
);
const selectedProviderKey = ref<string | null>(null);
const selectedProvider = computed(
  () => selectedProcurementProviders.value.find((provider) => provider.key === selectedProviderKey.value) ?? null,
);

const providerTotal = (provider: SelectedProcurementProvider): number =>
  provider.items.reduce((sum, item) => sum + (item.lineTotalKrw ?? 0), 0);

function openSelectedProvider(provider: SelectedProcurementProvider): void {
  if (provider.items.length === 0) return;
  selectedProviderKey.value = provider.key;
}

const fmtWon = (v: number | null): string => (v === null ? '—' : `${Math.round(v).toLocaleString('ko-KR')}원`);
const replyActionLabel = (rfq: AdminBomRfqViewType): string =>
  rfq.status === 'closed' ? '회신 보기' : rfq.status === 'quoted' ? '회신 보기·수정' : '대리 입력';
</script>

<template>
  <AdmSection title="협력사 견적요청" :ruled="false" :collapsed="props.collapsed" @expand="emit('expand')">
    <template #title>
      협력사 견적요청<template v-if="props.rfqs.length > 0">
        (협력사 {{ props.rfqs.length }} · 회신 {{ repliedCount }} · 회신 대기 {{ pendingCount }})
      </template><template v-else-if="props.collapsed">
        ({{ props.rfqs.length }}건)
      </template>
    </template>
    <template #actions>
      <Button
        v-if="comparisonAvailable"
        variant="adm-outline"
        size="adm-xs"
        :disabled="!props.canSend"
        :title="props.canSend ? '' : '검토 중 상태에서만 선정을 변경할 수 있습니다'"
        @click="emit('compare')"
      >
        공급사 비교·선정
      </Button>
      <Button
        variant="adm-primary"
        size="adm-xs"
        :disabled="!props.canSend"
        :title="props.canSend ? '' : '검토 중 상태에서만 발송할 수 있습니다'"
        @click="emit('send')"
      >
        협력사 견적요청 보내기
        <span v-if="(props.selectedItemCount ?? 0) > 0" class="tabular-nums" title="품목 표에서 체크한 행만 요청합니다">
          · {{ props.selectedItemCount }}행 선택
        </span>
      </Button>
    </template>
    <template v-if="(props.actionNotice ?? '') !== '' || (props.actionError ?? '') !== ''" #description>
      <span v-if="(props.actionNotice ?? '') !== ''" role="status" class="text-adm-chip-success block font-medium">{{ props.actionNotice }}</span>
      <span v-else role="alert" class="text-adm-danger block font-medium">{{ props.actionError }}</span>
    </template>

    <!-- 선정 공급사 — 공급처마다 선정 품목 수·합계, 누르면 품목 목록. API 3사는 늘 칸을 두고(0건이면 '미선정'). -->
    <div class="flex flex-col gap-2.5 pb-3.5">
      <p class="flex flex-wrap items-center gap-x-4 gap-y-1 font-sans">
        <span class="text-adm-ink text-adm-md inline-flex items-center gap-1 leading-4 font-medium">
          <img :src="icQuote" alt="">
          선정 공급사
        </span>
        <span class="text-adm-sm flex flex-wrap items-center gap-x-2.5 gap-y-1 leading-tight">
          <span class="text-adm-ink font-medium">
            선정 <b class="text-adm-primary font-bold">{{ selectedProcurementItemCount }}개</b> · 합계
            <b class="text-adm-primary font-bold tabular-nums">{{ fmtWon(selectedProcurementTotal) }}</b>
          </span>
          <span class="text-adm-ink-2">공급사를 누르면 선정 품목을 확인할 수 있습니다.</span>
        </span>
      </p>
      <div class="flex flex-wrap gap-2.5">
        <Button
          v-for="provider in selectedProcurementProviders"
          :key="provider.key"
          variant="adm-card"
          size="adm-card"
          :data-tone="provider.kind === 'partner' ? 'sub' : undefined"
          :disabled="provider.items.length === 0"
          :title="provider.items.length === 0 ? '선정 품목이 없습니다' : `${provider.name} 선정 품목 보기`"
          @click="openSelectedProvider(provider)"
        >
          <span class="flex min-w-0 items-center gap-1.5">
            <StatusChip :variant="procurementKindBadge(provider.kind).variant" outline>{{ procurementKindBadge(provider.kind).short }}</StatusChip>
            <span class="text-adm-strong min-w-0 truncate text-sm leading-tight font-semibold">{{ provider.name }}</span>
          </span>
          <span class="flex items-center justify-between gap-2 whitespace-nowrap">
            <span class="text-adm-ink-3 text-adm-sm leading-tight">
              <template v-if="provider.items.length > 0">품목 <b class="text-adm-primary font-bold">{{ provider.items.length }}개</b></template>
              <template v-else>미선정</template>
            </span>
            <b class="text-adm-ink text-sm leading-4 font-bold tabular-nums">{{ provider.items.length > 0 ? fmtWon(providerTotal(provider)) : '-' }}</b>
          </span>
        </Button>
      </div>
    </div>

    <Table variant="adm" font="sans" class="min-w-[1280px] table-fixed">
      <colgroup>
        <col class="w-[234px]">
        <col class="w-[140px]">
        <col class="w-[120px]">
        <col class="w-[190px]">
        <col class="w-[190px]">
        <col class="w-[190px]">
        <col class="w-[340px]">
        <col>
      </colgroup>
      <TableHeader ruled>
        <TableRow>
          <TableHead>협력사</TableHead>
          <TableHead><span class="block w-25 text-center">상태</span></TableHead>
          <TableHead>회신 행</TableHead>
          <TableHead>회신 합계</TableHead>
          <TableHead>납기</TableHead>
          <TableHead>메모</TableHead>
          <TableHead>요청 → 회신일</TableHead>
          <TableHead><span class="sr-only">동작</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <template v-for="rfq in props.rfqs" :key="rfq.rfqId">
          <TableRow class="h-12.5">
            <TableCell class="text-sm">{{ rfq.partnerName }}</TableCell>
            <TableCell>
              <span class="flex w-25 justify-center">
                <StatusChip :variant="bomRfqStatusBadge(rfq.status).variant">{{ bomRfqStatusBadge(rfq.status).label }}</StatusChip>
              </span>
            </TableCell>
            <TableCell class="text-sm tabular-nums">
              <span class="inline-flex items-center gap-1.5">
                {{ rfq.repliedItemCount }}<template v-if="rfq.requestedItemIds !== null">/{{ rfq.requestedItemIds.length }}</template>
                <!-- 부분 행 선택(§6.13) — 전체가 아닌 요청은 알약으로 구분 -->
                <StatusChip v-if="rfq.requestedItemIds !== null" variant="secondary" title="일부 부품행만 요청했습니다">부분</StatusChip>
              </span>
            </TableCell>
            <TableCell class="leading-4 tabular-nums">
              <span class="text-sm font-bold">{{ partnerAmountText(rfq.totalAmount, rfq.currency) }}</span>
              <span v-if="isForeignCurrency(rfq.currency) && rfq.totalAmountKrw !== null" class="text-adm-ink-4 block text-xs">
                ≈ {{ fmtWon(rfq.totalAmountKrw) }}
              </span>
            </TableCell>
            <TableCell class="text-adm-ink-2 text-sm">{{ fmtKstDate(rfq.deliveryDate, '-') }}</TableCell>
            <TableCell class="truncate text-sm" :title="rfq.memo ?? ''">{{ rfq.memo ?? '-' }}</TableCell>
            <TableCell class="text-adm-ink-2 text-sm">
              {{ smartbomFmtDate(rfq.requestedAt) }}<template v-if="rfq.respondedAt !== null"> → {{ smartbomFmtDate(rfq.respondedAt) }}</template>
            </TableCell>
            <TableCell>
              <span class="flex flex-wrap items-center justify-end gap-2">
                <Button :variant="rfq.status === 'requested' ? 'adm-outline' : 'adm-soft'" size="adm-xs" @click="emit('reply', rfq)">
                  {{ replyActionLabel(rfq) }}
                </Button>
                <!-- 매직링크(§6.9) — 무로그인 회신 URL 수동 전달·회수 -->
                <Button
                  v-if="rfq.magicToken !== null"
                  variant="adm-outline"
                  size="adm-xs"
                  title="가입 없이 회신할 수 있는 전용 링크를 복사합니다"
                  @click="void copyMagicLink(rfq)"
                >
                  <img :src="icCopy" alt="">
                  {{ copiedRfqId === rfq.rfqId ? '복사됨' : '복사' }}
                </Button>
                <Button
                  variant="adm-outline"
                  size="adm-xs"
                  :disabled="props.busy === true"
                  :title="rfq.magicToken === null ? '이 RFQ 는 링크 발급 전입니다 — 재발급으로 만들 수 있습니다' : '기존 링크를 무효화하고 새 링크를 만듭니다'"
                  @click="void reissue(rfq)"
                >
                  <img :src="icLink" alt="">
                  재발급
                </Button>
              </span>
            </TableCell>
          </TableRow>
          <!-- 마스터딜러의 하위 재요청 — 관리자는 전부 본다. 대신 처리하려면 그 조직으로 대리 접속한다 -->
          <TableRow v-if="rfq.children.length > 0" data-testid="bom-rfq-children">
            <TableCell :colspan="8" class="bg-adm-sub">
              <div class="text-adm-ink-3 flex flex-wrap items-center gap-x-3 gap-y-1 py-3 pl-4.5 text-xs">
                <b class="text-adm-link font-medium">└ 마스터딜러 하위 재요청 {{ childReplyCountText(rfq.children) }}</b>
                <span v-for="child in rfq.children" :key="child.rfqId" class="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span class="text-adm-ink font-medium">{{ child.partnerName }}</span>
                  <StatusChip :variant="bomRfqStatusBadge(child.status).variant">{{ bomRfqStatusBadge(child.status).label }}</StatusChip>
                  <template v-if="child.totalAmount !== null">
                    {{ partnerAmountText(child.totalAmount, child.currency) }} · {{ child.repliedItemCount }}행
                  </template>
                </span>
                <a
                  :href="partnerPortalActAsUrl(rfq.partnerId)"
                  target="_blank"
                  rel="noopener"
                  class="text-adm-link ml-auto font-semibold underline"
                  title="이 마스터딜러의 포털을 새 탭으로 엽니다 — 하위 재요청·선정·마진을 대신 처리할 수 있습니다"
                >
                  마스터딜러 포털로 대리 접속
                </a>
              </div>
            </TableCell>
          </TableRow>
        </template>
        <TableRow v-if="props.rfqs.length === 0">
          <TableCell :colspan="8">
            <AdmEmpty class="-mx-3.5">
              {{ props.loading ? '불러오는 중…' : '아직 발송한 견적요청이 없습니다.' }}
            </AdmEmpty>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>

    <SelectedProcurementDialog
      v-if="selectedProvider !== null"
      :open="selectedProvider !== null"
      :provider-name="selectedProvider.name"
      :provider-kind="selectedProvider.kind"
      :items="selectedProvider.items"
      @close="selectedProviderKey = null"
    />
  </AdmSection>
</template>
