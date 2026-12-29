import { createHash } from 'node:crypto';

// SmartSMT 견적서 **가짜 견본** — 「견적서 전송 양식 0.3」의 칸 표와 예시 값으로 짠 것이다.
// SmartSMT 가 실제로 보낸 견적서가 아니다. `review: true` 는 2026-11-18 에 실제로 받은 견적서(envelope_version 9)의
// **모양**을 따른다 — 확정 금액은 전부 미정(null), 추정 금액(estimated_*)이 따로, 수량 칸 이름이 …_set_qty.
// 값은 지어낸 것이다(실제 견적서는 고객 자료라 리포에 두지 않는다).
// 쓰는 곳: 보내는 쪽 흉내 스크립트(scripts/smartsmt-send-sample.ts)와 수신 테스트.
//
// `files` · `user_edits` 가 JSON 어디에 놓이는지는 문서에 없다 — 여기서는 머리(header) 안에 두었다.

export interface SmartsmtSampleFile {
  /** multipart 파트 이름 — 아는 세 파트 말고도 규칙에 맞는 이름이면 받는다. */
  part: string;
  filename: string;
  mimetype: string;
  buffer: Buffer;
}

export interface SmartsmtSampleOptions {
  orderId?: string;
  quoteId?: string;
  /** REVIEW_REQUIRED 로 만들면 검토 필요 견적이 된다. */
  quoteStatus?: 'CALCULATED' | 'REVIEW_REQUIRED';
  /** true 면 PCB 블록이 합계를 막은 견적(최종 금액 null). */
  blocked?: boolean;
  /** true 면 실제로 받은 모양(판 9)의 검토 필요 견적 — 확정 금액 미정 + 추정 금액 + 부품·배송·SMT 작업비가 합계를 막음. */
  review?: boolean;
  /** true 면 판 13 모양의 SMT 줄(실장 분류 · 작업 준비 · 그 밖)을 싣는다 — review 와 함께 쓴다(관리자 「SMT 조립」 카드 시험). */
  smtLines?: boolean;
  /** true 면 추가 작업을 켜고 끄는 시험용 줄 · 요율을 더 싣는다 — X-ray · FCT 줄(둘 다 끔)과 질소 · 지그 요율. smtLines 와 함께 쓴다(docs §12.21). */
  addons?: boolean;
  /**
   * true 면 견적서 버전 "14" 모양으로 만든다(SmartSMT 「API 추가 사항 0.2」, docs §12.22) — 맨 위 send_stage "REQUESTED",
   * 견적 줄의 pins_by_ref(수삽 줄 POST-01 에만 값 — J1 16핀), 부품 줄의 substitute(U1 만 "APPLIED"). review 와 함께 쓴다.
   */
  version14?: boolean;
  /** review 모양의 부품 블록에 실을 BOM 견적 번호(quote_ref) — SmartSMT 가 사내 BOM API 로 낸 견적의 번호(docs §12.17). 없으면 null. */
  partsQuoteRef?: string;
  ownerMbId?: string;
  ownerName?: string;
  madeAt?: string;
  files?: readonly SmartsmtSampleFile[];
}

export const sampleFiles = (): SmartsmtSampleFile[] => [
  { part: 'gerber_archive', filename: 'sample-board.zip', mimetype: 'application/octet-stream', buffer: Buffer.from('PK-sample-gerber-archive') },
  { part: 'bom', filename: 'sample-bom.csv', mimetype: 'application/octet-stream', buffer: Buffer.from('REF,MPN,QTY\nR1,RC0603FR-0710KL,1\n') },
  { part: 'cpl', filename: 'sample-cpl.csv', mimetype: 'application/octet-stream', buffer: Buffer.from('REF,X,Y,ROT,SIDE\nR1,10.0,20.0,90,TOP\n') },
];

export function buildSampleEnvelope(options: SmartsmtSampleOptions = {}): Record<string, unknown> {
  const envelope = buildBaseEnvelope(options);
  const shaped = options.review === true ? asReviewEnvelope(envelope, options) : envelope;
  const lined = options.smtLines === true ? withSmtLines(shaped) : shaped;
  const added = options.smtLines === true && options.addons === true ? withAddonLines(lined) : lined;
  return options.version14 === true ? asVersion14(added) : added;
}

