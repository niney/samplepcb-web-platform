<script setup lang="ts">
import { computed } from 'vue';
import {
  SMARTSMT_PART_MATCH_LABELS,
  SMARTSMT_SUBSTITUTE_LABELS,
  SMARTSMT_VALUATION_LABELS,
  smartsmtLabel,
} from '@sp/api-contract';
import { smartbomCaseTo } from '@/next/smartbom-navigation';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { smtBlockReasonLabel, smtBomAttentionReasons, smtBomReviewBadge } from './smt-badges';
import { smtAmount } from './smt-format';
import type { SmtPartsBomLine, SmtPartsBomView, SmtPartsCardView, SmtPartsPriceImport } from './smt-parts';
import SmtSourceMark from './SmtSourceMark.vue';

// 「부품 구매」 카드 — smteyes Order 화면의 부품 구매 카드와 같은 내용(docs/SMARTSMT_INTEGRATION.md §12.6):
// 머리 "141종 · 695개 부품 가격도급 (샘플피씨비 구매) - C1, C2 외 140종" · 금액, 본문 "부품 조달 방식 및 예비품" 표(도급 · 사급 · 예비품) · 대체품.
// 대체품은 견적서 버전 "14" 부터 부품 줄의 substitute 로 온다(§12.22) — 바뀐 부품 · 구분(대체품 적용 / 담당자 수정)을 보이고,
// 원래 품번은 우리 BOM 견적의 원본 품번에서 붙인다. **고객 승인 여부는 오지 않는다**(SmartSMT: 고객 승인 절차 없음) — smteyes 의 "고객 승인" 표기를 옮기지 않는다.
// 관리자에게 더 보이는 것: 가격 없는 줄(금액에 안 들어 있다 — smteyes 는 표시가 없다), 머리 숫자의 내역(구매 · NC · 제외),
// 부품 검색 결과 건수, 금액 근거(PartsEyes 견적 번호 · 세트 · 부품값 합 · NC 차감 · 환율).
// 부품 줄 전부는 「예상 견적」 창의 BOM 견적서가 보이고, 줄별 수량 · 단가는 「견적 확정」 표의 「부품 줄」에서 고친다([부품 줄 열기]).
//
// 부품 블록의 견적 번호(PartsEyes 견적)는 우리 BOM 견적 번호다(§12.17) — 그 견적으로 가는 링크와, 가격 없는 줄마다 BOM 쪽의
// 검토 상태 · 후보 수를 붙인다. [품목 확인 열기] · [후보·근거]는 화면 아래의 「부품 품목 확인」(BOM 상세와 같은 표 · 후보 서랍, §12.18)을
// 연다 — 확인 기록 · 부품 변경은 거기서 한다(emit review · candidates). 이 카드는 그 결과를 요약해 보인다.
//
// BOM 에서 부품을 고쳐도 받은 견적서의 금액은 그대로다 — [BOM 단가 가져오기](emit import)가 BOM 견적의 지금 수량 · 단가를
// 확정 금액의 부품 줄에 넣는다(§12.21 — 저장은 「견적 확정」의 [임시 저장] · [확정]). priceImport 는 화면이 센 건수다(부품 줄이 없는 견적서는 null).
const props = withDefaults(defineProps<{ parts: SmtPartsCardView; bom: SmtPartsBomView; priceImport?: SmtPartsPriceImport | null }>(), {
  priceImport: null,
});
const emit = defineEmits<{ candidates: [line: SmtPartsBomLine]; review: []; import: []; lines: [] }>();
// 머리(요약 · 금액)만 보이고 [상세보기]로 편다 — smteyes Order 화면의 카드와 같은 모양(docs §12.16). 화면이 v-model:open 으로 한꺼번에 편다.
const open = defineModel<boolean>('open', { default: false });

const won = (value: number | null): string => (value === null ? '—' : smtAmount(Math.round(value), props.parts.currency));

