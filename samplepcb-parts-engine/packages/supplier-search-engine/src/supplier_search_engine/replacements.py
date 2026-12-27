"""대체품을 자동으로 골라 금액에 넣어도 되는지 정하는 규칙.

원래 부품을 살 수 없을 때 찾은 대체품은 판매처가 추천했든 우리 엔진이 찾았든 같은 잣대로 본다.
종류 · 크기 · 대표 값이 모두 확인된 것만 고르고, 나머지는 후보로만 남겨 담당자가 고르게 한다.

저장된 후보만 보고 판단한다(공급사 조회 없음). 그래서 첫 검색과, 수량 · 방식만 바꾼 재평가의
결과가 같다.
"""

from __future__ import annotations

import re
from collections.abc import Sequence

from .matcher import _packaging_variant, canonical_manufacturer
from .models import (
    CandidateMatch,
    MatchRelation,
    ReplacementSource,
    RequirementAssessment,
    SupplierOffer,
)
from .normalization import normalize_mpn

# 값 하나로 같은 부품인지 가를 수 있는 종류와 그 대표 값. 여기 없는 종류(IC · 모듈 · 커넥터 ·
# 다이오드 · 트랜지스터 · LED …)는 기능을 글자로 확인할 수 없어 자동으로 고르지 않는다.
_PRIMARY_REQUIREMENTS: dict[str, tuple[str, ...]] = {
    "resistor": ("resistance_ohm",),
    "capacitor": ("capacitance_f",),
    "inductor": ("inductance_h", "impedance_ohm"),
    "crystal": ("frequency_hz",),
}

# 품번 뒤에 붙어 포장만 나타내는 글자. 회사마다 뜻이 달라 그 표기를 쓰는 회사의 부품에만 적용한다.
# 크기나 등급을 뜻할 수 있는 것(W · K · H 등)은 넣지 않는다.
_PACKAGING_ONLY_SUFFIXES = {
    "tdk": re.compile(r"-?T\d{3}"),  # ACM2520-301-2P-T002, MLZ2012M150WT000
    "hirose": re.compile(r"\(\d{2}\)"),  # ZX62D-B-5PA8(30)
    "analogdevices": re.compile(r"-(?:REEL|RL)\d{0,2}|-R[27]"),  # ADM2587EBRWZ-REEL7
}


def is_replacement(candidate: CandidateMatch) -> bool:
    return candidate.product.replacement_source is not None


def original_candidates(candidates: Sequence[CandidateMatch]) -> list[CandidateMatch]:
    """BOM 에 적힌 바로 그 품번의 후보."""

    return [
        candidate
        for candidate in candidates
        if not is_replacement(candidate)
        and candidate.decision.match_relation
        in {MatchRelation.EXACT, MatchRelation.VARIANT}
    ]


def packaging_only_difference(
    original_mpn: str | None,
    replacement_mpn: str | None,
    manufacturer: str | None,
) -> bool:
    """두 품번이 포장만 다른 같은 부품인가."""

    if not original_mpn or not replacement_mpn:
        return False
    left = normalize_mpn(original_mpn)
    right = normalize_mpn(replacement_mpn)
    if left == right or _packaging_variant(left, right):
        return True
    maker = canonical_manufacturer(manufacturer)
    suffix = _PACKAGING_ONLY_SUFFIXES.get(maker)
    if suffix is not None:
        for base, extended in ((left, right), (right, left)):
            if (
                len(base) >= 6
                and extended.startswith(base)
                and suffix.fullmatch(extended[len(base) :])
            ):
                return True
    if len(left) != len(right) or len(left) < 8 or left[:-1] != right[:-1]:
        return False
    last_letters = {left[-1], right[-1]}
    if maker == "texasinstruments":
        # 끝 글자로 릴 크기를 나눈다: TPS7A7200RGTR(큰 릴) · TPS7A7200RGTT(작은 릴).
        return last_letters == {"R", "T"}
    if maker == "coilcraft":
        # 끝 글자가 포장이다: LPS6235-153MRB(낱개) · MRC(7인치 릴) · MRD(13인치 릴).
        return last_letters <= {"B", "C", "D"} and bool(
            re.search(r"-\d{3}[A-Z]{2}[BCD]$", left)
        )
    return False