/** 견적서 버전 "14" 의 칸을 얹는다 — send_stage · pins_by_ref · substitute(모양은 2026-12-04 실견적, 값은 견본의 부품 줄에 맞춘 것). */
function asVersion14(envelope: Record<string, unknown>): Record<string, unknown> {
  const quote = envelope.quote as Record<string, unknown>;
  const integrated = quote.integrated as { blocks: (Record<string, unknown> & { block: string; detail?: { lines?: Record<string, unknown>[] } })[] };
  return {
    ...envelope,
    envelope_version: '14',
    send_stage: 'REQUESTED',
    quote: {
      ...quote,
      lines: (quote.lines as Record<string, unknown>[]).map((line) => ({
        ...line,
        pins_by_ref: line.code === 'POST-01' ? [{ ref: 'J1', pins: 16 }] : [],
      })),
      integrated: {
        ...integrated,
        blocks: integrated.blocks.map((block) =>
          block.block !== 'PARTS' || block.detail?.lines === undefined
            ? block
            : {
                ...block,
                detail: {
                  ...block.detail,
                  lines: block.detail.lines.map((line) => ({ ...line, substitute: (line.refs as string[]).includes('U1') ? 'APPLIED' : '' })),
                },
              },
        ),
      },
    },
  };
}

/**
 * 추가 작업을 켜고 끄는 시험용(값은 지어낸 것, 모양은 2026-12-04 실견적 — docs §12.19): X-ray(QA-02) · FCT(QA-04) 줄을 끈 채로 싣고,
 * 질소 리플로우(장당 1,500원 · 최소 50,000원)와 지그 제작비(250,000원/SET) 요율을 머리에 싣는다.
 */
function withAddonLines(envelope: Record<string, unknown>): Record<string, unknown> {
  const header = envelope.header as Record<string, unknown>;
  const quote = envelope.quote as Record<string, unknown>;
  const off = (code: string, item: string, rateKey: string, unitPrice: number) => ({
    code, item, group: 'QA', basis: 'PER_PCBA', formula: '선택 안 함', amount: 0, status: '', rate_key: rateKey, count: 1, count_unit: '회/EA',
    unit_price: unitPrice, lot_once: false, lot_quantity: null, per_pcba_amount: 0, is_custom: false, supply: '', refs: [], breakdown: [],
  });
  return {
    ...envelope,
    header: {
      ...header,
      rates: { ...(header.rates as Record<string, unknown>), 'qa.xray': 5000, 'qa.fct': 6000, 'reflow.nitrogen_per_ea': 1500, 'tooling.fixture_unit_price': 250000 },
      controls: { ...(header.controls as Record<string, unknown>), 'reflow.nitrogen_minimum': 50000 },
    },
    quote: {
      ...quote,
      lines: [...(quote.lines as unknown[]), off('QA-02', 'X-ray', 'qa.xray', 5000), off('QA-04', '기능시험 FCT', 'qa.fct', 6000)],
      subtotals: (quote.subtotals as { label: string; codes: string[] }[]).map((entry) =>
        entry.label === '검사 · 시험 · 프로그램' ? { ...entry, codes: [...entry.codes, 'QA-02', 'QA-04'] } : entry,
      ),
    },
  };
}

/**
 * 판 13 모양의 SMT 줄을 싣는다(값은 지어낸 것). 부품 줄(R1 · C1 · U1 · J1 수삽 · R9~ NC)과 맞춘다 —
 * 실장 점수 4 = 칩 2 + QFN 1 + 이형 1(J1 수삽), 릴 연장 4릴 = NC 가 아닌 부품 줄 수. SmartSMT 가 그렇게 센다(docs §12.7).
 * 사급이 없는데 사급 컷테이프가 미정(UNKNOWN_INPUT)인 것도 실견적 그대로.
 * 메탈마스크는 시키지 않았다(주문 공정에 stencil 없음 → STN-01 "미적용 (안 시킨 공정)" 0원, 조달은 그래도 TURNKEY · 2 SET — 실견적 그대로).
 */
