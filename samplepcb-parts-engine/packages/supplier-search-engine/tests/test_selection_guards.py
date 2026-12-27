"""자동 선정의 안전장치 — docs/BOM_AUTO_SELECTION_REVIEW.md.

틀린 부품 · 지정하지 않은 회사 · 잘못된 단가가 금액에 들어가지 않고, 비싼 조건이 까닭 없이
뽑히지 않는지 본다. 사례는 서버 견적에서 실제로 잘못 골라졌던 것들이다.
"""

from __future__ import annotations

from decimal import Decimal

import pytest

from supplier_search_engine.contract import build_batch_from_result
from supplier_search_engine.matcher import (
    CandidateMatcher,
    finalize_candidate_decisions,
    manufacturers_compatible,
)
from supplier_search_engine.models import (
    ComponentProcurementDecision,
    LifecycleState,
    PlannedQuery,
    ProcurementMode,
    ProcurementPolicyInput,
    ProcurementReevaluationRequest,
    ReplacementSource,
    Requirement,
    SearchMode,
    SelectionEligibility,
    Supplier,
    SupplierOffer,
    SupplierProduct,
)
from supplier_search_engine.normalization import normalize_package
from supplier_search_engine.planner import QueryPlanner
from supplier_search_engine.procurement import (
    apply_procurement_decisions,
    reevaluate_procurement,
)
from supplier_search_engine.service import SearchService


def req(name: str, value, comparison: str = "eq") -> Requirement:
    return Requirement(
        name=name,
        raw_value=value,
        normalized_value=value,
        status="extracted",
        hard=True,
        comparison=comparison,
    )


def bom(
    mpn: str | None,
    *,
    maker: str | None = None,
    part_type: str | None = "capacitor",
    quantity: int = 100,
    **specs,
) -> PlannedQuery:
    requirements = {
        name: req(name, value, "gte" if name == "voltage_v" else "eq")
        for name, value in specs.items()
    }
    if part_type is not None:
        requirements["part_type"] = req("part_type", part_type, "category")
    return PlannedQuery(
        component_id="line",
        mode=SearchMode.IDENTITY if mpn else SearchMode.PARAMETRIC,
        part_number=mpn,
        manufacturer=maker,
        part_type=part_type,
        category_policy=part_type
        if part_type in {"resistor", "capacitor", "inductor", "crystal"}
        else None,
        quantity=quantity,
        requirements=requirements,
    )


def part(
    supplier: Supplier,
    mpn: str,
    maker: str | None,
    *,
    total: float | None = None,
    quantity: int = 100,
    category: str = "Ceramic Capacitors",
    lifecycle: str | None = None,
    packaging: str | None = "Cut Tape",
    stock: int = 100_000,
    replaces: tuple[str, ReplacementSource] | None = None,
    **specs,
) -> SupplierProduct:
    return SupplierProduct(
        supplier=supplier,
        supplier_product_id=f"{supplier.value}-{mpn}-{maker}-{packaging}",
        manufacturer_part_number=mpn,
        manufacturer=maker,
        category=category,
        lifecycle_status=lifecycle,
        normalized_specs=specs,
        replacement_for_mpn=replaces[0] if replaces else None,
        replacement_source=replaces[1] if replaces else None,
        offers=[
            SupplierOffer(
                supplier=supplier,
                supplier_sku=f"{supplier.value}-{mpn}-{maker}-{packaging}",
                packaging=packaging,
                stock=stock,
                moq=1,
                order_multiple=1,
                price_breaks=(
                    []
                    if total is None
                    else [
                        {
                            "quantity": 1,
                            "unit_price": total / quantity,
                            "currency": "KRW",
                        }
                    ]
                ),
            )
        ],
    )


def with_offers(product: SupplierProduct, *offers: tuple[str, float]) -> SupplierProduct:
    """한 부품에 포장이 다른 조건 여러 개. (포장, 100개 총액)"""

    template = product.offers[0]
    return product.model_copy(
        update={
            "offers": [
                template.model_copy(
                    update={
                        "supplier_sku": f"{product.manufacturer_part_number}-{packaging}",
                        "packaging": packaging,
                        "price_breaks": [
                            template.price_breaks[0].model_copy(
                                update={"unit_price": total / 100}
                            )
                        ],
                    },
                    deep=True,
                )
                for packaging, total in offers
            ]
        },
        deep=True,
    )


def policy(mode: ProcurementMode = ProcurementMode.SAMPLE) -> ProcurementPolicyInput:
    return ProcurementPolicyInput(procurement_mode=mode)


def decide(
    query: PlannedQuery,
    *products: SupplierProduct,
    mode: ProcurementMode = ProcurementMode.SAMPLE,
):
    matcher = CandidateMatcher()
    candidates = finalize_candidate_decisions(
        query, [matcher.evaluate(query, product) for product in products]
    )
    candidates = SearchService._add_corroboration(candidates)
    candidates = SearchService._assign_technical_review_ranks(query, candidates)
    candidates = SearchService._assign_selection_recommendations(candidates, query)
    return apply_procurement_decisions(query, candidates, policy(mode))