// 사급 — 없으면 smteyes 처럼 '없음'.
const customerText = computed(() => {
  const { lines, refs } = props.parts.customer;
  if (lines === 0) return '없음';
  return refs.length === 0 ? `${String(lines)}종` : `${String(lines)}종 · ${refs.slice(0, 5).join(', ')}${refs.length > 5 ? ' …' : ''}`;
});
const splitText = computed(() => {
  const split = props.parts.split;
  if (split === null) return null;
  const parts = [`구매 ${String(split.buy.lines)}종 · ${String(split.buy.refs)}개`];
  if (split.nc.lines > 0) parts.push(`NC ${String(split.nc.lines)}종 · ${String(split.nc.refs)}개(구매 안 함)`);
  if (split.excluded.lines > 0) parts.push(`검색 제외 ${String(split.excluded.lines)}줄(EXCLUDED — 사지 않음)`);
  return `머리의 ${String(props.parts.total.lines)}종 · ${String(props.parts.total.refs)}개 = ${parts.join(' + ')} — REF 수는 PCBA 한 장분.`;
});
const formText = (form: string): string => (form === 'reel' ? '릴' : form);
// 환율 — 기준 시각(fx_at)이 없으면 그렇다고 적는다(판 13 실견적은 null, §12.2).
const fxText = computed(() => {
  const fx = props.parts.fx;
  if (fx === null) return '';
  const where = [fx.source, fx.at ?? '기준 시각 없음'].filter((part): part is string => part !== null).join(', ');
  return `${fx.currency} ${String(fx.rate)} (${where})`;
});

// ── 부품 블록이 가리키는 BOM 견적 ──
const link = computed(() => props.bom.link);
const linked = computed(() => link.value?.state === 'linked' && props.bom.unpriced.some((line) => line.bom !== null));
// 연결이 안 됐거나 견적서를 만든 뒤 BOM 견적이 바뀐 것 — 띠로 알린다.
const linkNotice = computed<string | null>(() => {
  const value = link.value;
  if (value === null) return null;
  if (value.state === 'not_found') return `견적서가 가리키는 BOM 견적 ${value.quoteRef} 을(를) 찾을 수 없습니다 — 지워졌거나 다른 환경의 번호입니다.`;
  if (value.state === 'not_service') {
    return `견적서의 BOM 견적 번호 ${value.quoteRef} 은(는) 이 환경에서 SmartSMT 서비스 계정의 견적이 아닙니다 — 다른 환경의 번호로 보고 잇지 않습니다.`;
  }
  if (value.state === 'line_mismatch') {
    return `BOM 견적의 행 수(${String(value.bomItems ?? 0)})나 REF 가 견적서 부품 줄(${String(props.bom.lineCount)})과 다릅니다 — 견적서를 만든 뒤 BOM 견적이 바뀌었습니다. 줄별 대조는 하지 않습니다.`;
  }
  return null;
});
const driftNotice = computed<string | null>(() => {
  const drift = link.value?.drift ?? null;
  if (drift === null) return null;
  return `BOM 견적의 부품값 합이 견적서를 만든 뒤 바뀌었습니다 — 견적서 ${won(drift.quoted)} → 지금 ${won(drift.now)}. 받은 견적서의 부품 금액은 그대로입니다.`;
});
const BOM_STATUS: Readonly<Record<string, string>> = {
  draft: '작성 중',
  requested: '견적요청',
  reviewing: '검토 중',
  answered: '회신',
  closed: '마감',
  canceled: '취소',
};
const bomStatusText = computed(() => {
  const status = link.value?.bomStatus ?? null;
  return status === null ? '' : (BOM_STATUS[status] ?? status);
});
// 품목 확인 요약 — 줄 대조가 된 견적만 건수를 안다.
const reviewText = computed(() => {
  const { known, required, pending } = props.bom.review;
  if (!known) return '';
  if (required === 0) return '확인 대상 없음';
  return `확인 대상 ${String(required)}건 중 ${String(required - pending)}건 확인`;
});
// BOM 단가 가져오기 — 견적서와 다른 줄이 몇 줄인지, 넣었는지.
const importText = computed(() => {
  const value = props.priceImport;
  if (value === null) return '';
  if (!value.linked) return '부품별 수량 · 단가는 「견적 확정」의 부품 줄에서 고칩니다.';
  if (value.total === 0) return 'BOM 견적의 수량 · 단가가 견적서와 같습니다.';
  const detail = [
    value.priced > 0 ? `가격이 붙은 줄 ${String(value.priced)}` : '',
    value.changed > 0 ? `수량 · 단가가 바뀐 줄 ${String(value.changed)}` : '',
  ].filter((part) => part !== '');
  const done = value.total - value.pending;
  const tail = value.pending === 0 ? ' — 확정 금액에 넣었습니다' : done > 0 ? ` — ${String(done)}줄은 넣었습니다` : '';
  return `BOM 견적과 다른 줄 ${String(value.total)}줄(${detail.join(' · ')})${tail}`;
});
const refsText = (refs: readonly string[]): string =>
  refs.length === 0 ? '—' : `${refs.slice(0, 3).join(', ')}${refs.length > 3 ? ` 외 ${String(refs.length - 3)}` : ''}`;