def _confirmed(assessment: RequirementAssessment | None) -> bool:
    return (
        assessment is not None and assessment.verified and assessment.state == "match"
    )


def primary_value_unconfirmed(candidate: CandidateMatch) -> bool:
    """스펙으로 찾은 후보인데 BOM 의 저항값 · 용량 같은 대표 값을 판매처 자료로 확인하지 못했는가.

    첫 후보를 살 수 없을 때 다음 후보로 넘어가면서 271Ω 자리에 49.9Ω 이 들어가는 일을 막는다.
    """

    if candidate.decision.match_relation in {MatchRelation.EXACT, MatchRelation.VARIANT}:
        return False
    assessments = {
        assessment.key: assessment
        for assessment in candidate.decision.requirement_assessments
    }
    part_type = assessments.get("part_type")
    if part_type is None:
        return False
    component_type = (part_type.expected_display or "").casefold()
    expected = [
        assessments[name]
        for name in _PRIMARY_REQUIREMENTS.get(component_type, ())
        if name in assessments and assessments[name].expected_display is not None
    ]
    return bool(expected) and not any(_confirmed(assessment) for assessment in expected)


def replacement_selectable(
    candidate: CandidateMatch,
    originals: Sequence[CandidateMatch],
) -> bool:
    """이 후보를 자동(임시 포함)으로 골라 금액에 넣어도 되는가. 대체품이 아니면 늘 참이다."""

    product = candidate.product
    if not is_replacement(candidate):
        return True

    original_makers = {
        canonical_manufacturer(original.product.manufacturer)
        for original in originals
        if original.product.manufacturer
    }
    if packaging_only_difference(
        product.replacement_for_mpn,
        product.manufacturer_part_number,
        product.manufacturer,
    ) and (
        not original_makers
        or canonical_manufacturer(product.manufacturer) in original_makers
    ):
        return True

    assessments = {
        assessment.key: assessment
        for assessment in candidate.decision.requirement_assessments
    }
    part_type = assessments.get("part_type")
    if part_type is None or not _confirmed(part_type):
        return False
    component_type = (part_type.expected_display or "").casefold()
    primary_requirements = _PRIMARY_REQUIREMENTS.get(component_type)
    if primary_requirements is None or not _confirmed(assessments.get("package")):
        return False
    if not any(_confirmed(assessments.get(name)) for name in primary_requirements):
        return False
    voltage = assessments.get("voltage_v")
    if (
        component_type == "capacitor"
        and voltage is not None
        and voltage.source in {"bom", "user"}
        and voltage.expected_display is not None
        and not _confirmed(voltage)
    ):
        return False

    # 판매처가 아는 원래 부품의 값이 BOM 에 적힌 값과 다르면(예: BOM 220nF · 품번은 22nF, 또는
    # 미터법 0603 을 인치로 읽은 경우) 어느 쪽이 맞는지 사람이 정해야 한다.
    contradictions = {
        f"{name}_mismatch" for name in (*primary_requirements, "package", "part_type")
    }
    return not any(
        contradictions.intersection(original.conflicts) for original in originals
    )


def substitute_price_unverified(
    candidate: CandidateMatch, offer: SupplierOffer
) -> bool:
    """디지키 대체품 응답의 단가인가 — 원화로 요청해도 달러이고, 한 개를 살 때 값이다.

    지금은 대체품마다 보통 상품 조회로 값을 다시 받지만, 예전에 저장된 후보에는 그 단가가
    요청 통화로 남아 있다. 포장 · 최소 수량 없이 1개 구간 하나만 있는 것으로 알아본다.
    """

    return (
        candidate.product.replacement_source == ReplacementSource.DIGIKEY_SUBSTITUTION
        and offer.packaging is None
        and offer.moq is None
        and offer.order_multiple is None
        and len(offer.price_breaks) == 1
        and offer.price_breaks[0].quantity == 1
    )