def picked(result) -> tuple[str, str, str | None] | None:
    """(품번, 제조사, 포장) — 고른 것이 없으면 None."""

    for candidate in result[0]:
        for offer in candidate.product.offers:
            decision = offer.procurement_decision
            if decision is not None and decision.recommendation.value != "none":
                return (
                    candidate.product.manufacturer_part_number,
                    candidate.product.manufacturer or "",
                    offer.packaging,
                )
    return None


MASS = ProcurementMode.MASS

# --- 제조사 ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("bom_name", "supplier_name"),
    [
        ("Panasonic", "Panasonic Industry"),
        ("Microchip", "Microchip Technology"),
        ("Würth Elektronik", "Wurth Elektronik"),
        ("TE Connectivity", "TE Connectivity / P&B"),
        ("Linear Technology", "Analog Devices Inc."),
        ("Intel(Altera)", "Altera"),
        ("Alpha & Omega Semiconductor", "Alpha and Omega Semiconductor"),
        ("Nexperia", "Nexperia USA Inc."),
        ("Vishay Semiconductors", "Vishay Siliconix"),
        ("NDK", "NDK (NIHON DEMPA KOGYO CO., LTD)"),
        ("Same Sky", "Same Sky (Formerly CUI Devices)"),
        ("Walsin", "Walsin Technology Corporation"),
        ("ST(意法半导体)", "STMicroelectronics"),
        ("ON", "ON Semiconductor"),
        ("Avago", "BROADCOM"),
        ("IOR", "Infineon Technologies"),
        ("JAE", "Japan Aviation Electronics Industry, Limited"),
        ("RICOH", "Nisshinbo Micro Devices Inc."),
        ("Micro Commercial Co", "Micro Commercial Components (MCC)"),
        ("Cypress", "Infineon Technologies"),
        ("Intersil", "Renesas Electronics Corporation"),
        ("National Semiconductor", "Texas Instruments"),
        ("C&K", "Littelfuse/C&K"),
        ("TE", "TE Connectivity / AMP"),
        # 여러 회사를 함께 적은 칸은 그중 하나면 된다.
        ("ON /LRC", "LRC"),
        ("Yageo, Walsin", "YAGEO"),
    ],
)
def test_one_company_written_differently_is_the_same_manufacturer(
    bom_name: str, supplier_name: str
):
    assert manufacturers_compatible(bom_name, supplier_name) is True


@pytest.mark.parametrize(
    ("bom_name", "supplier_name"),
    [
        ("Texas Instruments", "VCC"),
        ("Vishay", "VBsemi"),
        ("Nexperia", "Toohong"),
        ("Walsin", "Knowles Novacap"),
        ("Micron", "Micronas"),
        ("Murata", "TDK"),
        ("ON /LRC", "UMW"),
        ("STMicroelectronics", "STARSEA"),
        ("ON", "ONCHIP"),
        ("AMS", "ams OSRAM"),  # AMS 는 Advanced Monolithic Systems 일 수 있다
    ],
)
def test_similar_or_cloned_names_stay_different_manufacturers(
    bom_name: str, supplier_name: str
):
    assert manufacturers_compatible(bom_name, supplier_name) is False


def test_specified_manufacturer_wins_over_a_cheaper_better_documented_clone():
    # TI 를 지정한 TPS7A2033PDBVR 에 사양이 더 많이 확인되고 싼 다른 회사 부품이 들어갔다.
    result = decide(
        bom("TPS7A2033PDBVR", maker="Texas Instruments", part_type="ic", package="SOT235"),
        part(
            Supplier.UNIKEYIC,
            "TPS7A2033PDBVR",
            "VCC",
            total=771,
            category="LDO regulator",
            package="SOT235",
        ),
        part(
            Supplier.MOUSER,
            "TPS7A2033PDBVR",
            "Texas Instruments",
            total=2_519,
            category="LDO regulator",
        ),
    )

    assert picked(result) == ("TPS7A2033PDBVR", "Texas Instruments", "Cut Tape")
    assert result[1].status == "automatic_recommended"


def test_only_another_manufacturer_available_needs_confirmation():
    result = decide(
        bom("SI2365EDS-T1-GE3", maker="Vishay", part_type="transistor"),
        part(
            Supplier.UNIKEYIC,
            "SI2365EDS-T1-GE3",
            "VBsemi",
            total=2_700,
            category="MOSFET transistor",
        ),
        part(
            Supplier.MOUSER,
            "SI2365EDS-T1-GE3",
            "Vishay Siliconix",
            total=37_200,
            stock=0,
            category="MOSFET transistor",
        ),
    )

    assert picked(result) == ("SI2365EDS-T1-GE3", "VBsemi", "Cut Tape")
    assert result[1].status == "review_recommended"
    assert result[1].confirmation_required is True


