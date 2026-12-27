from __future__ import annotations

from datetime import date, datetime, timezone
from io import BytesIO
import base64
import binascii
import re
from typing import Literal
from xml.sax.saxutils import escape

from pydantic import BaseModel, ConfigDict, Field, model_validator
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import landscape, letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (
    Paragraph,
    Image as PDFImage,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
    KeepTogether,
)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class FramingLineItem(StrictModel):
    description: str = Field(min_length=1, max_length=160)
    amount: float = Field(ge=0, le=1_000_000)


class FramingQuote(StrictModel):
    peer: str = Field(min_length=1, max_length=120)
    origin: str = Field(min_length=1, max_length=255)
    line_items: list[FramingLineItem] = Field(min_length=1, max_length=30)
    subtotal: float = Field(ge=0, le=1_000_000)
    delivery: float = Field(ge=0, le=1_000_000)
    taxes: float = Field(ge=0, le=1_000_000)
    total: float = Field(ge=0, le=1_000_000)
    valid_until: str | None = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def validate_arithmetic(self):
        line_total = sum(line.amount for line in self.line_items)
        if abs(line_total - self.subtotal) > 0.02:
            raise ValueError("Framing quote subtotal does not match its line items.")
        if abs(self.subtotal + self.delivery + self.taxes - self.total) > 0.02:
            raise ValueError("Framing quote total does not match its components.")
        if self.valid_until:
            if re.fullmatch(r"\d{4}-\d{2}-\d{2}", self.valid_until):
                try:
                    date.fromisoformat(self.valid_until)
                except ValueError as exc:
                    raise ValueError("Framing quote validity date is invalid.") from exc
            else:
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})", self.valid_until):
                    raise ValueError("Framing quote validity timestamp must be ISO 8601 with a timezone.")
                try:
                    datetime.fromisoformat(self.valid_until.replace("Z", "+00:00"))
                except ValueError as exc:
                    raise ValueError("Framing quote validity timestamp is invalid.") from exc
        return self


class TearSheetItem(StrictModel):
    title: str = Field(min_length=1, max_length=160)
    artist: str | None = Field(default=None, max_length=160)
    medium: str | None = Field(default=None, max_length=160)
    dimensions: str | None = Field(default=None, max_length=80)
    city: str | None = Field(default=None, max_length=100)
    catalogue_source: str | None = Field(default=None, max_length=200)
    sample: bool = False
    acquisition: Literal["purchase", "rent_3mo"] = "purchase"
    purchase_price_cad: float | None = Field(default=None, ge=0, le=1_000_000)
    trade_price_cad: float | None = Field(default=None, ge=0, le=1_000_000)
    monthly_rental_cad: float | None = Field(default=None, ge=0, le=1_000_000)
    purchase_credit_cad: float | None = Field(default=None, ge=0, le=1_000_000)
    rent_eligible: bool | None = None
    availability: str | None = Field(default=None, max_length=160)
    image_data: str | None = Field(default=None, max_length=700_000)
    framing_quote: FramingQuote | None = None

    @model_validator(mode="after")
    def validate_rental_terms_and_image(self):
        if self.sample:
            if self.acquisition == "rent_3mo":
                raise ValueError("Sample artwork cannot be exported as a rental offer.")
            self.purchase_price_cad = None
            self.trade_price_cad = None
            self.monthly_rental_cad = None
            self.purchase_credit_cad = None
            self.rent_eligible = False
            if self.framing_quote is not None:
                raise ValueError("Sample artwork cannot carry a provider framing quote.")
        if self.acquisition == "rent_3mo" and (self.rent_eligible is not True or self.monthly_rental_cad is None):
            raise ValueError("A rental tear sheet requires confirmed eligibility and a monthly rental price.")
        if self.image_data:
            match = re.fullmatch(r"data:image/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})", self.image_data)
            if not match:
                raise ValueError("Artwork image must be a PNG or JPEG data URL.")
            try:
                decoded = base64.b64decode(match.group(2), validate=True)
            except (binascii.Error, ValueError) as exc:
                raise ValueError("Artwork image data is invalid.") from exc
            if not decoded or len(decoded) > 512 * 1024:
                raise ValueError("Artwork image must not exceed 512 KB.")
            if match.group(1) == "png" and not decoded.startswith(b"\x89PNG\r\n\x1a\n"):
                raise ValueError("Artwork image data does not match its PNG type.")
            if match.group(1) == "jpeg" and not decoded.startswith(b"\xff\xd8\xff"):
                raise ValueError("Artwork image data does not match its JPEG type.")
        return self


