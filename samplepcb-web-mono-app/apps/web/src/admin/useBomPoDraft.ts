import { computed, ref, watch } from 'vue';
import type { AdminBomPoListResponseType, AdminBomQuoteItemType } from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { bomQuoteItemRefName } from '@sp/utils';
import { partnerAmountText } from './bom-partner-money';
import { useCreateBomPos } from './useAdminBomPos';

export interface BomPoDraftProps {
  open: boolean;
  quoteId: string;
  plan: AdminBomPoListResponseType['data'] | null;
  /** SMT 부품 진행 건에서만 담당자 확인이 남은 구매처를 보류한다. */
  reviewItems?: readonly AdminBomQuoteItemType[] | undefined;
}

/** 두 관리자 발주 창은 서버가 발행과 같은 기준으로 분류한 품목만 보여 준다. */
export function useBomPoDraft(props: BomPoDraftProps, close: () => void) {
  const groups = computed(() => {
    const issued = new Set(props.plan?.pos.map((po) => po.partnerId));
    const pending = new Map<string, string>();
    for (const item of props.reviewItems ?? []) {
      if (item.adminReview.required && !item.adminReview.completed) pending.set(item.id, bomQuoteItemRefName(item));
    }
    return (props.plan?.drafts ?? []).map((draft) => ({
      ...draft,
      alreadyIssued: issued.has(draft.partnerId),
      unreviewed: draft.lines.flatMap((line) => pending.get(line.quoteItemId) ?? []),
      total: draft.lines.reduce((sum, line) => sum + line.lineTotal, 0),
      lines: draft.lines.map((line) => ({
        ...line,
        mpn: line.mpn || '품번 미기재',
        noSku: draft.kind !== 'partner' && !line.supplierSku,
        payText: line.original === null ? undefined : partnerAmountText(
          Math.round(line.original.unitPrice * line.qty * 100) / 100, line.original.currency,
        ),
      })),
    }));
  });
  const isSelectable = (group: (typeof groups.value)[number]): boolean => !group.alreadyIssued && group.unreviewed.length === 0;
  const selected = ref<Set<number>>(new Set());
  const memo = ref('');
  const error = ref('');
  const create = useCreateBomPos();

  watch(() => props.open, (open) => {
    if (!open) return;
    selected.value = new Set(groups.value.filter(isSelectable).map((group) => group.partnerId));
    memo.value = '';
    error.value = '';
  });
  // 보류·발행·구매처 이동으로 빠진 선택은 데이터가 다시 바뀌어도 자동으로 되살리지 않는다.
  watch(groups, (list) => {
    const available = new Set(list.filter(isSelectable).map((group) => group.partnerId));
    selected.value = new Set([...selected.value].filter((id) => available.has(id)));
  });

  function toggle(partnerId: number): void {
    const group = groups.value.find((entry) => entry.partnerId === partnerId);
    if (!group || !isSelectable(group)) return;
    if (selected.value.has(partnerId)) selected.value.delete(partnerId);
    else selected.value.add(partnerId);
  }

  async function submit(): Promise<void> {
    if (create.isPending.value) return;
    error.value = '';
    if (selected.value.size === 0) {
      error.value = '발주할 협력사를 1곳 이상 선택해 주세요.';
      return;
    }
    try {
      await create.mutateAsync({
        quoteId: props.quoteId,
        body: { partnerIds: [...selected.value], memo: memo.value.trim() || null },
      });
      close();
    } catch (e) {
      error.value = e instanceof ApiRequestError ? e.message : '발주서 생성에 실패했습니다.';
    }
  }
  return { groups, isSelectable, selected, memo, error, create, toggle, submit };
}