function withSmtLines(envelope: Record<string, unknown>): Record<string, unknown> {
  const quote = envelope.quote as Record<string, unknown>;
  const line = (code: string, item: string, count: number | null, unit: string, unitPrice: number | null, amount: number | null, status = '', refs: string[] = []) => ({
    code, item, group: code.startsWith('SMT-M') ? 'PLACEMENT' : 'PREP', basis: '', formula: '', amount, status, count, count_unit: unit,
    unit_price: unitPrice, lot_once: false, lot_quantity: null, per_pcba_amount: null, is_custom: false, supply: '', refs, breakdown: [],
  });
  const lines = [
    line('JIG-01', 'SMT 고정지그 제작', 0, 'SET', null, 0),
    line('SMT-P01', '제조자료 검토', 1, 'LOT', 40000, 40000),
    line('SMT-P03', '피더 작업비', null, '슬롯', null, null, 'UNKNOWN_INPUT'),
    line('SMT-P04', '사급 컷테이프 피더 추가작업비', null, '종', null, null, 'UNKNOWN_INPUT'),
    line('SMT-P05', '티칭 및 초도품 확인', 1, 'LOT', 50000, 50000),
    line('SMT-P06', '릴 연장 작업', 4, '릴', 5000, 20000),
    line('SMT-M01A', '칩 수동소자', 2, '점', 58, 580),
    line('SMT-M01B', '일반 IC', 0, '점', 58, 0),
    line('SMT-M01Q', 'QFN 표준피치', 1, '개', 958, 4790, 'ESTIMATED_PITCH', ['U1']),
    line('SMT-M01C', 'BGA 표준피치', 0, '개', 958, 0),
    line('SMT-M01F', 'BGA 미세피치', 0, '개', 1245, 0),
    line('SMT-M01E', '이형부품', 1, '점', 58, 290),
    line('SMT-MIN', '샘플 최소작업비 조정', 1, 'LOT', null, 294340),
    line('SMT-M03', '질소(N₂) 리플로우 가산', 1, 'EA', null, 0),
  ];
  // 수삽 — 장당 16핀(라이브러리 추정) × 250원 × 5세트. SMT 묶음 밖(수삽 및 후공정).
  const handSolder = { ...line('POST-01', '수삽 및 수동 납땜', 16, 'Pin', 250, 20000), group: 'POST', formula: '16Pin × 250원 × 5 EA (라이브러리 추정)' };
  // 추가 작업 · 검사 — 고른 줄은 식, 끈 줄은 "선택 안 함" 0원(API 문서), 세척은 요율이 없어 끄면 0원에 설명뿐(켜면 금액이 비고 UNKNOWN_RATE — docs §12.19). 질소는 머리의 N2.
  const addon = (code: string, item: string, group: string, unitPrice: number | null, amount: number, formula: string) => ({
    ...line(code, item, 1, '회/EA', unitPrice, amount), group, formula,
  });
  const addons = [
    addon('POST-02', 'PCB 분할', 'POST', 1000, 0, '선택 안 함'),
    addon('POST-05', '세척', 'POST', null, 0, '필요 여부 · 적용 공정 확인 후 산정'),
    addon('QA-00', '육안검사', 'QA', 0, 0, '1회/EA × 0원 × 5 EA'),
    addon('QA-01', 'AOI', 'QA', 4000, 20000, '1회/EA × 4,000원 × 5 EA'),
    addon('QA-03', 'MCU 프로그램', 'QA', 3000, 0, '선택 안 함'),
  ];
  const codes = lines.map((entry) => entry.code);
  const others = (quote.lines as { code: string }[])
    .filter((entry) => !codes.includes(entry.code))
    .map((entry) => (entry.code === 'STN-01' ? { ...entry, count: null, count_unit: '', amount: 0, formula: '미적용 (안 시킨 공정)' } : entry));
  const subtotals = (quote.subtotals as { label: string }[])
    .filter((entry) => entry.label !== 'SMT')
    .map((entry) => (entry.label === '메탈마스크' ? { ...entry, amount: 0, known_amount: 0 } : entry));
  // 분석 결과(§12.11) — 추정 합계를 줄과 맞춘다: 직접비 450,000(SMT 410,000 + 수삽 20,000 + 검사 20,000) → 간접비 8% 36,000 →
  // 이윤 10% 48,600 → SMT 작업비 534,600, 통합 = PCB 87,000 + 부품 15,360 + 534,600 = 636,960(배송은 미정이라 빠진다).
  // checks 는 판 12~ 의 문서 확인 목록 — 극성 반대(SMT) · 테스트 포인트(알림) · BOM 수량 ≠ REF(BOM) 만 채운다.
  const integrated = quote.integrated as Record<string, unknown>;
  const checks = {
    bom_only: [], cpl_only: [], footprint_mismatch: [], placeholder_refs: ['TP1', 'TP2'], placement_mark_not_applied: [],
    kind_says_not_part: [], polarity_opposite: ['D1'], pin1_opposite: [], dup_ref_cpl: [], cpl_same_position: [], cpl_panel_copies: 1,
    cpl_side_unknown: [], cpl_coord_not_number: [], dup_ref_bom: [], dup_ref_bom_inline: [], qty_ref_mismatch: ['C1'],
    bom_section_unknown: [], bom_dnp_marked: [], bom_placement_mark: [], gerber_layer_roles_suspect: false,
    gerber_drill_coords_missing: false, nested_gerber_picked: [], nested_archive_expanded: [], nested_archive_skipped: [], load_failed: {},
  };
  return {
    ...envelope,
    header: { ...(envelope.header as Record<string, unknown>), processes: ['pcb', 'parts', 'smt'], metal_mask_sets: 2, reflow_atmosphere: 'N2' },
    quote: {
      ...quote,
      unknown_lines: ['SMT-P03', 'SMT-P04'],
      known_subtotal: 450000,
      estimated_indirect_cost: 36000,
      estimated_profit: 48600,
      estimated_supply_price: 534600,
      estimated_vat: 53460,
      estimated_total: 588060,
      checks,
      small_chip: { count: 2, recommended: true, forced: false, reason: '소형칩(metric 0201, 03015, 0402) 2개 = 검사 권장', items: ['SPI', 'AOI'] },
      integrated: {
        ...integrated,
        totals: { supply_price: null, vat: null, total: null, estimated_supply_price: 636960, estimated_vat: 63696, estimated_total: 700656, estimated_blocks: ['PCB', 'PARTS', 'DETAIL'] },
      },
      lines: [...others, ...lines, handSolder, ...addons],
      subtotals: [
        ...subtotals,
        { label: 'SMT', amount: null, known_amount: 410000, unknown_count: 2, codes },
        { label: '수삽 및 후공정', amount: 20000, known_amount: 20000, unknown_count: 0, codes: ['POST-01', 'POST-02', 'POST-05'] },
        { label: '검사 · 시험 · 프로그램', amount: 20000, known_amount: 20000, unknown_count: 0, codes: ['QA-00', 'QA-01', 'QA-03'] },
      ],
      part_counts: { basis: 'per_pcb', groups: { chip: 2, odd_form: 1, ic: 0, qfn: 1, lga: 0, bga: 0, unknown: 0, total: 4 } },
    },
  };
}