def test_without_a_specified_manufacturer_the_cheapest_exact_part_is_still_automatic():
    result = decide(
        bom("2N7002", part_type="transistor"),
        part(Supplier.DIGIKEY, "2N7002", "onsemi", total=9_000, category="transistor"),
        part(Supplier.UNIKEYIC, "2N7002", "BORN", total=1_100, category="transistor"),
    )

    assert picked(result) == ("2N7002", "BORN", "Cut Tape")
    assert result[1].status == "automatic_recommended"


def reevaluate(result, *, quantity: int, mode=ProcurementMode.SAMPLE):
    return reevaluate_procurement(
        ProcurementReevaluationRequest(
            component_id="line",
            candidates=[candidate.model_dump(mode="json") for candidate in result[0]],
            required_quantity=quantity,
            procurement_policy=policy(mode),
        )
    )


def test_other_makers_compete_on_price_and_a_quantity_change_keeps_the_choice():
    # 재평가 요청에는 BOM 의 제조사가 없다. 그래도 첫 검색과 같은 것을 골라야 한다.
    first = decide(
        bom("PMEG10010ELRX", maker="Nexperia", part_type="diode"),
        part(Supplier.DIGIKEY, "PMEG10010ELRX", "GOODWORK", total=31_900, category="Schottky diode"),
        part(Supplier.UNIKEYIC, "PMEG10010ELRX", "Toohong", total=11_700, category="Schottky diode"),
    )
    again = reevaluate(first, quantity=120)

    assert picked(first) == ("PMEG10010ELRX", "Toohong", "Cut Tape")
    assert first[1].confirmation_required is True
    assert (
        again.procurement_decision.review_offer_key == first[1].review_offer_key
    )


def test_a_quantity_change_does_not_leave_the_specified_maker():
    first = decide(
        bom("PMEG10010ELRX", maker="Nexperia", part_type="diode"),
        part(Supplier.MOUSER, "PMEG10010ELRX", "Nexperia USA Inc.", total=63_400, category="Schottky diode"),
        part(Supplier.UNIKEYIC, "PMEG10010ELRX", "Toohong", total=11_700, category="Schottky diode"),
    )
    again = reevaluate(first, quantity=120)

    assert picked(first) == ("PMEG10010ELRX", "Nexperia USA Inc.", "Cut Tape")
    assert (
        again.procurement_decision.automatic_offer_key == first[1].automatic_offer_key
    )


# --- 수명 정보 ------------------------------------------------------------------------------

NOVACAP_LINE = dict(capacitance_f=1e-9, voltage_v=2_000.0, package="1206")


def test_lifecycle_known_to_one_distributor_is_shared_for_the_same_part():
    # 디지키는 Walsin 부품이 활성인 것을 알지만 재고가 없다. 유니키IC 는 재고가 있지만 수명을
    # 모른다. 이 까닭만으로 307만원짜리가 1만 5천원짜리를 이겼다.
    result = decide(
        bom("1206B102K202CT", **NOVACAP_LINE),
        part(Supplier.DIGIKEY, "1206B102K202CT", "Knowles Novacap", total=3_075_042, lifecycle="활성", **NOVACAP_LINE),
        part(Supplier.DIGIKEY, "1206B102K202CT", "Walsin Technology Corporation", total=15_000, stock=0, lifecycle="활성", **NOVACAP_LINE),
        part(Supplier.UNIKEYIC, "1206B102K202CT", "Walsin Technology", total=15_578, **NOVACAP_LINE),
    )

    assert picked(result) == ("1206B102K202CT", "Walsin Technology", "Cut Tape")
    walsin = {
        candidate.decision.technical_evidence_key
        for candidate in result[0]
        if (candidate.product.manufacturer or "").startswith("Walsin")
    }
    assert len(walsin) == 1


def test_a_caution_from_any_distributor_covers_the_whole_part():
    candidates, _component = decide(
        bom("ABC1234567", part_type="ic"),
        part(Supplier.DIGIKEY, "ABC1234567", "Acme", total=1_000, category="ic logic", lifecycle="Active"),
        part(Supplier.MOUSER, "ABC1234567", "Acme", total=900, category="ic logic", lifecycle="Not Recommended for New Designs"),
        part(Supplier.UNIKEYIC, "ABC1234567", "Acme", total=800, category="ic logic"),
    )

    assert {c.decision.lifecycle_state for c in candidates} == {LifecycleState.CAUTION}
    assert {c.decision.lifecycle_code.value for c in candidates} == {"nrnd"}


def test_lifecycle_is_not_shared_across_makers_or_with_an_unknown_maker():
    candidates, _component = decide(
        bom("ABC1234567", part_type="ic"),
        part(Supplier.DIGIKEY, "ABC1234567", "Acme", total=1_000, category="ic logic", lifecycle="Active"),
        part(Supplier.MOUSER, "ABC1234567", "Other", total=900, category="ic logic"),
        part(Supplier.UNIKEYIC, "ABC1234567", None, total=800, category="ic logic"),
    )

    states = {c.product.supplier: c.decision.lifecycle_state for c in candidates}
    assert states == {
        Supplier.DIGIKEY: LifecycleState.ACTIVE,
        Supplier.MOUSER: LifecycleState.UNKNOWN,
        Supplier.UNIKEYIC: LifecycleState.UNKNOWN,
    }


