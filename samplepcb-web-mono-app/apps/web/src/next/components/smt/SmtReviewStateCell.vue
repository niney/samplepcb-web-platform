<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import type { AdminSmtOrderItemType } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { smtTrackCaseTo } from '@/next/smt-navigation';
import { smtOwnStepBadge, smtShopOrderBadge, smtTrackStepBadge } from './smt-badges';
import { smtDateTime } from './smt-format';

// 견적관리 목록의 「견적 검토 상태」(docs/SMARTSMT_INTEGRATION.md §15).
//   보내기 전 — 시킨 PCB · 메탈마스크 · 부품과 SMT 가 저마다 어디까지 왔는가. PCB · 부품이 확정돼야 SMT 견적을 보낼 수 있다(§13.8 —
//               메탈마스크는 막지 않는다, §19). 트랙의 표지를 누르면 그 일을 하는 Case 로 간다(돌아올 주소를 실어 보낸다).
//   보낸 뒤   — 「견적 보냄」 하나. 그 뒤의 고객 움직임(주문 요청 · 영카트 주문 상태)이 있으면 이어 붙인다.
const props = defineProps<{ item: AdminSmtOrderItemType }>();

const route = useRoute();
const sent = computed(() => props.item.latest?.reviewStatus === 'confirmed');
const tracks = computed(() =>
  props.item.tracks.map((track) => ({
    kind: track.kind,
    badge: smtTrackStepBadge(track.kind, track.step),
    to: track.refId === null ? null : smtTrackCaseTo(track.kind, track.refId, route.fullPath),
  })),
);
const own = computed(() => smtOwnStepBadge(props.item.latest?.reviewStatus ?? null));
const shop = computed(() => smtShopOrderBadge(props.item.shopOrder));
</script>

<template>
  <span v-if="item.latest === null" class="text-muted-foreground">견적 없음</span>
  <span v-else class="inline-flex flex-wrap items-center gap-1">
    <Badge v-if="sent" variant="success" data-testid="smt-row-sent">견적 보냄</Badge>
    <template v-else>
      <template v-for="track in tracks" :key="track.kind">
        <RouterLink
          v-if="track.to !== null"
          :to="track.to"
          :title="`${track.badge.hint} — 눌러서 Case 열기`"
          :data-testid="`smt-row-track-${track.kind}`"
          @click.stop
        >
          <Badge :variant="track.badge.variant">{{ track.badge.label }}</Badge>
        </RouterLink>
        <Badge v-else :variant="track.badge.variant" :title="track.badge.hint" :data-testid="`smt-row-track-${track.kind}`">
          {{ track.badge.label }}
        </Badge>
      </template>
      <Badge :variant="own.variant" :title="own.hint" data-testid="smt-row-track-smt">{{ own.label }}</Badge>
    </template>
    <!-- 영카트 주문 상태(§13) — 주문된 의뢰는 지울 수 없어 체크가 잠긴다. -->
    <Badge
      v-if="shop !== null"
      :variant="shop.variant"
      :title="item.shopOrder?.odId ? `주문 번호 ${item.shopOrder.odId}` : undefined"
      data-testid="smt-row-shop"
    >
      {{ shop.label }}
    </Badge>
    <!-- 고객이 SmartSMT 화면에서 지금 확정을 보고 주문을 요청했다(§14.3) — 결제는 아직일 수 있다. -->
    <Badge
      v-if="item.latest.orderRequestedAt !== null"
      variant="info"
      :title="`고객이 확정 견적을 확인하고 주문을 요청했습니다 — ${smtDateTime(item.latest.orderRequestedAt)}`"
      data-testid="smt-row-order-requested"
    >
      주문 요청
    </Badge>
  </span>
</template>