/** 판 9 의 검토 필요 견적으로 바꾼다 — 실제로 받은 견적서의 칸 구성. */
function asReviewEnvelope(envelope: Record<string, unknown>, options: SmartsmtSampleOptions): Record<string, unknown> {
  const header = envelope.header as Record<string, unknown>;
  const quote = envelope.quote as Record<string, unknown>;
  const ownerMbId = options.ownerMbId ?? 'hong123';
  const ownerName = options.ownerName ?? '홍길동';
  return {
    ...envelope,
    envelope_version: '9',
    header: {
      ...header,
      policy_is_default: true,
      pricing_mode: 'SAMPLE',
      feeder_slots: null,
      cut_tape_types: null,
      hand_solder_pins: null,
      packing_mode: 'STANDARD',
      processes: ['pcb', 'parts', 'stencil', 'smt'],
      quantities: { make_set_qty: 5, spare_set_qty: 0, order_type: 'sample', total_set_qty: 5, price_set_qty: 5 },
      quote_request: {
        text: '[긴급 제작 요청]\n긴급 제작 테스트입니다',
        mb_id: ownerMbId,
        mb_name: ownerName,
        updated_at: '2026-11-18T08:10:31.354851+00:00',
      },
      due_date: '2026-11-20',
      user_edits: {
        owner_mb_id: ownerMbId,
        owner_name: ownerName,
        // CPL 줄의 지문 {REF: [REF, 풋프린트, 값]}(소문자) — J1 값 끝의 _ni(미실장 표기)인데 실장으로 잡힌 것을 NC 카드가 알리는지 본다.
        people_mark_keys: { R1: ['R1', 'res_1608', '10k'], J1: ['J1', 'usb-c', 'usb-c-16p_ni'], R9: ['R9', 'res_1608', '0r_ni'] },
        // 거버 앱의 상태 키 그대로 온다(kindpcb · traceSpace(mm) · maxWidth …) — 관리자 「PCB 제작」 카드가 smteyes 이름으로 바꿔 보인다.
        pcb_spec_inputs: {
          traceSpace: 0.15239999999999998, minHole: 0.3, layers: 4, thickness: 1.6, copper: 1, maxWidth: 80.5, maxHeight: 40.25,
          qty: '5', panel: 'No', edgerail: 'No', kindpcb: 'FR-4', material: 'TG130-140', pcbThickness: '1.6', silkscreen: '흰색',
          surfaceFinish: 'HASL(lead)', copperWeights: '1oz', goldfingers: 'No', viaProcess: 'Tenting', etest: 'Flying', cutting: 'Single',
          solderMask: 'green', halfHole: 'no', differentDesign: '1', currentKind: 'Standard', currentOrderType: 'sample',
        },
        preorder: { region: null, extras: [], extra_note: '', parts_form: 'reel', due_date: '2026-11-20', rush: true },
      },
    },
    quote: {
      ...quote,
      quote_status: 'REVIEW_REQUIRED',
      quantity: 5,
      policy_is_default: true,
      unknown_lines: ['SMT-P03'],
      // 판 13 의 NC 경고 — 미실장 묶음(R9~R12)과 그중 공급처 견적이 있어 부품비에서 뺀 금액.
      input_warnings: [
        { kind: 'PART_NC_NOT_BOUGHT', lines: 1, items: [{ item_id: '9001', nc_removed: 4, ref: ['R9', 'R10', 'R11', 'R12'] }], message: '미실장 부품은 부품비에서 뺐습니다' },
        { kind: 'PART_NC_PRICED_BY_SUPPLIER', lines: 1, items: [{ item_id: '9001', nc_removed: 4, ref: ['R9', 'R10', 'R11', 'R12'], was_krw: 48.4 }], message: '미실장인데 공급처 견적이 있던 줄이 있습니다' },
      ],
      known_subtotal: 303780,
      estimated_total: 396979,
      estimated_supply_price: 360890,
      estimated_indirect_cost: 24302,
      estimated_profit: 32808,
      estimated_vat: 36089,
      direct_cost: null,
      indirect_cost: null,
      profit: null,
      supply_price: null,
      vat: null,
      total: null,
      lines: [
        ...(quote.lines as unknown[]),
        {
          code: 'SMT-P03', item: '피더 작업비', group: 'PLACEMENT', basis: 'PER_SLOT', formula: '피더 칸 수가 오지 않음',
          amount: null, status: 'UNKNOWN_INPUT', count: null, count_unit: '슬롯', unit_price: 500, lot_once: true, lot_quantity: 1,
          per_pcba_amount: null, is_custom: false, supply: '', refs: [], breakdown: [], rate_key: 'prep.feeder_setup_per_slot',
        },
      ],
      subtotals: [
        { label: '메탈마스크', amount: 120000, known_amount: 120000, unknown_count: 0, codes: ['STN-01'] },
        { label: 'SMT', amount: null, known_amount: 183780, unknown_count: 1, codes: ['SMT-P03'] },
      ],
      integrated: {
        totals: {
          supply_price: null, vat: null, total: null,
          estimated_supply_price: 463250, estimated_vat: 46325, estimated_total: 509575, estimated_blocks: ['PCB', 'PARTS', 'DETAIL'],
        },
        blocked_by: ['PARTS', 'SHIPPING', 'DETAIL'],
        known: { sum: 390780, blocks: ['PCB', 'DETAIL'] },
        blocks: [
          {
            block: 'PCB', source: 'GERBEREYE', quote_ref: null, included: true, reason: null,
            amount: 87000, amount_currency: 'KRW', source_currency: null, source_qty: 5, source_qty_unit: '장',
            display_only_unit_price: 17400, request_status: 'DONE', valuation: 'CONFIRMED', completeness: 'COMPLETE',
            value_source: null,
            // 거버에서 잰 구리층(6)이 사양 층수(4)와 다르다 — 카드가 경고를 띄우는지 본다(실제로 1층 값을 낸 견적이 있었다, docs §12.3).
            detail: {
              price_basis: 'USER_SPEC', price_inputs: { qty: 5, layers: 4, currentOrderType: 'sample' },
              size_unconfirmed: true, size_source: 'UNKNOWN', width_mm: 80.5, height_mm: 40.25, copper_count: 6,
            },
          },
          {
            block: 'PARTS', source: 'PARTSEYES', quote_ref: options.partsQuoteRef ?? null, included: true, reason: 'QTY_UNVERIFIED',
            amount: 15360, amount_currency: 'KRW', source_currency: null, source_qty: 5, source_qty_unit: 'SET',
            display_only_unit_price: 3072, request_status: 'DONE', valuation: 'ESTIMATED', completeness: 'PARTIAL',
            value_source: null,
            // 부품 줄 — 판 11 부터 오는 모양(2026-12-01 수신분). 금액 = round(수량 × 단가), 줄의 합 = 부품 금액 15,360.
            // 가격 없는 줄(J1)과 싣지 않는 자리(R9, 수량 0)가 섞여 온다.
            detail: {
              items_total_krw: 15360,
              management_fee_krw: 0,
              shipping_fee_krw: 0,
              lines: [
                { refs: ['R1'], name: '10k 1% (1608)', spec: 'Yageo / 칩 저항', mount: 'SMT', supply: 'TURNKEY', qty: 50, unit_price: 12, amount: 600, match: 'MATCHED' },
                { refs: ['C1'], name: '100nF 50V (1608)', spec: 'Samsung / MLCC', mount: 'SMT', supply: 'TURNKEY', qty: 100, unit_price: 27.6, amount: 2760, match: 'MATCHED' },
                { refs: ['U1'], name: 'STM32G030F6P6', spec: 'ST / MCU', mount: 'SMT', supply: 'TURNKEY', qty: 5, unit_price: 2400, amount: 12000, match: 'REVIEW' },
                { refs: ['J1'], name: 'USB-C 16P', spec: 'Molex / USB-C 리셉터클 16P 표면 실장', mount: 'THT', supply: 'TURNKEY', qty: 5, unit_price: null, amount: null, match: 'NOSTOCK' },
                { refs: ['R9', 'R10', 'R11', 'R12'], name: '0R (1608)', spec: 'Yageo / 칩 저항 0R', mount: 'NC', supply: 'TURNKEY', qty: 0, unit_price: null, amount: 0, match: 'EXCLUDED' },
              ],
            },
          },
          {
            block: 'SHIPPING', source: 'MANUAL', quote_ref: null, included: true, reason: 'MISSING_INPUT',
            amount: null, amount_currency: 'KRW', source_currency: null, source_qty: null, source_qty_unit: '',
            display_only_unit_price: null, request_status: 'WAITING_INPUT', valuation: 'NA', completeness: 'NA',
            value_source: null, detail: {},
          },
        ],
      },
    },
  };
}