# --- 릴 상한 --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("reel", "cheapest", "expected"),
    [
        (4_281, 1_289, "Tape & Reel"),  # 2N7002 — 비율은 크지만 3천원 안
        (360_382, 350_581, "Tape & Reel"),  # INA241A3IDDFR — 3천원을 넘지만 10% 안
        (110_000, 100_000, "Tape & Reel"),  # 딱 10%
        (110_001, 100_000, "Cut Tape"),
        (4_289, 1_289, "Tape & Reel"),  # 딱 3천원
        (4_290, 1_289, "Cut Tape"),
        (1_777_662, 1_109_040, "Cut Tape"),  # MAX-M10M-00B
    ],
)
def test_mass_mode_pays_for_a_reel_only_within_the_cap(
    reel: int, cheapest: int, expected: str
):
    result = decide(
        bom("ABC1234567", part_type="ic"),
        with_offers(
            part(Supplier.DIGIKEY, "ABC1234567", "Acme", total=1, category="ic logic"),
            ("Tape & Reel", reel),
            ("Cut Tape", cheapest),
        ),
        mode=MASS,
    )

    assert picked(result)[2] == expected
    reasons = result[1].recommendation_reason_codes
    assert ("mass_production_reel_preferred" in reasons) is (expected != "Cut Tape")
    assert ("mass_production_reel_premium_exceeded" in reasons) is (
        expected == "Cut Tape"
    )


def test_a_custom_reel_inside_the_cap_is_used_when_the_manufacturer_reel_is_not():
    result = decide(
        bom("ABC1234567", part_type="ic"),
        with_offers(
            part(Supplier.DIGIKEY, "ABC1234567", "Acme", total=1, category="ic logic"),
            ("Tape & Reel", 1_200_000),
            ("Digi-Reel®", 1_050_000),
            ("Cut Tape", 1_000_000),
        ),
        mode=MASS,
    )

    assert picked(result)[2] == "Digi-Reel®"


def test_korean_packaging_words_are_understood():
    # 진짜 릴을 못 알아봐 더 비싼 재포장 릴이 뽑혔다(NRF9151-LACA-R7).
    result = decide(
        bom("NRF9151-LACA-R7", part_type="ic"),
        with_offers(
            part(Supplier.DIGIKEY, "NRF9151-LACA-R7", "Nordic", total=1, category="ic module"),
            ("Digi-Reel®", 31_403_920),
            ("테이프 및 릴(TR)", 26_766_078),
            ("컷 테이프(CT)", 31_403_920),
        ),
        mode=MASS,
    )

    assert picked(result)[2] == "테이프 및 릴(TR)"
    assert result[1].recommendation_reason_codes.count("mass_production_reel_preferred") == 1


RESISTOR_LINE = dict(resistance_ohm=100.0, tolerance_percent=1.0, package="0402")


def test_the_cap_is_measured_against_every_comparable_part():
    # 같은 회사의 박막 릴 518만원이 일반품 2만 3천원을 이겼다. 자기 묶음 안에서만 재면 이긴다.
    expensive = with_offers(
        part(Supplier.DIGIKEY, "RNCF0402BTE100R", "Stackpole", total=1, category="Chip Resistor", lifecycle="Active", **RESISTOR_LINE),
        ("Tape & Reel", 5_182_186),
        ("Cut Tape", 5_100_000),
    )
    cheap = part(Supplier.DIGIKEY, "RMCF0402FT100R", "Stackpole", total=23_832, category="Chip Resistor", lifecycle="Active", packaging="Bulk", **RESISTOR_LINE)
    result = decide(bom(None, part_type="resistor", **RESISTOR_LINE), expensive, cheap, mode=MASS)

    assert picked(result)[0] == "RMCF0402FT100R"
    assert "mass_production_reel_premium_exceeded" in result[1].recommendation_reason_codes


def test_the_chosen_group_uses_the_shared_cap_for_its_own_offer():
    # 묶음 안에서는 10% 안이지만 옆 묶음까지 보면 한도를 넘는 릴은 고르지 않는다.
    first = with_offers(
        part(Supplier.DIGIKEY, "AAA0402FT100R", "Acme", total=1, category="Chip Resistor", lifecycle="Active", **RESISTOR_LINE),
        ("Tape & Reel", 1_090_000),
        ("Digi-Reel®", 1_020_000),
        ("Cut Tape", 1_000_000),
    )
    second = part(Supplier.DIGIKEY, "BBB0402FT100R", "Acme", total=950_000, category="Chip Resistor", lifecycle="Active", packaging="Bulk", **RESISTOR_LINE)
    result = decide(bom(None, part_type="resistor", **RESISTOR_LINE), first, second, mode=MASS)

    assert picked(result) == ("AAA0402FT100R", "Acme", "Digi-Reel®")