class TearSheetRequest(StrictModel):
    project_name: str = Field(min_length=1, max_length=120)
    client_name: str | None = Field(default=None, max_length=120)
    prepared_for: str | None = Field(default=None, max_length=120)
    proposal_name: str | None = Field(default=None, max_length=100)
    project_brief: str | None = Field(default=None, max_length=1200)
    budget_cad: float | None = Field(default=None, ge=0, le=10_000_000)
    include_trade_pricing: bool = False
    items: list[TearSheetItem] = Field(min_length=1, max_length=25)

    @model_validator(mode="after")
    def validate_total_image_payload(self):
        if sum(len(item.image_data or "") for item in self.items) > 4_000_000:
            raise ValueError("Combined artwork images must not exceed 4 MB per tear sheet.")
        return self


def _quote_is_expired(quote: FramingQuote, today: date | None = None) -> bool:
    if not quote.valid_until:
        return False
    current = today or datetime.now(timezone.utc).date()
    if "T" not in quote.valid_until:
        return date.fromisoformat(quote.valid_until) < current
    expiry = datetime.fromisoformat(quote.valid_until.replace("Z", "+00:00"))
    if expiry.tzinfo is None:
        expiry = expiry.replace(tzinfo=timezone.utc)
    return expiry <= datetime.now(timezone.utc)


def _money(value: float | None) -> str:
    return "Not supplied" if value is None else f"CA${value:,.2f}"


def _p(value: str | None, fallback: str = "Not supplied") -> str:
    return escape(value if value else fallback)


