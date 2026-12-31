<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { AdminBomPoCoverageType, AdminBomPoViewType, AdminBomQuoteItemType, AdminBomRfqViewType } from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { bomQuoteItemRefName } from '@sp/utils';
import { partnerAmountText } from '@/admin/bom-partner-money';
import { useCreateBomPos } from '@/admin/useAdminBomPos';
import { useAdminPartnerList, type AdminPartnerFilters } from '@/admin/useAdminPartners';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Checkbox } from '@/next/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/next/components/ui/dialog';
import { Empty, EmptyDescription } from '@/next/components/ui/empty';
import { Field, FieldContent, FieldLabel, FieldTitle } from '@/next/components/ui/field';
import { Input } from '@/next/components/ui/input';
import DialogScrollBody from '@/next/components/common/DialogScrollBody.vue';
import PoGapList from './po/PoGapList.vue';

// 발주서 생성(D18·D20) — 옛 components/admin/smartbom/BomPoCreateModal.vue 의 짝(같은 props·emits).
// 협력사 회신 선정 행 + 공급사 구매 조건 선정 행을 조직별로 미리보고 선택 발행한다. 미리보기는 표시용
// 클라 파생이고 실제 대상·금액은 서버가 재집계·박제한다. mouser·digikey 는 발행 시 자동 실행(카트/리스트),
// 기타 공급사는 발주서만(수동 진행), 발주서에 들어가지 않는 줄(공급사 미등록 · 구매처 미정 …)은 사유마다 안내한다(§6.47).
const props = defineProps<{
  open: boolean;
  quoteId: string;
  scopeItems: AdminBomQuoteItemType[];
  rfqs: AdminBomRfqViewType[];
  existingPos: AdminBomPoViewType[];
  /** SMT 의뢰의 부품 진행 건 — 담당자 확인이 남은 품목이 든 구매처는 발주하지 않는다(docs/SMARTSMT_INTEGRATION.md §35.2). 서버도 막는다. */
  holdUnreviewed?: boolean;
  /** 발주서에 들어가지 않는 구매 줄(§6.47) — 발주서 목록 응답의 것. */
  coverage?: AdminBomPoCoverageType | null;
}>();
const emit = defineEmits<{ close: [] }>();

const AUTOMATED = new Set(['mouser', 'digikey']);

interface DraftLine {
  mpn: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  /** 외화 회신 선정 — 협력사에게 지급할 결제통화 금액("$11.66"). 원화 값은 견적 고정 환율의 추정이다. */
  payText?: string;
  noSku?: boolean; // 공급사 발주인데 SKU 없음 — 자동 실행에서 제외됨
}
interface DraftGroup {
  partnerId: number;
  partnerName: string;
  kind: 'partner' | 'supplier-auto' | 'supplier-manual';
  lines: DraftLine[];
  total: number;
  alreadyIssued: boolean;
  /** 담당자 확인이 남아 이 구매처를 보류하게 하는 품목('U3 TLV75733PDBVR'). */
  unreviewed: string[];
}

// 공급사 조직(supplierCode → partnerId) — 시드 조직 조회(D20 매핑).
const supplierFilters = ref<AdminPartnerFilters>({
  page: 1,
  pageSize: 100,
  tab: 'approved',
  type: 'supplier',
  q: '',
});
const { data: supplierData } = useAdminPartnerList(supplierFilters);
const supplierPartners = computed(() => {
  const map = new Map<string, { partnerId: number; name: string }>();
  for (const partner of supplierData.value?.data.items ?? []) {
    if (partner.supplierCode !== null) {
      map.set(partner.supplierCode, { partnerId: partner.partnerId, name: partner.name });
    }
  }
  return map;
});

// rfqItemId → 협력사 매핑(선정 offerKey 'rfq:{id}' 역참조)
const partnerByRfqItem = computed(() => {
  const map = new Map<number, { partnerId: number; partnerName: string }>();
  for (const rfq of props.rfqs) {
    for (const item of rfq.items) {
      map.set(item.rfqItemId, { partnerId: rfq.partnerId, partnerName: rfq.partnerName });
    }
  }
  return map;
});

const issuedPartnerIds = computed(() => new Set(props.existingPos.map((po) => po.partnerId)));