def test_sample_mode_ignores_reels_altogether():
    result = decide(
        bom("ABC1234567", part_type="ic"),
        with_offers(
            part(Supplier.DIGIKEY, "ABC1234567", "Acme", total=1, category="ic logic"),
            ("Tape & Reel", 1_001),
            ("Cut Tape", 1_000),
        ),
    )

    assert picked(result)[2] == "Cut Tape"


# --- 대체품 ---------------------------------------------------------------------------------

STOCK = ReplacementSource.ENGINE_STOCK_FALLBACK
FAMILY = ReplacementSource.ENGINE_MPN_FALLBACK
DIGIKEY_SUGGESTED = ReplacementSource.DIGIKEY_SUBSTITUTION
MOUSER_SUGGESTED = ReplacementSource.MOUSER_SUGGESTED


def replaced(query: PlannedQuery, substitute: SupplierProduct, **original_specs):
    """원래 부품은 품절이고 대체품만 살 수 있다."""

    original = part(
        Supplier.DIGIKEY,
        query.part_number,
        "Original",
        total=1_000,
        stock=0,
        category=substitute.category or "",
        lifecycle="Active",
        **original_specs,
    )
    return decide(query, original, substitute)


@pytest.mark.parametrize(
    ("bom_part", "part_type", "substitute", "category", "source"),
    [
        ("ADM2587EBRWZ", "ic", "SN74HCT244NSR", "logic buffer ic", STOCK),
        ("ADM2587EBRWZ", "ic", "AS8512-ZSSM-SSOP20", "Integrated Circuits (ICs)", STOCK),
        ("AD8221ARZ", "ic", "TL084ACDT", "op amp ic", DIGIKEY_SUGGESTED),
        ("SD20C-7", "diode", "PE4320CS_R1_00701", "TVS diode", STOCK),
        ("86093488314755V1LF", "connector", "09232486825", "connector", DIGIKEY_SUGGESTED),
        ("ANY-PART-1", "ic", "ANY-OTHER-2", "ic logic", MOUSER_SUGGESTED),
        (
            "ANY-PART-1",
            "ic",
            "ANY-OTHER-2",
            "ic logic",
            ReplacementSource.ENGINE_PROCUREMENT_FALLBACK,
        ),
    ],
)
def test_parts_whose_function_cannot_be_checked_are_never_replaced_automatically(
    bom_part, part_type, substitute, category, source
):
    result = replaced(
        bom(bom_part, part_type=part_type),
        part(Supplier.MOUSER, substitute, "Other", total=677_714, category=category, replaces=(bom_part, source)),
    )

    assert picked(result) is None
    component = result[1]
    assert component.status == "no_recommendation"
    assert component.primary_unavailability_reason == "out_of_stock"
    assert "unverified_replacement_withheld" in component.recommendation_reason_codes
    # 후보로는 남아 담당자가 고를 수 있다.
    kept = next(c for c in result[0] if c.product.replacement_source == source)
    assert kept.decision.manual_selectable is True


def test_a_resistor_is_not_replaced_by_a_thermistor():
    line = dict(resistance_ohm=10_000.0, tolerance_percent=1.0, package="0603")
    result = replaced(
        bom("RC0603F103CS", part_type="resistor", **line),
        part(Supplier.DIGIKEY, "NTCG164KF104FTDS", "TDK", total=3_000, category="NTC 서미스터", replaces=("RC0603F103CS", STOCK), **line),
    )

    assert picked(result) is None


@pytest.mark.parametrize("source", [STOCK, DIGIKEY_SUGGESTED, MOUSER_SUGGESTED])
def test_a_fully_checked_passive_replacement_is_selected_for_review(source):
    line = dict(capacitance_f=1e-6, voltage_v=50.0, package="0402")
    result = replaced(
        bom("GRM155R61H105KE05D", **line),
        part(Supplier.MOUSER, "MSASU105CB5105KFNA01", "Taiyo Yuden", total=9_000, replaces=("GRM155R61H105KE05D", source), **line),
        **line,
    )

    assert picked(result) == ("MSASU105CB5105KFNA01", "Taiyo Yuden", "Cut Tape")
    assert result[1].status == "review_recommended"
    assert result[1].technical_fallback_used is True


@pytest.mark.parametrize("missing", ["package", "capacitance_f", "voltage_v"])
def test_a_passive_replacement_with_an_unconfirmed_key_value_is_withheld(missing):
    line = dict(capacitance_f=1e-6, voltage_v=50.0, package="0402")
    known = {name: value for name, value in line.items() if name != missing}
    result = replaced(
        bom("GRM155R61H105KE05D", **line),
        part(Supplier.MOUSER, "OTHER-1UF", "Taiyo Yuden", total=9_000, replaces=("GRM155R61H105KE05D", STOCK), **known),
        **line,
    )

    assert picked(result) is None


