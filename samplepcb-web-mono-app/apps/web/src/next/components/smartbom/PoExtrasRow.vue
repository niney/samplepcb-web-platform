<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  BOM_MD_PO_STATUS_LABELS,
  BOM_REMITTANCE_STATUS_LABELS,
  type AdminBomPoViewType,
  type BomMdPoStatusType,
  type BomRemittanceStatusType,
} from '@sp/api-contract';
import { fmtKstDate, kstToday } from '@sp/utils';
import icRow from '@/assets/admin/case/ic-sub-row.svg';
import { partnerAmountText } from '@/admin/bom-partner-money';
import { smartbomFmtWon } from '@/admin/smartbom';
import { partnerPortalActAsUrl } from '@/admin/useAdminPartners';
import { useBomRemittanceEditor } from '@/admin/useBomRemittanceEditor';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import { Input } from '@/next/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import AdmDateInput from '@/next/components/common/AdmDateInput.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';

// 발주서 한 줄 아래에 붙는 덧줄 — 옛 components/admin/smartbom/BomPoExtrasRow.vue 의 짝(같은 props).
// 송금 기록(D48)과 마스터딜러의 하위 발주(D47). 사람 협력사 발주에만 뜬다.

const props = defineProps<{ po: AdminBomPoViewType; colspan: number }>();

const open = ref(false);
const poIdRef = computed(() => props.po.poId);
const editor = useBomRemittanceEditor(poIdRef, open);
const summary = computed(() => props.po.remittance);

type Variant = 'success' | 'warning' | 'info' | 'danger' | 'secondary';
const REMIT_VARIANT: Record<BomRemittanceStatusType, Variant> = {
  unpaid: 'secondary',
  partial: 'warning',
  paid: 'success',
  over: 'danger',
};
const CHILD_VARIANT: Record<BomMdPoStatusType, Variant> = {
  issued: 'info',
  confirmed: 'warning',
  shipped: 'warning',
  received: 'success',
};
</script>