const groups = computed<DraftGroup[]>(() => {
  const byPartner = new Map<number, DraftGroup>();
  const push = (item: AdminBomQuoteItemType, key: number, name: string, kind: DraftGroup['kind'], line: DraftLine): void => {
    const group = byPartner.get(key) ?? {
      partnerId: key,
      partnerName: name,
      kind,
      lines: [],
      total: 0,
      alreadyIssued: issuedPartnerIds.value.has(key),
      unreviewed: [],
    };
    group.lines.push(line);
    group.total += line.lineTotal;
    if (props.holdUnreviewed && item.adminReview.required && !item.adminReview.completed) group.unreviewed.push(bomQuoteItemRefName(item));
    byPartner.set(key, group);
  };

  for (const item of props.scopeItems) {
    if (!item.included) continue;
    const offer = item.selectedOffer;
    const offerKey = offer?.offerKey ?? null;
    const qty = Math.max(1, item.orderQty);
    const mpn = item.mpn === '' ? '품번 미기재' : item.mpn;

    // ① 협력사 회신 선정(D18)
    if (offerKey?.startsWith('rfq:') === true) {
      const partner = partnerByRfqItem.value.get(Number(offerKey.slice(4)));
      if (partner === undefined) continue;
      const unitPrice = offer?.unitPrice ?? 0;
      const source = offer?.sourcePrice ?? null;
      push(item, partner.partnerId, partner.partnerName, 'partner', {
        mpn,
        qty,
        unitPrice,
        lineTotal: Math.round(unitPrice * qty),
        ...(source === null
          ? {}
          : {
              payText: partnerAmountText(
                Math.round(source.unitPrice * qty * 100) / 100,
                source.currency,
              ),
            }),
      });
      continue;
    }

    // ② 공급사 구매 조건 선정(D20) — 파트너 조직 매핑되는 supplier 만(단가 = KRW 환산 박제)
    if (offer === null) continue;
    const supplierPartner = supplierPartners.value.get(offer.supplier);
    if (supplierPartner === undefined) continue;
    const unitPrice = offer.unitPriceKrw ?? 0;
    push(item, supplierPartner.partnerId, supplierPartner.name, AUTOMATED.has(offer.supplier) ? 'supplier-auto' : 'supplier-manual', {
      mpn,
      qty,
      unitPrice,
      lineTotal: Math.round(unitPrice * qty),
      ...(offer.supplierSku === '' ? { noSku: true } : {}),
    });
  }
  return [...byPartner.values()];
});

// 발주서에 들어가지 않는 줄(§6.47) — 공급사 미등록뿐 아니라 구매처 미정 · 회신 삭제 · 발행 뒤 바뀐 줄까지. 서버가 발주서 생성과
// 같은 분류로 센 값을 그대로 보인다(예전에는 미등록 공급사만 클라이언트에서 세어 구매처 미정 줄이 조용히 빠졌다).
const gapCount = computed(() => (props.coverage?.gaps ?? []).reduce((sum, gap) => sum + gap.items.length, 0));

/** 발주할 수 있는 구매처 — 이미 냈거나 담당자 확인이 남은 구매처는 고를 수 없다. */
const isSelectable = (group: DraftGroup): boolean => !group.alreadyIssued && group.unreviewed.length === 0;

const selected = ref<Set<number>>(new Set());
const memo = ref('');
const error = ref('');

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    // 발주할 수 있는 그룹 전부 기본 선택
    selected.value = new Set(groups.value.filter(isSelectable).map((g) => g.partnerId));
    memo.value = '';
    error.value = '';
  },
);

function toggle(partnerId: number): void {
  const group = groups.value.find((g) => g.partnerId === partnerId);
  if (group === undefined || !isSelectable(group)) return;
  const next = new Set(selected.value);
  if (next.has(partnerId)) next.delete(partnerId);
  else next.add(partnerId);
  selected.value = next;
}

const create = useCreateBomPos();

async function submit(): Promise<void> {
  error.value = '';
  if (selected.value.size === 0) {
    error.value = '발주할 협력사를 1곳 이상 선택해 주세요.';
    return;
  }
  try {
    await create.mutateAsync({
      quoteId: props.quoteId,
      body: {
        partnerIds: [...selected.value],
        memo: memo.value.trim() === '' ? null : memo.value.trim(),
      },
    });
    emit('close');
  } catch (e) {
    error.value = e instanceof ApiRequestError ? e.message : '발주서 생성에 실패했습니다.';
  }
}

const onOpenChange = (open: boolean): void => {
  if (!open) emit('close');
};

const fmt = (v: number): string => v.toLocaleString('ko-KR');
const groupId = (partnerId: number): string => `next-po-create-${String(partnerId)}`;
</script>