def build_tear_sheet_pdf(request: TearSheetRequest) -> bytes:
    """Create an in-memory PDF. No catalogue values or images are fetched server-side."""
    buffer = BytesIO()
    document = SimpleDocTemplate(
        buffer,
        pagesize=landscape(letter),
        rightMargin=0.62 * inch,
        leftMargin=0.62 * inch,
        topMargin=0.62 * inch,
        bottomMargin=0.58 * inch,
        title=f"artzy — {request.project_name}",
        author="artzy",
    )
    base = getSampleStyleSheet()
    title_style = ParagraphStyle(
        "ArtzyTitle", parent=base["Title"], fontName="Helvetica-Bold",
        fontSize=22, leading=26, textColor=colors.HexColor("#142936"),
        alignment=TA_LEFT, spaceAfter=5,
    )
    subtitle_style = ParagraphStyle(
        "ArtzySubtitle", parent=base["Heading2"], fontName="Helvetica-Bold",
        fontSize=14, leading=18, textColor=colors.HexColor("#08679F"),
        spaceBefore=8, spaceAfter=5,
    )
    body_style = ParagraphStyle(
        "ArtzyBody", parent=base["BodyText"], fontName="Helvetica",
        fontSize=8.5, leading=12, textColor=colors.HexColor("#263944"),
    )
    small_style = ParagraphStyle(
        "ArtzySmall", parent=body_style, fontSize=7.5, leading=10,
        textColor=colors.HexColor("#596a73"),
    )
    story = [
        Paragraph("artzy", title_style),
        Paragraph(escape(request.project_name), subtitle_style),
        *([Paragraph(f"Proposal: {escape(request.proposal_name)}", body_style)] if request.proposal_name else []),
        *([Paragraph(f"Project requirements: {escape(request.project_brief)}", body_style)] if request.project_brief else []),
        Paragraph(
            f"Prepared {date.today().isoformat()}"
            + (f"  |  Client: {escape(request.client_name)}" if request.client_name else "")
            + (f"  |  Prepared for: {escape(request.prepared_for)}" if request.prepared_for else ""),
            small_style,
        ),
        Spacer(1, 12),
    ]

    headings = ["Image", "Artwork", "Artist", "Medium", "Dimensions", "Acquisition", "Purchase"] + (["Trade"] if request.include_trade_pricing else []) + ["Monthly rent", "Rental credit", "Availability"]
    data = [[Paragraph(f"<b>{escape(label)}</b>", small_style) for label in headings]]
    for item in request.items:
        image_cell = Paragraph("Image unavailable", small_style)
        if item.image_data:
            try:
                encoded = item.image_data.split(",",1)[1]
                raw_image = base64.b64decode(encoded, validate=True)
                image_cell = PDFImage(BytesIO(raw_image), width=.68*inch, height=.68*inch, kind="proportional", hAlign="LEFT")
            except Exception:
                # The image is optional. A broken image must not prevent metadata export.
                image_cell = Paragraph("Image unavailable", small_style)
        data.append([
            image_cell,
            Paragraph(f"<b>{_p(item.title)}</b><br/>{_p(item.city, '')}" + (f"<br/><font size='7'>{_p(item.catalogue_source)}</font>" if item.catalogue_source else '') + ("<br/><font color='#9b4c24' size='7'><b>SAMPLE LISTING — ILLUSTRATIVE ONLY</b></font>" if item.sample else ''), body_style),
            Paragraph(_p(item.artist), body_style),
            Paragraph(_p(item.medium), body_style),
            Paragraph(_p(item.dimensions), body_style),
            Paragraph("3-month rental" if item.acquisition == "rent_3mo" else "Purchase", body_style),
            Paragraph(_money(item.purchase_price_cad), body_style),
            *([Paragraph(_money(item.trade_price_cad), body_style)] if request.include_trade_pricing else []),
            Paragraph(_money(item.monthly_rental_cad), body_style),
            Paragraph(_money(item.purchase_credit_cad), body_style),
            Paragraph(_p(item.availability), body_style),
        ])
    table = Table(data, repeatRows=1, colWidths=[.78*inch, 1.12*inch, .88*inch, .88*inch, .75*inch, .78*inch, .65*inch] + ([.65*inch] if request.include_trade_pricing else []) + [.7*inch, .72*inch, .82*inch], rowHeights=[None] + [.86*inch] * len(request.items))
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#EAF4FA")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.HexColor("#142936")),
        ("GRID", (0, 0), (-1, -1), .35, colors.HexColor("#d6e0e5")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F8FAFB")]),
    ]))
    story.append(table)

    purchase_items = [item for item in request.items if item.acquisition == "purchase"]
    rental_items = [item for item in request.items if item.acquisition == "rent_3mo"]
    complete_purchase = not purchase_items or all(item.purchase_price_cad is not None for item in purchase_items)
    complete_trade = bool(purchase_items) and all(item.trade_price_cad is not None for item in purchase_items)
    complete_rental = not rental_items or all(item.monthly_rental_cad is not None for item in rental_items)
    complete_credit = bool(rental_items) and all(item.purchase_credit_cad is not None for item in rental_items)
    story.extend([Spacer(1, 12), Paragraph("Selected project totals", subtitle_style)])
    totals = [["Purchase total (purchase items)", _money(sum(i.purchase_price_cad for i in purchase_items) if complete_purchase else None)]]
    if request.include_trade_pricing:
        totals.append(["Trade total (purchase items)", _money(sum(i.trade_price_cad for i in purchase_items) if complete_trade else None)])
    totals.extend([
        ["Three-month rental total (rental items)", _money(sum(i.monthly_rental_cad * 3 for i in rental_items) if complete_rental else None)],
        ["Rental purchase credit (not deducted from rental outlay)", _money(sum(i.purchase_credit_cad for i in rental_items) if complete_credit else None)]
    ])
    if rental_items:
        complete_rent_to_own = all(
            item.rent_eligible is True and item.monthly_rental_cad is not None
            and item.purchase_price_cad is not None and item.purchase_credit_cad is not None
            for item in rental_items
        )
        rent_to_own_total = None
        if complete_rent_to_own:
            rent_to_own_total = sum(
                item.monthly_rental_cad * 3
                + max(0, item.purchase_price_cad - min(item.purchase_price_cad, item.purchase_credit_cad))
                for item in rental_items
            )
        totals.append(["Optional rent-to-own projection (rent + purchase balance)", _money(rent_to_own_total)])
    acquisition_total = (sum(i.purchase_price_cad for i in purchase_items) if complete_purchase else None)
    if complete_rental and acquisition_total is not None:
        acquisition_total += sum(i.monthly_rental_cad * 3 for i in rental_items)
    else:
        acquisition_total = None
    all_quote_items = [item for item in request.items if item.framing_quote is not None]
    expired_quote_items = [item for item in all_quote_items if _quote_is_expired(item.framing_quote)]
    quote_items = [item for item in all_quote_items if not _quote_is_expired(item.framing_quote)]
    framing_total = sum(item.framing_quote.total for item in quote_items) if quote_items else None
    if framing_total is not None:
        totals.append([f"Current partner framing, delivery and taxes ({len(quote_items)}/{len(request.items)} artworks quoted)", _money(framing_total)])
    if expired_quote_items:
        totals.append(["Expired partner quotes excluded from current estimate", str(len(expired_quote_items))])
    if acquisition_total is not None and framing_total is not None:
        totals.append(["Known project subtotal (acquisition + quoted framing)", _money(acquisition_total + framing_total)])
        if len(quote_items) == len(request.items):
            totals.append(["Complete quoted project estimate", _money(acquisition_total + framing_total)])
    elif acquisition_total is not None:
        totals.append(["Known project subtotal (framing not quoted)", _money(acquisition_total)])
    totals_table = Table([[Paragraph(f"<b>{escape(label)}</b>", body_style), Paragraph(value, body_style)] for label, value in totals], colWidths=[3.2*inch, 1.5*inch])
    totals_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#F3F7F9")),
        ("BOX", (0, 0), (-1, -1), .35, colors.HexColor("#d6e0e5")),
        ("INNERGRID", (0, 0), (-1, -1), .25, colors.HexColor("#d6e0e5")),
        ("LEFTPADDING", (0, 0), (-1, -1), 7),
        ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    story.append(totals_table)
    if request.budget_cad is not None:
        variance = request.budget_cad - acquisition_total if acquisition_total is not None else None
        position = (f"Within acquisition budget by {_money(variance)}" if variance >= 0 else f"Over acquisition budget by {_money(abs(variance))}") if variance is not None else "Not comparable — acquisition pricing is incomplete"
        budget_line = f"Client budget: {_money(request.budget_cad)}  |  Acquisition-only position (framing excluded): {escape(position)}"
        if acquisition_total is not None and framing_total is not None and len(quote_items) == len(request.items):
            total_variance = request.budget_cad - (acquisition_total + framing_total)
            total_position = f"Within full budget by {_money(total_variance)}" if total_variance >= 0 else f"Over full budget by {_money(abs(total_variance))}"
            budget_line += f"  |  Full quoted project position: {escape(total_position)}"
        elif quote_items:
            budget_line += f"  |  Full position unavailable — framing quotes cover {len(quote_items)}/{len(request.items)} artworks"
        story.extend([Spacer(1, 6), Paragraph(budget_line, body_style)])

    for item in request.items:
        quote = item.framing_quote
        if not quote:
            continue
        expired = _quote_is_expired(quote)
        lines = [Paragraph(f"{escape(item.title)} — partner-reported framing estimate" + (" (EXPIRED — excluded from current estimate)" if expired else ""), subtitle_style)]
        lines.append(Paragraph(f"Partner: {escape(quote.peer)} ({escape(quote.origin)})", small_style))
        lines.extend(Paragraph(f"{escape(line.description)} — {_money(line.amount)}", body_style) for line in quote.line_items)
        lines.append(Paragraph(
            f"Subtotal {_money(quote.subtotal)}  |  Delivery {_money(quote.delivery)}  |  Taxes {_money(quote.taxes)}  |  Total {_money(quote.total)}"
            + (f"  |  Valid until {escape(quote.valid_until)}" if quote.valid_until else ""),
            body_style,
        ))
        story.extend([Spacer(1, 8), KeepTogether(lines)])

    story.extend([
        Spacer(1, 14),
        Paragraph(
            "Commercial amounts and availability are included only when supplied by a connected catalogue or partner. "
            "Partner estimates are not final offers. Confirm price, availability, rental terms, delivery, taxes and framing "
            "directly with the gallery or vendor. Any rent-to-own projection applies the stated purchase credit once after "
            "three months of rental and excludes framing, delivery and taxes. Room visualizations are illustrative, not measured installation plans.",
            small_style,
        ),
    ])

    def add_page_number(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 7)
        canvas.setFillColor(colors.HexColor("#667782"))
        canvas.drawRightString(landscape(letter)[0] - 0.62*inch, 0.32*inch, f"artzy  |  {doc.page}")
        canvas.restoreState()

    document.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    return buffer.getvalue()