<template>
  <!-- 피그마 Samplepcb_Admin 「02-1-1 BOM_진행현황 상세」 조달·발주서의 송금 덧줄 — 옅은 바탕(adm-sub) · 왼쪽 꺾인 화살표 ·
       「송금 [알약] 지급/잔액 [송금 기록]」 한 줄, 펼치면 기록 표와 송금일 · 금액 · 메모 입력 줄. -->
  <TableRow v-if="summary !== null || po.childPos.length > 0" data-testid="bom-po-extras" :data-po-id="po.poId">
    <TableCell :colspan="colspan" class="bg-adm-sub whitespace-normal">
      <div class="flex flex-col gap-3 py-3.25">
        <div v-if="summary !== null" class="flex items-start gap-1">
          <span class="flex h-5.5 shrink-0 items-center"><img :src="icRow" alt=""></span>
          <div class="flex min-w-0 flex-1 flex-col gap-2.5">
            <!-- 송금 — 얼마를 발주했고 실제로 얼마가 나갔는가 -->
            <div class="flex min-h-5.5 flex-wrap items-center gap-x-5 gap-y-1">
              <span class="flex items-center gap-2.5">
                <span class="text-adm-ink font-sans text-sm leading-5 font-medium">송금</span>
                <StatusChip :variant="REMIT_VARIANT[summary.status]">{{ BOM_REMITTANCE_STATUS_LABELS[summary.status] }}</StatusChip>
              </span>
              <span class="text-adm-ink-3 text-xs leading-6 tabular-nums">
                지급 {{ partnerAmountText(summary.paidAmount, summary.currency) }} /
                {{ partnerAmountText(summary.poAmount, summary.currency) }}
                · 잔액 {{ partnerAmountText(summary.balance, summary.currency) }}
              </span>
              <span
                v-if="summary.fxDiffKrw !== null && summary.fxDiffKrw !== 0"
                class="text-xs leading-6 font-medium tabular-nums"
                :class="summary.fxDiffKrw > 0 ? 'text-adm-danger' : 'text-adm-chip-success'"
                title="실제 송금 환율과 발주서 장부 환율의 차이(원). 양수 = 장부보다 더 나갔습니다."
              >
                환차 {{ summary.fxDiffKrw > 0 ? '+' : '' }}{{ smartbomFmtWon(summary.fxDiffKrw) }}
              </span>
              <Button variant="adm-toggle" size="adm-toggle-text" :aria-expanded="open" @click="open = !open">
                {{ open ? '송금 기록 접기' : '송금 기록' }}
              </Button>
            </div>

            <div v-if="open" class="flex flex-col gap-2.5" data-testid="bom-remittance-editor">
              <p v-if="editor.loading.value" class="text-adm-ink-3 text-xs">불러오는 중…</p>
              <template v-else-if="editor.data.value !== null">
                <Table v-if="editor.data.value.items.length > 0" variant="adm" font="sans">
                  <TableHeader>
                    <TableRow>
                      <TableHead>송금일</TableHead>
                      <TableHead class="text-right">금액</TableHead>
                      <TableHead class="text-right">실제 환율</TableHead>
                      <TableHead class="text-right">원화</TableHead>
                      <TableHead class="text-right">환차</TableHead>
                      <TableHead>메모</TableHead>
                      <TableHead>기록자</TableHead>
                      <TableHead><span class="sr-only">동작</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow v-for="row in editor.data.value.items" :key="row.id" class="h-10">
                      <TableCell class="text-adm-ink-2 tabular-nums">{{ fmtKstDate(row.remittedOn) }}</TableCell>
                      <TableCell class="text-right font-medium tabular-nums">{{ partnerAmountText(row.amount, row.currency) }}</TableCell>
                      <TableCell class="text-adm-ink-2 text-right tabular-nums">
                        {{ row.exchangeRate === null ? '—' : row.exchangeRate.toLocaleString('ko-KR') }}
                      </TableCell>
                      <TableCell class="text-adm-ink-2 text-right tabular-nums">{{ row.krwAmount === null ? '—' : smartbomFmtWon(row.krwAmount) }}</TableCell>
                      <TableCell class="text-adm-ink-2 text-right tabular-nums">{{ row.fxDiffKrw === null ? '—' : smartbomFmtWon(row.fxDiffKrw) }}</TableCell>
                      <TableCell class="text-adm-ink-2 max-w-40 truncate" :title="row.memo ?? ''">{{ row.memo ?? '' }}</TableCell>
                      <TableCell class="text-adm-ink-3">{{ row.createdBy }}</TableCell>
                      <TableCell class="text-right">
                        <Button
                          variant="adm-soft"
                          size="adm-xs"
                          :disabled="editor.busy.value"
                          title="잘못 적은 기록은 지우고 다시 적습니다"
                          @click="void editor.remove(row.id)"
                        >
                          삭제
                        </Button>
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
                <p v-else class="text-adm-ink-3 text-xs">아직 송금 기록이 없습니다.</p>

                <!-- 입력 줄 — 송금일(390) · 금액(390) · [실제 환율(390)] · 메모(나머지) · 단추는 입력칸 높이에 맞춰 아래로. -->
                <div class="flex flex-wrap items-start gap-3.5">
                  <div class="flex w-97.5 flex-col gap-1">
                    <label :for="`bom-remit-on-${po.poId}`" class="text-adm-label text-adm-md py-1.25 leading-tight font-medium">송금일</label>
                    <div class="flex items-center gap-2.5">
                      <AdmDateInput
                        :id="`bom-remit-on-${po.poId}`"
                        :model-value="editor.draft.value.remittedOn"
                        @update:model-value="editor.draft.value.remittedOn = $event"
                      />
                      <Button variant="adm-outline" size="adm-xs" class="w-12" @click="editor.draft.value.remittedOn = kstToday()">오늘</Button>
                    </div>
                  </div>
                  <div class="flex w-97.5 flex-col gap-1">
                    <label :for="`bom-remit-amount-${po.poId}`" class="text-adm-label text-adm-md flex items-center gap-2.5 py-1.25 leading-tight font-medium">
                      금액 ({{ editor.data.value.summary.currency }})
                      <span v-if="editor.data.value.summary.balance > 0" class="text-adm-ink-2 text-adm-sm font-normal">기본값 : 잔액</span>
                    </label>
                    <Input
                      :id="`bom-remit-amount-${po.poId}`"
                      v-model="editor.draft.value.amount"
                      variant="adm-sm"
                      type="number"
                      min="0"
                      step="any"
                      class="tabular-nums"
                      aria-label="송금 금액"
                    />
                  </div>
                  <div v-if="editor.foreign.value" class="flex w-97.5 flex-col gap-1">
                    <label :for="`bom-remit-rate-${po.poId}`" class="text-adm-label text-adm-md py-1.25 leading-tight font-medium">실제 환율</label>
                    <Input
                      :id="`bom-remit-rate-${po.poId}`"
                      v-model="editor.draft.value.exchangeRate"
                      variant="adm-sm"
                      type="number"
                      min="0"
                      step="any"
                      class="tabular-nums"
                      :placeholder="editor.data.value.bookedRate === null ? '고시 환율' : `장부 ${editor.data.value.bookedRate.toLocaleString('ko-KR')}`"
                      aria-label="실제 적용 환율"
                      title="비워 두면 오늘 고시 환율로 적습니다"
                    />
                  </div>
                  <div class="flex min-w-60 flex-1 flex-col gap-1">
                    <label :for="`bom-remit-memo-${po.poId}`" class="text-adm-label text-adm-md py-1.25 leading-tight font-medium">메모</label>
                    <Input
                      :id="`bom-remit-memo-${po.poId}`"
                      v-model="editor.draft.value.memo"
                      variant="adm-sm"
                      type="text"
                      maxlength="500"
                      placeholder="메모 내용을 입력해 주세요"
                    />
                  </div>
                  <div class="flex items-center gap-2 pt-8.75">
                    <Button variant="adm-outline" size="adm-xs" @click="editor.fillBalance()">잔액 채우기</Button>
                    <Button variant="adm-primary" size="adm-xs" :disabled="editor.busy.value" @click="void editor.submit()">송금 기록 추가</Button>
                  </div>
                </div>
                <Alert v-if="editor.error.value !== ''" variant="destructive" size="sm">
                  <AlertDescription>{{ editor.error.value }}</AlertDescription>
                </Alert>
              </template>
            </div>
          </div>
        </div>

        <!-- 마스터딜러의 하위 발주 — 관리자는 전부 본다. 대신 처리하려면 그 조직으로 대리 접속한다 -->
        <div v-if="po.childPos.length > 0" class="flex items-start gap-1" data-testid="bom-po-children">
          <span class="flex h-5.5 shrink-0 items-center"><img :src="icRow" alt=""></span>
          <div class="flex min-w-0 flex-1 flex-col gap-1.5">
            <p class="flex min-h-5.5 flex-wrap items-center gap-x-2.5 font-sans">
              <span class="text-adm-ink text-sm font-medium">하위 발주 {{ po.childPos.length }}건</span>
              <a
                :href="partnerPortalActAsUrl(po.partnerId)"
                target="_blank"
                rel="noopener"
                class="text-adm-link text-adm-sm ml-auto font-medium hover:underline"
                title="이 마스터딜러의 포털을 새 탭으로 엽니다 — 하위 발주·확인·수령을 대신 처리할 수 있습니다"
              >
                마스터딜러 포털로 대리 접속 →
              </a>
            </p>
            <div
              v-for="child in po.childPos"
              :key="child.mdPoId"
              class="font-noto text-adm-ink-3 flex flex-wrap items-center gap-2 px-2.5 text-xs"
            >
              <StatusChip :variant="CHILD_VARIANT[child.status]">{{ BOM_MD_PO_STATUS_LABELS[child.status] }}</StatusChip>
              <span class="text-adm-ink text-sm">{{ child.partnerName }}</span>
              <span class="tabular-nums">{{ partnerAmountText(child.totalAmount, child.currency) }} · {{ child.items.length }}품목</span>
              <span v-if="child.trackingNo !== null">{{ child.carrier ?? '' }} {{ child.trackingNo }}</span>
            </div>
          </div>
        </div>
      </div>
    </TableCell>
  </TableRow>
</template>