def test_no_automatic_replacement_when_the_bom_contradicts_the_original_part():
    # BOM 은 220nF, 적힌 품번은 22nF 다. 어느 쪽이 맞는지 사람이 정해야 한다.
    line = dict(capacitance_f=220e-9, package="0805")
    result = replaced(
        bom("GCJ21BR71H223KA01L", **line),
        part(Supplier.MOUSER, "C0805C224J1RACTU", "KEMET", total=5_000, replaces=("GCJ21BR71H223KA01L", STOCK), **line),
        capacitance_f=22e-9,
        package="0805",
    )

    assert picked(result) is None


def test_no_automatic_replacement_when_the_original_part_has_another_size():
    line = dict(resistance_ohm=10_000.0, tolerance_percent=1.0)
    result = replaced(
        bom("RC0603F103CS", part_type="resistor", package="0603", **line),
        part(Supplier.DIGIKEY, "RMCF0603FT10K0", "Stackpole", total=900, category="Chip Resistor", replaces=("RC0603F103CS", STOCK), package="0603", **line),
        package="0201",
        **line,
    )

    assert picked(result) is None


@pytest.mark.parametrize(
    ("original", "substitute", "maker"),
    [
        ("ACM2520-301-2P", "ACM2520-301-2P-T002", "TDK"),
        ("MLZ2012M150W", "MLZ2012M150WT000", "TDK"),
        ("ZX62D-B-5PA8", "ZX62D-B-5PA8(30)", "Hirose Connector"),
        ("TPS7A7200RGTR", "TPS7A7200RGTT", "Texas Instruments"),
        ("ADM2587EBRWZ", "ADM2587EBRWZ-REEL7", "Analog Devices"),
        ("LPS6235-153MRB", "LPS6235-153MRC", "Coilcraft"),
    ],
)
def test_the_same_part_in_other_packaging_is_selected_even_without_specs(
    original, substitute, maker
):
    result = decide(
        bom(original, part_type="ic"),
        part(Supplier.DIGIKEY, original, maker, total=1_000, stock=0, category="ic logic"),
        part(Supplier.MOUSER, substitute, maker, total=270_780, category="ic logic", replaces=(original, MOUSER_SUGGESTED)),
    )

    assert picked(result) == (substitute, maker, "Cut Tape")
    assert result[1].confirmation_required is True


@pytest.mark.parametrize(
    ("original", "substitute", "maker", "source"),
    [
        ("XAL6060-223MEC", "XAL6060-182MEC", "Coilcraft", FAMILY),  # 22µH → 1.8µH
        # 포장 표기는 회사마다 다르다 — 다른 회사 · 제조사를 모르는 부품에는 적용하지 않는다
        ("MCP2551-I/SN", "MCP2551-I/SN-T100", "Microchip", STOCK),
        ("MCP2551-I/SN", "MCP2551-I/SN(03)", None, STOCK),
        ("MSS1048-104MLC", "MSS1048-474KLC", "Coilcraft", FAMILY),  # 100µH → 470µH
        ("LPS6235-153MRB", "LPS6235-153MRC", "Acme", FAMILY),  # 끝 글자 뜻을 모르는 회사
        ("BSS138", "BSS138W", "onsemi", MOUSER_SUGGESTED),  # 크기가 다른 변형
        ("ISO1042DWVR", "ISO1042BDWVR", "Texas Instruments", DIGIKEY_SUGGESTED),  # 절연 등급
    ],
)
def test_similar_part_numbers_are_not_packaging_variants(
    original, substitute, maker, source
):
    result = decide(
        bom(original, part_type="ic"),
        part(Supplier.DIGIKEY, original, maker, total=1_000, stock=0, category="ic logic"),
        part(Supplier.MOUSER, substitute, maker, total=900, category="ic logic", replaces=(original, source)),
    )

    assert picked(result) is None


# --- 디지키 대체품의 옛 단가 ----------------------------------------------------------------


def test_stored_digikey_substitute_price_is_not_used_when_the_quantity_changes():
    line = dict(resistance_ohm=100_000.0, tolerance_percent=1.0, package="0402")
    original = part(Supplier.DIGIKEY, "RC1005J104CS", "Samsung", total=1_000, stock=0, category="Chip Resistor", **line)
    substitute = part(Supplier.DIGIKEY, "ERJ-2RKF1003X", "Panasonic", total=10, category="Chip Resistor", replaces=("RC1005J104CS", DIGIKEY_SUGGESTED), **line)
    # 예전에 저장된 모양: 포장 · 최소 수량이 없고 1개 구간에 달러 값 0.1 이 원화로 적혀 있다.
    old_offer = substitute.offers[0].model_copy(
        update={"packaging": None, "moq": None, "order_multiple": None}, deep=True
    )
    stored = decide(
        bom("RC1005J104CS", part_type="resistor", **line),
        original,
        substitute.model_copy(update={"offers": [old_offer]}, deep=True),
    )

    assert picked(stored) is None
    again = reevaluate(stored, quantity=3_600)
    assert again.procurement_decision.status == "no_recommendation"
    reasons = {
        reason
        for candidate in again.candidates
        for offer in candidate.product.offers
        for reason in offer.procurement_decision.reason_codes
    }
    assert "substitute_price_unverified" in reasons