function buildBaseEnvelope(options: SmartsmtSampleOptions): Record<string, unknown> {
  const blocked = options.blocked === true;
  const files = options.files ?? sampleFiles();
  return {
    kind: 'smartsmt.quote',
    envelope_version: '3',
    header: {
      quote_id: options.quoteId ?? 'Q-123456-123456-123abc',
      order_id: options.orderId ?? '123456789abc',
      made_at: options.madeAt ?? '2026-10-20T16:36:32.603783+09:00',
      currency: 'KRW',
      fx_rate: null,
      fx_at: null,
      lang: 'ko',
      pricing_model_version: 'PRICING_V1',
      policy_version: '0.1v',
      catalog_version: '10',
      calculator_version: '1',
      policy_is_default: false,
      controls: { 'policy.vat_rate': 10, 'markup.indirect_cost_rate': 8, 'markup.profit_rate': 10 },
      rates: { 'stencil.fixed': 120000, 'prep.review': 40000, 'placement.chip_base': 58 },
      customs: [],
      disabled: [],
      volume_factor: 1.0,
      strategy: 'SAMPLE',
      order_scenario: 'NEW_OR_CHANGED',
      assembly_sides: 'DOUBLE',
      reflow_atmosphere: 'AIR',
      pricing_mode: 'AUTO',
      feeder_slots: 96,
      cut_tape_types: 0,
      fixture_quantity: 0,
      metal_mask_supply: 'TURNKEY',
      metal_mask_sets: 1,
      hand_solder_pins: 0,
      parts_supply: 'TURNKEY',
      processes: null,
      quantities: { set_qty: 1, panel_qty: 20, spare_qty: 0, order_type: 'sample', pcb_qty: 20, pcb_price_qty: 20, assembled_qty: 20 },
      quote_request: null,
      due_date: null,
      remark: '',
      remark_warn: '',
      files: files.map((file) => ({
        part: file.part,
        name: file.filename,
        bytes: file.buffer.length,
        sha256: createHash('sha256').update(file.buffer).digest('hex'),
      })),
      user_edits: {
        owner_mb_id: options.ownerMbId ?? 'hong123',
        owner_name: options.ownerName ?? '홍길동',
        memos: {},
      },
      labor_charge: { material_check: { seconds: 30, krw: 100 }, feeder_setup: { seconds: 120, krw: null }, placement: { seconds: 3, krw: 5 } },
    },
    quote: {
      quote_status: options.quoteStatus ?? 'CALCULATED',
      strategy: 'SAMPLE',
      quantity: 20,
      points_per_board: 24,
      total_points: 480,
      unknown_lines: [],
      unknown_controls: [],
      unknown_refs: [],
      blockers: [],
      policy_is_default: false,
      volume_factor: 1.0,
      known_subtotal: 798000,
      direct_cost: 798000,
      indirect_cost: 63840,
      profit: 86184,
      supply_price: 948024,
      vat: 94802,
      total: 1042826,
      lines: [
        {
          code: 'STN-01', item: '메탈마스크 제작', group: 'PREP', basis: 'PER_SET', formula: '120,000원 × 1 SET',
          amount: 120000, status: '', count: 1, count_unit: 'SET', unit_price: 120000, lot_once: true, lot_quantity: 1,
          per_board_amount: null, is_custom: false, supply: 'TURNKEY', refs: [], rate_key: 'stencil.fixed',
        },
      ],
      subtotals: [{ label: '생산 준비', amount: 120000, codes: ['STN-01'] }],
      input_warnings: [],
      integrated: {
        totals: blocked
          ? { supply_price: null, vat: null, total: null }
          : { supply_price: 1078393, vat: 107839, total: 1186232 },
        blocked_by: blocked ? ['PCB'] : [],
        known: { sum: 30000, blocks: ['SHIPPING'] },
        blocks: [
          {
            block: 'PCB', source: 'GERBEREYE', quote_ref: '623', included: true,
            amount: blocked ? null : 87000, amount_currency: 'KRW', source_currency: 'USD',
            request_status: 'DONE', valuation: 'ESTIMATED', completeness: 'COMPLETE',
            reason: blocked ? 'QTY_UNVERIFIED' : null, value_source: null, detail: {},
          },
        ],
      },
    },
    signature: null,
  };
}