<template>
  <Dialog :open="open" @update:open="onOpenChange">
    <DialogContent class="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>발주서 생성</DialogTitle>
        <DialogDescription>
          협력사 회신 선정 행과 공급사 구매 조건 선정 행을 조직별로 발주합니다 — 발주서는 생성 시점 스냅샷으로
          박제(금액 VAT 별도). 협력사는 메일 알림, mouser·digikey 는 발행 즉시 카트 담기/리스트 생성이 자동
          실행됩니다(실결제는 공급사 사이트에서).
        </DialogDescription>
      </DialogHeader>

      <DialogScrollBody>
        <div class="flex flex-col gap-2">
          <Empty v-if="groups.length === 0">
            <EmptyDescription>
              발주 가능한 선정 구매조건이 없습니다 — 협력사 회신 또는 공급사 구매조건을 선정하면 발주 대상이 됩니다.
            </EmptyDescription>
          </Empty>
          <FieldLabel v-for="group in groups" :key="group.partnerId" :for="groupId(group.partnerId)">
            <Field
              orientation="horizontal"
              :data-disabled="isSelectable(group) ? undefined : 'true'"
              :data-testid="`bom-po-group-${String(group.partnerId)}`"
            >
              <Checkbox
                :id="groupId(group.partnerId)"
                :model-value="selected.has(group.partnerId)"
                :disabled="!isSelectable(group)"
                @update:model-value="toggle(group.partnerId)"
              />
              <FieldContent>
                <FieldTitle class="w-full">
                  <span class="flex w-full flex-wrap items-center gap-2">
                    <span>{{ group.partnerName }}</span>
                    <Badge v-if="group.kind === 'supplier-auto'" variant="info">발행 시 자동 실행</Badge>
                    <Badge v-else-if="group.kind === 'supplier-manual'" variant="secondary">수동 진행</Badge>
                    <Badge v-if="group.alreadyIssued" variant="secondary">발행됨</Badge>
                    <Badge v-else-if="group.unreviewed.length > 0" variant="warning">확인 남음 {{ group.unreviewed.length }}건</Badge>
                    <span class="text-muted-foreground ml-auto text-xs font-normal">
                      {{ group.lines.length }}개 품목 · <b class="text-foreground tabular-nums">{{ fmt(group.total) }}원</b> (VAT 별도)
                    </span>
                  </span>
                </FieldTitle>
                <ul class="text-muted-foreground flex w-full flex-col gap-0.5 text-xs">
                  <li v-for="line in group.lines" :key="line.mpn + String(line.qty)" class="flex justify-between gap-2">
                    <span class="flex min-w-0 items-center gap-1">
                      <span class="truncate">{{ line.mpn }}</span>
                      <Badge v-if="line.noSku === true" variant="warning" title="SKU 가 없어 자동 실행에서 제외됩니다">SKU 없음</Badge>
                    </span>
                    <span class="whitespace-nowrap tabular-nums">
                      {{ fmt(line.qty) }} × {{ fmt(line.unitPrice) }} = {{ fmt(line.lineTotal) }}원
                      <span
                        v-if="line.payText !== undefined"
                        class="text-warning ml-1 font-semibold"
                        title="협력사에게는 이 금액을 지급합니다. 원화 값은 추정이며, 발주 장부에는 발행 시점의 실제 환율이 적힙니다."
                      >
                        ({{ line.payText }} 지급)
                      </span>
                    </span>
                  </li>
                </ul>
                <p v-if="!group.alreadyIssued && group.unreviewed.length > 0" class="text-warning text-xs" data-testid="bom-po-held">
                  담당자 확인이 남은 품목 — {{ group.unreviewed.join(', ') }}. 「관리자 품목 확인」에서 확인하면 발주할 수 있습니다.
                </p>
              </FieldContent>
            </Field>
          </FieldLabel>

          <Alert v-if="coverage && gapCount > 0" variant="warning" size="sm">
            <AlertDescription>
              <PoGapList :coverage="coverage" />
            </AlertDescription>
          </Alert>

          <Field class="mt-1">
            <FieldLabel for="next-po-create-memo">발주 메모(협력사에게 표시 — 선택)</FieldLabel>
            <Input id="next-po-create-memo" v-model="memo" type="text" maxlength="2000" placeholder="예: 납기 준수 부탁드립니다" />
          </Field>

          <Alert v-if="error !== ''" variant="destructive" size="sm">
            <AlertDescription>{{ error }}</AlertDescription>
          </Alert>
        </div>
      </DialogScrollBody>

      <DialogFooter>
        <Button variant="outline" @click="emit('close')">취소</Button>
        <Button :disabled="create.isPending.value || groups.length === 0 || selected.size === 0" @click="submit">
          발주서 발행 ({{ selected.size }}곳)
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