# --- 더 싼 후보 알림 ------------------------------------------------------------------------

GENERIC = dict(capacitance_f=20e-12, voltage_v=50.0, tolerance_percent=5.0, dielectric="C0G", package="0402")


def generic_line(expensive: int, cheap: int, **changes):
    return decide(
        bom(None, **GENERIC),
        part(Supplier.DIGIKEY, "600L200FT200T4K", "KYOCERA AVX", total=expensive, lifecycle="Active", **GENERIC),
        part(Supplier.UNIKEYIC, "TCC0402COG200J500AT", "CCTC", total=cheap, **{**GENERIC, **changes}),
    )


def test_a_much_cheaper_part_without_lifecycle_data_is_reported_but_not_selected():
    result = generic_line(448_422, 164)

    assert picked(result)[0] == "600L200FT200T4K"
    notice = result[1].lower_price_notice
    assert notice is not None
    assert notice.line_total == Decimal("164")
    cheap = next(c for c in result[0] if c.product.manufacturer == "CCTC")
    assert notice.offer_key == cheap.product.offers[0].procurement_decision.offer_key
    # 저장했다가 다시 읽어도 같다.
    assert (
        ComponentProcurementDecision.model_validate_json(result[1].model_dump_json())
        == result[1]
    )


@pytest.mark.parametrize(
    ("expensive", "cheap", "reported"),
    [
        (100_000, 50_000, True),
        (100_000, 50_001, False),  # 2배가 안 됨
        (60_000, 10_001, False),  # 5만원이 안 됨
        (60_001, 10_000, True),
    ],
)
def test_lower_price_notice_thresholds(expensive, cheap, reported):
    assert (generic_line(expensive, cheap)[1].lower_price_notice is not None) is reported


def test_lower_price_notice_requires_the_same_confirmed_conditions():
    assert generic_line(448_422, 164, voltage_v=None)[1].lower_price_notice is None


# --- 첫 후보를 살 수 없을 때 ------------------------------------------------------------------


def test_the_next_choice_is_the_cheapest_part_with_the_same_evidence():
    """재고가 모자란 첫 후보 때문에 확인이 덜 된 비싼 부품으로 넘어가면 안 된다.

    100nF 1,900개: 같은 조건이 확인된 18,992원짜리를 두고 643,150원짜리를 고르던 사례.
    """

    line = dict(capacitance_f=1e-7, package="0603")
    result = decide(
        bom(None, **line),
        part(Supplier.UNIKEYIC, "A-FIRST", "CCTC", total=39_661, stock=3, **line),
        part(Supplier.UNIKEYIC, "B-SECOND", "CCTC", total=34_633, **line),
        part(Supplier.UNIKEYIC, "C-CHEAPEST", "FH", total=18_992, **line),
        part(Supplier.MOUSER, "UNCHECKED-SIZE", "KYOCERA AVX", total=1_000, lifecycle="Active", capacitance_f=1e-7),
    )

    assert result[1].technical_fallback_used is True
    assert picked(result)[0] == "C-CHEAPEST"


def test_an_unchecked_part_is_used_only_when_nothing_checked_can_be_bought():
    line = dict(capacitance_f=1e-7, package="0603")
    result = decide(
        bom(None, **line),
        part(Supplier.UNIKEYIC, "A-FIRST", "CCTC", total=39_661, stock=3, **line),
        part(Supplier.MOUSER, "UNCHECKED-SIZE", "KYOCERA AVX", total=1_000, capacitance_f=1e-7),
    )

    assert picked(result)[0] == "UNCHECKED-SIZE"
    assert result[1].confirmation_required is True


def test_a_part_whose_value_is_not_confirmed_is_never_the_next_choice():
    """271Ω 첫 후보의 재고가 없다고 저항값을 모르는 부품(실제로는 49.9Ω)을 고르던 사례."""

    line = dict(resistance_ohm=271.0, package="0603", tolerance_percent=1.0)
    unknown_value = {name: value for name, value in line.items() if name != "resistance_ohm"}
    result = decide(
        bom(None, part_type="resistor", **line),
        part(Supplier.UNIKEYIC, "A-FIRST", "KOA", total=900, stock=3, category="Chip Resistor", **line),
        part(Supplier.MOUSER, "CHPHT0603K49R9FGT", "Vishay", total=2_084_160, category="Chip Resistor", **unknown_value),
    )

    assert picked(result) is None
    assert "unverified_replacement_withheld" in result[1].recommendation_reason_codes


# --- 미터법 크기 ----------------------------------------------------------------------------