/** 견적서 전송 양식의 multipart 본문을 만든다(envelope 는 application/json 값 파트 — 실제와 같은 모양). */
export function buildSampleMultipart(
  envelope: unknown,
  files: readonly SmartsmtSampleFile[],
  ids: { quoteId?: string; orderId?: string } = {},
  /** state — 작업 상태, confirmed — 보낸 창이 본 확정(JSON 글자). SmartSMT 처럼 application/json 값 파트로 싣는다. */
  extra: { state?: string; confirmed?: string } = {},
): { boundary: string; body: Buffer } {
  const boundary = '----smartsmtQuoteBoundary';
  const chunks: Buffer[] = [];
  const text = (name: string, contentType: string, value: string): void => {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\nContent-Type: ${contentType}\r\n\r\n${value}\r\n`,
    ));
  };
  text('envelope', 'application/json; charset=utf-8', typeof envelope === 'string' ? envelope : JSON.stringify(envelope));
  if (ids.quoteId !== undefined) text('quote_id', 'text/plain; charset=utf-8', ids.quoteId);
  if (ids.orderId !== undefined) text('order_id', 'text/plain; charset=utf-8', ids.orderId);
  if (extra.state !== undefined) text('state', 'application/json; charset=utf-8', extra.state);
  if (extra.confirmed !== undefined) text('confirmed', 'application/json; charset=utf-8', extra.confirmed);
  for (const file of files) {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.part}"; filename="${file.filename}"\r\nContent-Type: ${file.mimetype}\r\n\r\n`,
    ));
    chunks.push(file.buffer, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { boundary, body: Buffer.concat(chunks) };
}
