<script setup lang="ts">
import { EllipsisIcon, TriangleAlertIcon } from '@lucide/vue';
import icMail from '@/assets/admin/case/ic-mail.svg';
import icOrder from '@/assets/admin/case/ic-order.svg';
import icQuote from '@/assets/admin/case/ic-quote.svg';
import { smartbomFmtWon } from '@/admin/smartbom';
import AdmSection from '@/next/components/common/AdmSection.vue';
import { Alert, AlertDescription, AlertTitle } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/next/components/ui/dropdown-menu';
import { Input } from '@/next/components/ui/input';
import { Textarea } from '@/next/components/ui/textarea';
import { EMAIL_FEEDBACK_VARIANT } from '@/next/components/smartbom/smartbom-badges';
import { useSmartbomCaseContext } from './useSmartbomCase';

// 검토·고객 회신(피그마 02-1-1 「검토 고객 회신」 모양) — 비용(예상 자동값 읽기 전용) · 확정가(체크박스 없이 바로 입력 — 2026-10-06 사용자 결정,
// docs/SMARTBOM_PARTNER_RFQ.md §6) · 회신 메모 · 내부 메모 · 저장/미리보기/회신 확정/재발송/마감.
// 확정가 = 고객 주문 게이트(D16-1). 검토 중 미등록이면 예상값을 제안으로 채우고, 비어 있으면 경고를 상시 보인다.
const {
  detail,
  reviewEditable,
  form,
  patch,
  completeReview,
  sendAnswerEmail,
  actionError,
  emailActionFeedback,
  fillConfirmedFromExpected,
  clearConfirmed,
  setConfirmedField,
  finalConfirmedTotal,
  confirmedIsSuggestion,
  confirmedTotalDiff,
  withVat,
  confirmedTotalVat,
  saveReview,
  openEstimatePreview,
  openCompletion,
  openResendEmail,
  openQuoteClosing,
  adminReviewPendingCount,
} = useSmartbomCaseContext();

/** 진입 맥락(?from=)이 품목·검토를 접었다 — 머리 줄과 [펼치기]만(품목 확인과 같은 묶음 'items'). */
defineProps<{ collapsed?: boolean }>();
const emit = defineEmits<{ expand: [] }>();
</script>