def chip_row(row: int, package: str | None, part_type: str = "capacitor", mpn="X") -> dict:
    def state(value):
        return {"value": value, "status": "extracted", "evidence": [], "source": "col"}

    states = {"part_number": state(f"{mpn}{row}"), "part_type": state(part_type)}
    if package is not None:
        states["package"] = state(package)
    return {
        "sheet_index_0based": 0,
        "sheet_name": "BOM",
        "source_rows_1based": [row],
        "reference_designators": [f"C{row}"],
        "raw_fields": {name: item["value"] for name, item in states.items()},
        "field_states": states,
    }


def required_package(sizes: list, index: int = 0) -> str | None:
    batch = build_batch_from_result(
        {
            "schema_version": "1.0",
            "source_file": "bom.xlsx",
            "components": [
                chip_row(row, *(size if isinstance(size, tuple) else (size,)))
                for row, size in enumerate(sizes, start=1)
            ],
        }
    )
    query = QueryPlanner().plan(batch.components[index])
    return query.requirements["package"].normalized_value


def test_a_metric_bom_reads_0603_as_metric():
    assert required_package(["0603", "1005", "1608", "2012"]) == "0201"
    assert required_package(["0402", "1005", "1608", "2012"]) == "01005"
    # 삼성 CL03 · TDK C0603X… 는 미터법 0603 이다. 품번 숫자가 같아도 인치라는 증거가 아니다.
    for mpn in ("CL03A104KO3NNNC", "C0603X5R1E104K030BB"):
        sizes = ["0603", "1005", "1608", "2012", ("0603", "capacitor", mpn)]
        assert required_package(sizes) == "0201"


@pytest.mark.parametrize(
    "others",
    [
        ["0402", "0805", "1206"],  # 인치 BOM
        ["1005", "1608"],  # 미터법 줄이 둘뿐
        ["1005", "1608", "2012", "0805"],  # 인치 표기가 섞임
        ["0402/1005", "0603/1608", "0805/2012", "1206/3216"],  # 병기 — 0603 은 인치
        ["CAPPM3216X180N"] * 4,  # 회로 라이브러리 이름은 늘 미터법이다
        # 품번이 인치 크기를 말한다 — 여러 BOM 을 합친 목록에서 흔하다.
        ["1005", "1608", "2012", ("0402", "resistor", "RC0402FR-0710KL")],
        ["1005", "1608", "2012", ("0603", "capacitor", "C0603C104K5RACTU")],
        [],
    ],
)
def test_other_boms_keep_reading_0603_as_imperial(others):
    assert required_package(["0603", *others]) == "0603"


def test_sizes_of_other_part_types_do_not_decide_the_notation():
    # 트랜지스터 칸의 2010 은 칩 크기가 아니다(견적 476).
    sizes = ["0603", "1005", "1608", "2012", ("2010", "transistor")]
    assert required_package(sizes) == "0201"
    crystals = ["0603", ("2520", "crystal"), ("3225", "crystal"), ("3225", "crystal")]
    assert required_package(crystals) == "0603"


def test_a_metric_note_on_the_size_itself_is_respected():
    assert normalize_package("0603 metric", "capacitor") == "0201"
    assert normalize_package("0603(미터법)", "capacitor") == "0201"
    assert normalize_package("Metric 0402", "resistor") == "01005"
    assert normalize_package("0603 (1608 Metric)", "capacitor") == "0603"
    assert normalize_package("0201 (0603 Metric)", "capacitor") == "0201"


def test_another_maker_with_a_mixed_up_part_type_still_needs_only_confirmation():
    """BOM 종류 칸이 어긋난 정확 품번 — 제조사까지 다르다고 후보에서 사라지면 안 된다."""

    query = bom("SMBJ7.0A", maker="RUILON", part_type=None)
    matcher = CandidateMatcher()
    match = matcher.evaluate(
        query, part(Supplier.UNIKEYIC, "SMBJ7.0A", "Littelfuse", total=10_952, category="TVS")
    )
    match = match.model_copy(
        update={"conflicts": [*match.conflicts, "part_type_source_conflict"]}
    )
    candidates = finalize_candidate_decisions(query, [match])
    candidates = SearchService._assign_technical_review_ranks(query, candidates)
    candidates = SearchService._assign_selection_recommendations(candidates, query)
    result = apply_procurement_decisions(query, candidates, policy())

    assert picked(result)[0] == "SMBJ7.0A"
    assert result[1].status == "review_recommended"


def test_eligibility_of_a_different_maker_is_recorded_on_the_candidate():
    candidates, _component = decide(
        bom("LM321", maker="HXY MOSFET", part_type="ic"),
        part(Supplier.DIGIKEY, "LM321", "Slkor", total=144, category="op amp ic"),
    )

    assert candidates[0].decision.selection_eligibility == SelectionEligibility.MANUAL_REVIEW
    assert "manufacturer_confirmation_required" in candidates[0].decision.reason_codes