const unitWon = (value: number | null): string =>
  value === null ? '단가 미환산' : `${value.toLocaleString('ko-KR', { maximumFractionDigits: 2 })}원`;
</script>

<template>
  <SectionCard v-model:open="open" foldable data-testid="smt-parts-card">
    <template #title>부품 구매</template>
    <template #meta>
      <template v-if="!parts.ordered">이 주문에서 사지 않음 — {{ smtBlockReasonLabel(parts.reason) }}</template>
      <template v-else>{{ parts.total.lines }}종 · {{ parts.total.refs }}개 · 도급 (샘플피씨비 구매)<template v-if="parts.headline !== null"> — {{ parts.headline }}</template></template>
    </template>
    <template v-if="parts.ordered" #actions>
      <span class="flex items-baseline gap-2">
        <Badge v-if="bom.review.pending > 0" variant="warning" data-testid="smt-parts-warn">확인 {{ bom.review.pending }}</Badge>
        <span v-if="bom.substitutes.length > 0" class="text-info text-xs" data-testid="smt-parts-substitute-count">대체품 {{ bom.substitutes.length }}종</span>
        <span v-if="parts.unpriced.lines > 0" class="text-warning text-xs">가격 없음 {{ parts.unpriced.lines }}종 별도</span>
        <SmtSourceMark :sources="parts.sources" :currency="parts.currency" :track-label="parts.amount === null ? 'BOM 확정 전' : 'BOM 확정가'" />
        <span class="text-base font-semibold whitespace-nowrap tabular-nums" data-testid="smt-parts-card-amount">{{ smtAmount(parts.amount, parts.currency) }}</span>
      </span>
    </template>
    <template v-if="parts.ordered" #notice>
      <NoticeBand v-if="parts.unpriced.lines > 0" tone="warning" data-testid="smt-parts-card-unpriced">
        <span>
          가격이 없는 줄 {{ parts.unpriced.lines }}종({{ parts.unpriced.refs }}개)은 부품 금액에 들어 있지 않습니다<template v-if="parts.unpriced.names.length > 0">
            — {{ parts.unpriced.names.join(', ') }}<template v-if="parts.unpriced.lines > parts.unpriced.names.length"> 외 {{ parts.unpriced.lines - parts.unpriced.names.length }}종</template></template>.
        </span>
      </NoticeBand>
      <NoticeBand v-if="splitText !== null" tone="muted">{{ splitText }}</NoticeBand>
      <NoticeBand v-if="linkNotice !== null" tone="warning" data-testid="smt-parts-bom-notice">{{ linkNotice }}</NoticeBand>
      <NoticeBand v-if="driftNotice !== null" tone="warning" data-testid="smt-parts-bom-drift">{{ driftNotice }}</NoticeBand>
    </template>

    <template v-if="parts.ordered" #default>
      <!-- 부품 조달 방식 및 예비품 — smteyes 표 그대로 -->
      <div class="flex flex-col gap-1.5">
        <h3 class="text-muted-foreground text-xs font-medium">부품 조달 방식 및 예비품</h3>
        <Table data-testid="smt-parts-supply">
          <TableHeader>
            <TableRow>
              <TableHead>조달 방식</TableHead>
              <TableHead>설명</TableHead>
              <TableHead class="text-right">금액</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>
                <span class="block font-medium">도급 부품</span>
                <span class="text-muted-foreground block text-xs">샘플피씨비가 구매하여 조립하는 부품</span>
              </TableCell>
              <TableCell class="tabular-nums">{{ parts.total.lines }}종 · {{ parts.total.refs }}개</TableCell>
              <TableCell class="text-right font-medium tabular-nums">{{ smtAmount(parts.amount, parts.currency) }}</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>
                <span class="block font-medium">사급 부품</span>
                <span class="text-muted-foreground block text-xs">고객이 직접 구매 · 보유하여 제공하는 부품</span>
              </TableCell>
              <TableCell>{{ customerText }}</TableCell>
              <TableCell class="text-muted-foreground text-right">구매비 제외 · 조립비 적용</TableCell>
            </TableRow>
            <TableRow>
              <TableCell class="font-medium">예비품</TableCell>
              <TableCell>기본 필요 수량에 추가</TableCell>
              <TableCell class="text-muted-foreground text-right">품목별 산출 후 반영 · 현재 합계 미포함</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>

      <!-- 대체품 — 부품 줄의 substitute(견적서 버전 "14"~). 원래 품번은 우리 BOM 견적의 원본 품번 -->
      <div v-if="bom.substitutes.length > 0" class="flex flex-col gap-1.5 border-t pt-3">
        <h3 class="text-muted-foreground text-xs font-medium">
          대체품 {{ bom.substitutes.length }}종 — {{ bom.substitutes.flatMap((line) => line.refs).join(', ') }}
        </h3>
        <Table data-testid="smt-parts-substitutes">
          <TableHeader>
            <TableRow>
              <TableHead>REF</TableHead>
              <TableHead>바뀐 부품</TableHead>
              <TableHead>원래 품번</TableHead>
              <TableHead>구분</TableHead>
              <TableHead>부품 검색</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="line in bom.substitutes" :key="line.line" :data-testid="`smt-parts-substitute-${String(line.line)}`">
              <TableCell class="whitespace-nowrap" :title="line.refs.join(', ')">{{ refsText(line.refs) }}</TableCell>
              <TableCell class="whitespace-normal">
                <span class="block font-medium">{{ line.name === '' ? '품명 없음' : line.name }}</span>
                <span v-if="line.spec !== ''" class="text-muted-foreground block text-xs">{{ line.spec }}</span>
              </TableCell>
              <TableCell :class="line.original === null ? 'text-muted-foreground' : 'font-mono text-xs'">
                {{ line.original ?? (link?.state === 'linked' ? '—' : 'BOM 견적이 이어지지 않아 모름') }}
              </TableCell>
              <TableCell><Badge variant="info">{{ smartsmtLabel(SMARTSMT_SUBSTITUTE_LABELS, line.kind) }}</Badge></TableCell>
              <TableCell>{{ smartsmtLabel(SMARTSMT_PART_MATCH_LABELS, line.match) }}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <p class="text-muted-foreground text-xs">
          고객 승인 여부는 견적서에 오지 않습니다(SmartSMT: 고객 승인 절차가 없고 최종 견적은 담당자가 확인한다) — smteyes 화면의 "고객 승인" 표기를 승인으로 읽지 마세요. 원래 품번은 BOM 견적 원본의 품번입니다.
        </p>
      </div>
      <p v-else class="text-muted-foreground border-t pt-3 text-xs" data-testid="smt-parts-substitutes-none">
        {{ bom.substituteKnown ? '대체품 없음 — 견적서에 대체품으로 표시된 부품이 없습니다.' : '대체품 표시는 견적서 버전 14 부터 옵니다 — 이 견적서에는 없습니다.' }}
      </p>

      <!-- BOM 품목 확인 — 남은 건수와 [품목 확인 열기](화면 아래의 「부품 품목 확인」) -->
      <div
        v-if="link !== null && link.bomId !== null"
        class="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t pt-3"
        data-testid="smt-parts-review-bar"
      >
        <h3 class="text-muted-foreground text-xs font-medium">BOM 품목 확인</h3>
        <Badge v-if="bom.review.known && bom.review.required > 0" :variant="bom.review.pending > 0 ? 'warning' : 'success'">
          {{ bom.review.pending > 0 ? `${String(bom.review.pending)}건 남음` : '확인 완료' }}
        </Badge>
        <span v-if="reviewText !== ''" class="text-muted-foreground text-xs">{{ reviewText }}</span>
        <Button variant="outline" size="xs" class="ml-auto" data-testid="smt-parts-review-open" @click="emit('review')">
          품목 확인 열기
        </Button>
      </div>

      <!-- BOM 단가 → 확정 금액 — BOM 견적의 지금 수량 · 단가를 확정의 부품 줄에 넣는다(§12.21) -->
      <div
        v-if="priceImport !== null"
        class="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t pt-3"
        data-testid="smt-parts-import-bar"
      >
        <h3 class="text-muted-foreground text-xs font-medium">확정 금액 — 부품 줄</h3>
        <span class="text-muted-foreground text-xs" data-testid="smt-parts-import-text">{{ importText }}</span>
        <span class="ml-auto flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="xs" data-testid="smt-parts-lines-open" @click="emit('lines')">부품 줄 열기</Button>
          <Button
            v-if="priceImport.linked"
            variant="outline"
            size="xs"
            :disabled="priceImport.pending === 0"
            data-testid="smt-parts-import"
            @click="emit('import')"
          >
            BOM 단가 가져오기
          </Button>
        </span>
      </div>

      <!-- 가격 없는 부품 — 줄마다 BOM 견적의 검토 상태 · 후보 수, [후보·근거]는 「부품 품목 확인」의 후보 서랍을 연다 -->
      <div v-if="bom.unpriced.length > 0" class="flex flex-col gap-1.5 border-t pt-3">
        <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 class="text-muted-foreground text-xs font-medium">가격 없는 부품 {{ bom.unpriced.length }}종</h3>
          <p v-if="linked" class="text-muted-foreground text-xs" data-testid="smt-parts-bom-summary">
            BOM 견적 기준 — 후보 있음 {{ bom.withCandidates }}종 · 후보 없음 {{ bom.withoutCandidates }}종<template v-if="bom.pricedInBom > 0"> · BOM 에서는 가격이 붙음 {{ bom.pricedInBom }}종</template>
          </p>
        </div>
        <Table data-testid="smt-parts-unpriced">
          <TableHeader>
            <TableRow>
              <TableHead>REF</TableHead>
              <TableHead>부품</TableHead>
              <TableHead>실장</TableHead>
              <TableHead class="text-right">수량</TableHead>
              <TableHead>부품 검색</TableHead>
              <template v-if="linked">
                <TableHead>BOM 검토 상태</TableHead>
                <TableHead>BOM 후보</TableHead>
                <TableHead class="text-right">근거</TableHead>
              </template>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="line in bom.unpriced" :key="line.line" :data-testid="`smt-parts-unpriced-${String(line.line)}`">
              <TableCell class="whitespace-nowrap" :title="line.refs.join(', ')">{{ refsText(line.refs) }}</TableCell>
              <TableCell class="whitespace-normal">
                <span class="block font-medium">{{ line.name === '' ? '품명 없음' : line.name }}</span>
                <span v-if="line.spec !== ''" class="text-muted-foreground block text-xs">{{ line.spec }}</span>
              </TableCell>
              <TableCell>{{ line.mount ?? '—' }}</TableCell>
              <TableCell class="text-right tabular-nums">{{ line.qty === null ? '—' : line.qty.toLocaleString('ko-KR') }}</TableCell>
              <TableCell>{{ smartsmtLabel(SMARTSMT_PART_MATCH_LABELS, line.match) }}</TableCell>
              <template v-if="linked">
                <template v-if="line.bom !== null">
                  <TableCell class="align-top whitespace-normal">
                    <Badge :variant="smtBomReviewBadge(line.bom).variant">{{ smtBomReviewBadge(line.bom).label }}</Badge>
                    <p
                      v-if="line.bom.attention.reasons.length > 0"
                      class="text-muted-foreground mt-1 max-w-44 text-xs"
                      :title="smtBomAttentionReasons(line.bom.attention.reasons, 99)"
                    >
                      {{ smtBomAttentionReasons(line.bom.attention.reasons) }}
                    </p>
                  </TableCell>
                  <TableCell class="whitespace-normal">
                    <template v-if="line.bom.offer !== null">
                      {{ line.bom.offer.supplier }} · {{ unitWon(line.bom.offer.unitPriceKrw) }} @{{ line.bom.offer.breakQty }}+
                      <span class="text-muted-foreground block text-xs">견적서를 만든 뒤 BOM 에서 고른 것</span>
                    </template>
                    <template v-else-if="line.bom.candidateCount > 0">
                      후보 {{ line.bom.candidateCount }}개
                    </template>
                    <span v-else class="text-warning">후보 없음</span>
                  </TableCell>
                  <TableCell class="text-right">
                    <Button
                      variant="outline"
                      size="xs"
                      :data-testid="`smt-parts-candidates-${String(line.line)}`"
                      @click="emit('candidates', line)"
                    >
                      후보·근거
                    </Button>
                  </TableCell>
                </template>
                <TableCell v-else colspan="3" class="text-muted-foreground">BOM 견적에 같은 줄이 없습니다</TableCell>
              </template>
            </TableRow>
          </TableBody>
        </Table>
        <p v-if="linked" class="text-muted-foreground text-xs">
          검토 상태 · 후보는 BOM 견적의 지금 값입니다. [후보·근거]에서 부품을 고르면 BOM 견적에 저장되고, 받은 견적서의 금액은 바뀌지 않습니다 — 확정 금액에 넣으려면 [BOM 단가 가져오기]를 누릅니다.
        </p>
      </div>

      <!-- 부품 검색 결과 · 금액 근거 — 원문과 맞춰 볼 때 -->
      <dl class="text-muted-foreground flex flex-wrap gap-x-6 gap-y-1 border-t pt-3 text-xs" data-testid="smt-parts-basis">
        <div v-if="parts.matches.length > 0" class="flex gap-1.5">
          <dt>부품 검색</dt>
          <dd class="text-foreground">
            {{ parts.matches.map((m) => `${smartsmtLabel(SMARTSMT_PART_MATCH_LABELS, m.code)} ${String(m.lines)}`).join(' · ') }}
          </dd>
        </div>
        <div class="flex gap-1.5">
          <dt>BOM 견적 (PartsEyes)</dt>
          <dd class="text-foreground">
            <RouterLink
              v-if="link !== null && link.bomId !== null"
              :to="smartbomCaseTo(link.bomId)"
              target="_blank"
              class="text-primary font-mono underline-offset-2 hover:underline"
              data-testid="smt-parts-bom-link"
            >
              #{{ link.bomId }}
            </RouterLink>
            <span v-else class="font-mono">{{ parts.quoteRef ?? '—' }}</span>
            <span v-if="bomStatusText !== ''" class="text-muted-foreground" data-testid="smt-parts-bom-status"> · {{ bomStatusText }}</span>
          </dd>
        </div>
        <div v-if="parts.sets !== null" class="flex gap-1.5">
          <dt>세트</dt>
          <dd class="text-foreground tabular-nums">{{ parts.sets }} × 세트당 {{ won(parts.perSet) }}</dd>
        </div>
        <div v-if="parts.itemsTotal !== null" class="flex gap-1.5">
          <dt>부품값 합</dt>
          <dd class="text-foreground tabular-nums">
            {{ won(parts.itemsTotal) }}<template v-if="parts.ncRemoved !== null"> − NC {{ won(parts.ncRemoved) }}</template>
          </dd>
        </div>
        <div class="flex gap-1.5">
          <dt>배송 · 관리비</dt>
          <dd class="text-foreground tabular-nums">{{ won(parts.shippingFee) }} · {{ won(parts.managementFee) }}</dd>
        </div>
        <div v-if="parts.fx !== null" class="flex gap-1.5">
          <dt>환율</dt>
          <dd class="text-foreground tabular-nums">{{ fxText }}</dd>
        </div>
        <div class="flex gap-1.5">
          <dt>금액 성격</dt>
          <dd class="text-foreground">
            {{ smartsmtLabel(SMARTSMT_VALUATION_LABELS, parts.valuation, '—') }}<template v-if="parts.reason !== null"> · {{ smtBlockReasonLabel(parts.reason) }}</template>
          </dd>
        </div>
        <div v-if="parts.partsForm !== null" class="flex gap-1.5">
          <dt>부품 형태</dt>
          <dd class="text-foreground">{{ formText(parts.partsForm) }}</dd>
        </div>
      </dl>
    </template>
  </SectionCard>
</template>