<template>
  <!-- 피그마 Samplepcb_Admin 「02-1-1 BOM_진행현황 상세」의 「검토·고객 회신」 — 제목 줄(+고칠 수 없을 때의 설명) →
       검은 윗선 아래 「고객 견적」 띠(예상 · 자동값 읽기 전용) → 「확정가」 머리 줄(동작) + 위아래 선 상자(확정 운송료 ·
       관리비 · 총액, 회신 메모, 내부 메모) → 저장·미리보기·회신 확정 줄. 접힘은 진입 맥락(?from=)이 정한다. -->
  <AdmSection v-if="detail !== null" title="검토·고객 회신" :collapsed="collapsed" @expand="emit('expand')">
    <template v-if="!reviewEditable" #description>
      현재 견적 상태에서는 금액과 회신 내용을 변경할 수 없습니다.<template v-if="detail.status === 'answered' || detail.status === 'closed'"> 이메일은 확정된 내용으로 다시 보낼 수 있습니다.</template>
    </template>

    <div class="flex flex-col gap-4 pt-2.5 font-sans">
      <!-- ── 고객 견적 — 예상(자동: 부품 합계 + 설정 기본 운송료·관리비), 전 금액 VAT 별도 ── -->
      <div class="flex flex-col gap-2.5">
        <span class="text-adm-ink text-adm-md inline-flex items-center gap-1 leading-4 font-medium">
          <img :src="icQuote" alt="">
          고객 견적
        </span>
        <div class="border-adm-line-mid flex flex-wrap items-stretch border-y">
          <div
            class="flex h-25 min-w-43.5 flex-col justify-center gap-3 px-3"
            title="세트당 BOM 수량에 제작·예비 세트 수를 합산 적용한 뒤 MOQ와 주문배수를 반영해 주문수량을 계산합니다."
          >
            <p class="text-adm-ink-4 text-adm-sm leading-4">주문 내역</p>
            <div class="flex flex-col gap-0.5">
              <p class="text-adm-ink text-adm-md leading-5 whitespace-nowrap tabular-nums">
                세트 {{ detail.setQty.toLocaleString('ko-KR') }}·예비 {{ detail.spareQty.toLocaleString('ko-KR') }} =
                <b>적용 {{ (detail.setQty + detail.spareQty).toLocaleString('ko-KR') }}세트</b>
              </p>
              <p class="text-adm-primary text-xs leading-4">주문 수량·부품 합계 산정 기준</p>
            </div>
          </div>
          <div class="flex h-25 w-43.5 flex-col justify-center gap-3 px-3 text-right">
            <p class="text-adm-ink-4 text-adm-sm leading-4">부품 합계 (선정 반영)</p>
            <p class="text-adm-ink text-base leading-5 font-bold tabular-nums">{{ smartbomFmtWon(detail.itemsTotal) }}</p>
          </div>
          <div class="flex h-25 w-43.5 flex-col justify-center gap-3 px-3 text-right">
            <p class="text-adm-ink-4 text-adm-sm leading-4">운송료 (설정 기본값)</p>
            <p class="text-adm-ink text-base leading-5 font-bold tabular-nums">{{ smartbomFmtWon(detail.shippingFee) }}</p>
          </div>
          <div class="flex h-25 w-43.5 flex-col justify-center gap-3 px-3 text-right">
            <p class="text-adm-ink-4 text-adm-sm leading-4">관리비 (설정 기본값)</p>
            <p class="text-adm-ink text-base leading-5 font-bold tabular-nums">{{ smartbomFmtWon(detail.managementFee) }}</p>
          </div>
          <div class="bg-adm-highlight flex h-25 w-43.5 flex-col items-end justify-center gap-2.5 px-3 text-right">
            <p class="text-adm-ink-4 text-adm-sm leading-4">예상 총액 (VAT 별도)</p>
            <p class="text-adm-primary text-xl leading-5 font-black tabular-nums">{{ smartbomFmtWon(detail.finalTotal) }}</p>
            <p class="text-adm-ink-4 text-xs leading-4 tabular-nums">VAT 포함 시 {{ withVat(detail.finalTotal) }}</p>
          </div>
        </div>
      </div>

      <!-- ── 확정가 — 체크박스 없이 바로 입력 ── -->
      <div class="flex flex-col gap-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2.5">
          <span class="text-adm-ink text-adm-md inline-flex items-center gap-1 leading-4 font-medium">
            <img :src="icOrder" alt="">
            확정가 (등록 시 고객 주문 가능)
          </span>
          <div class="flex flex-wrap items-center gap-2">
            <template v-if="reviewEditable">
              <Button
                variant="adm-outline"
                size="adm-xs"
                title="운송료·관리비 기본값과 선정 반영 예상 총액으로 채웁니다"
                @click="fillConfirmedFromExpected"
              >
                예상값으로
              </Button>
              <Button
                variant="adm-soft"
                size="adm-xs"
                title="확정가 없이 회신하려면 비우고 저장하세요 — 고객은 예상 금액만 보고 주문할 수 없습니다"
                @click="clearConfirmed"
              >
                비우기
              </Button>
            </template>
            <Button
              v-if="detail.status === 'answered' || detail.status === 'closed'"
              variant="adm-outline"
              size="adm-xs"
              :disabled="sendAnswerEmail.isPending.value"
              @click="openResendEmail"
            >
              <img :src="icMail" alt="" width="14" height="14">
              회신 이메일 다시 보내기
            </Button>
          </div>
        </div>

        <div class="border-adm-line-mid flex flex-col gap-3.5 border-y py-3">
          <Alert v-if="finalConfirmedTotal === null" variant="warning" size="sm">
            <TriangleAlertIcon />
            <AlertTitle>확정가 없음 — 고객은 예상 금액만 볼 수 있고 주문(결제)할 수 없습니다.</AlertTitle>
            <AlertDescription>확정 총액을 입력하거나 [예상값으로]를 누른 뒤 저장하세요.</AlertDescription>
          </Alert>
          <Alert v-else-if="confirmedIsSuggestion" variant="info" size="sm">
            <AlertDescription>예상값을 확정가 제안으로 채웠습니다 — 저장하거나 고객 회신을 확정하면 이 금액으로 등록됩니다.</AlertDescription>
          </Alert>

          <div class="flex flex-col gap-1">
            <div class="flex flex-wrap items-start gap-3.5">
              <div class="flex w-97.5 max-w-full flex-col gap-1">
                <label for="bom-confirmed-shipping" class="text-adm-label text-adm-md py-1.25 leading-tight font-medium">확정 운송료</label>
                <Input
                  id="bom-confirmed-shipping"
                  variant="adm-sm"
                  type="number"
                  min="0"
                  inputmode="numeric"
                  class="tabular-nums"
                  :model-value="form.confirmedShippingFee ?? ''"
                  :disabled="!reviewEditable"
                  @update:model-value="setConfirmedField('confirmedShippingFee', $event)"
                />
              </div>
              <div class="flex w-97.5 max-w-full flex-col gap-1">
                <label for="bom-confirmed-management" class="text-adm-label text-adm-md py-1.25 leading-tight font-medium">확정 관리비</label>
                <Input
                  id="bom-confirmed-management"
                  variant="adm-sm"
                  type="number"
                  min="0"
                  inputmode="numeric"
                  class="tabular-nums"
                  :model-value="form.confirmedManagementFee ?? ''"
                  :disabled="!reviewEditable"
                  @update:model-value="setConfirmedField('confirmedManagementFee', $event)"
                />
              </div>
              <div class="flex w-97.5 max-w-full flex-col gap-1">
                <label for="bom-confirmed-total" class="text-adm-label text-adm-md py-1.25 leading-tight font-medium">확정 총액 (VAT 별도)</label>
                <Input
                  id="bom-confirmed-total"
                  variant="adm-sm"
                  type="number"
                  min="0"
                  inputmode="numeric"
                  class="tabular-nums"
                  :model-value="form.confirmedTotal ?? ''"
                  :disabled="!reviewEditable"
                  @update:model-value="setConfirmedField('confirmedTotal', $event)"
                />
              </div>
            </div>
            <p v-if="reviewEditable && confirmedTotalDiff !== null" class="text-adm-chip-warning pt-1 text-xs font-medium">
              지금 예상 총액({{ smartbomFmtWon(detail.finalTotal) }})과
              {{ confirmedTotalDiff > 0 ? '+' : '−' }}{{ smartbomFmtWon(Math.abs(confirmedTotalDiff)) }} 차이 — 품목 선정이
              바뀌었으면 [예상값으로]로 맞추세요.
            </p>
            <p class="text-adm-ink-4 pt-1 text-xs">
              참고: VAT 포함 시 {{ confirmedTotalVat }} — 부가세는 저장하지 않습니다(전 금액 VAT 별도). 검토 중 저장값은
              관리자 초안이며, 고객 회신 확정 후 공개되고 [주문하기]가 열립니다.
            </p>
          </div>

          <div class="flex flex-col gap-1">
            <label for="bom-answer-note" class="text-adm-label text-adm-md py-1.25 leading-tight font-medium">고객 회신 메모 (고객에게 표시)</label>
            <Textarea
              id="bom-answer-note"
              v-model="form.answerNote"
              variant="adm-sm"
              rows="2"
              placeholder="메모 내용을 입력해 주세요"
              :disabled="!reviewEditable"
            />
          </div>
          <div class="flex flex-col gap-1">
            <label for="bom-admin-memo" class="text-adm-label text-adm-md py-1.25 leading-tight font-medium">내부 메모 (고객 미노출)</label>
            <Textarea
              id="bom-admin-memo"
              v-model="form.adminMemo"
              variant="adm-sm"
              rows="2"
              placeholder="메모 내용을 입력해 주세요"
              :disabled="!reviewEditable"
            />
          </div>
        </div>
      </div>

      <div v-if="reviewEditable || detail.status === 'reviewing' || detail.status === 'answered'" class="flex flex-wrap items-center gap-2">
        <Button v-if="reviewEditable" variant="adm-outline" size="adm-xs" :disabled="patch.isPending.value" @click="void saveReview()">
          저장
        </Button>
        <Button
          v-if="detail.status === 'reviewing'"
          variant="adm-outline"
          size="adm-xs"
          :disabled="patch.isPending.value"
          @click="void openEstimatePreview()"
        >
          견적서 미리보기
        </Button>
        <span
          v-if="detail.status === 'reviewing' && adminReviewPendingCount > 0"
          class="text-adm-chip-warning text-adm-sm font-medium"
          role="status"
        >
          확인 필요 {{ adminReviewPendingCount }}건
        </span>
        <Button
          v-if="detail.status === 'reviewing'"
          variant="adm-primary"
          size="adm-xs"
          :disabled="patch.isPending.value || completeReview.isPending.value || adminReviewPendingCount > 0"
          :title="adminReviewPendingCount > 0 ? `관리자 확인이 끝나지 않은 품목이 ${String(adminReviewPendingCount)}개 있습니다` : ''"
          @click="openCompletion"
        >
          고객 회신 확정
        </Button>
        <DropdownMenu v-if="detail.status === 'answered'">
          <DropdownMenuTrigger as-child>
            <Button variant="adm-soft" size="adm-xs" class="ml-auto">
              <EllipsisIcon class="size-3.5" />
              추가 작업
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="w-60">
            <DropdownMenuItem :disabled="patch.isPending.value" @select="openQuoteClosing">
              <div class="flex flex-col">
                <span class="font-medium">견적 마감</span>
                <span class="text-muted-foreground text-xs">더 진행하지 않는 견적의 신규 주문을 닫습니다.</span>
              </div>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Alert v-if="actionError !== ''" variant="destructive" size="sm">
        <AlertDescription>{{ actionError }}</AlertDescription>
      </Alert>
      <Alert v-if="emailActionFeedback !== null" :variant="EMAIL_FEEDBACK_VARIANT[emailActionFeedback.tone]" size="sm">
        <AlertDescription>{{ emailActionFeedback.text }}</AlertDescription>
      </Alert>
    </div>
  </AdmSection>
</template>
