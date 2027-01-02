"""Turns Word files, slides and photos into PDFs, the one format that the reader, citations and offline copies know."""

import io
import logging
import zipfile
from collections.abc import Callable, Iterator
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import docx
import pptx
from docx.table import Table
from docx.text.paragraph import Paragraph
from fontTools.ttLib import TTFont  # type: ignore[import-untyped]
from fpdf import FPDF
from PIL import Image, ImageOps
from pptx.enum.shapes import PP_PLACEHOLDER

log = logging.getLogger(__name__)
FONTS = Path(__file__).parent / "fonts"
FALLBACK = {"kannada": "NotoSansKannada_400Regular.ttf", "devanagari": "NotoSansDevanagari_400Regular.ttf"}
CREATOR = "MarginOwl"  # headings and notes are only read back from PDFs with this in front of the kind
MAX_UNPACKED = 300 * 1024 * 1024
MAX_PIXELS = 60_000_000
PHOTO_SIDE = 2400  # enough to recognise small print on an A4 page
A4 = (210.0, 297.0)
SLIDE_WIDTH = 254.0
Kind = Literal["pdf", "docx", "pptx", "image"]


class UnreadableDocument(Exception):
    """The message is shown to the student."""


def kind_of(data: bytes) -> Kind | None:
    """The content decides, not the file name or the browser's type."""
    if data[:3] == b"\xff\xd8\xff" or data[:8] == b"\x89PNG\r\n\x1a\n" or (data[:4], data[8:12]) == (b"RIFF", b"WEBP"):
        return "image"
    if b"%PDF-" in data[:1024]:
        return "pdf"
    if data[:4] == b"\xd0\xcf\x11\xe0":
        raise UnreadableDocument(
            "This is an older Office file, or one with a password. Save it as .docx or .pptx without a password."
        )
    if data[:2] == b"PK":
        try:
            names = zipfile.ZipFile(io.BytesIO(data)).namelist()
        except zipfile.BadZipFile:
            return None
        if "word/document.xml" in names:
            return "docx"
        if "ppt/presentation.xml" in names:
            return "pptx"
    return None


def _open_image(data: bytes) -> Image.Image:
    picture: Image.Image = Image.open(io.BytesIO(data))
    if picture.width * picture.height > MAX_PIXELS:
        raise ValueError("The picture is too large")
    picture.draft("RGB", (PHOTO_SIDE, PHOTO_SIDE))
    picture = ImageOps.exif_transpose(picture)
    # see-through parts would turn black
    if picture.mode in ("RGBA", "LA", "P", "PA") or "transparency" in picture.info:
        picture = picture.convert("RGBA")
        white = Image.new("RGBA", picture.size, "white")
        picture = Image.alpha_composite(white, picture)
    picture = picture.convert("RGB")
    picture.info.clear()  # drop JPEG COM comments and other metadata
    picture.thumbnail((PHOTO_SIDE, PHOTO_SIDE))
    return picture


def photos_to_pdf(photos: list[bytes]) -> bytes:
    """One page for each photo. They are written anew, which drops the place and time that phones store in them."""
    pdf = FPDF(unit="mm")
    pdf.set_creator(f"{CREATOR} photos")
    for number, data in enumerate(photos, start=1):
        try:
            picture = _open_image(data)
        except Exception as e:  # Pillow raises many types on damaged files
            log.warning("Photo could not be opened: %s", type(e).__name__)
            raise UnreadableDocument(f"Photo {number} is damaged or too large.") from e
        packed = io.BytesIO()
        picture.save(packed, "JPEG", quality=85, comment=b"")
        scale = A4[1] / max(picture.size)
        width, height = picture.width * scale, picture.height * scale
        pdf.add_page(format=(width, height))
        pdf.image(packed, 0, 0, width, height)
    return bytes(pdf.output())


@lru_cache
def _covered() -> frozenset[int]:
    files = ["DejaVuSans.ttf", *FALLBACK.values()]
    return frozenset(code for f in files for code in TTFont(FONTS / f).getBestCmap()) | {9, 10, 13}


class Writer:
    """Simple text from top to bottom. It keeps the words, their order, headings and pictures, not the layout."""

    def __init__(self, size: tuple[float, float]) -> None:
        self.pdf = pdf = FPDF(unit="mm", format=size)
        pdf.set_margin(18)
        pdf.set_auto_page_break(True, 18)
        pdf.add_font("body", "", FONTS / "DejaVuSans.ttf")
        pdf.add_font("body", "B", FONTS / "DejaVuSans-Bold.ttf")
        for name, file in FALLBACK.items():
            pdf.add_font(name, "", FONTS / file)
        pdf.set_fallback_fonts(list(FALLBACK), exact_match=False)
        pdf.set_text_shaping(True)
        self.notes: dict[str, None] = {}  # what was lost, each once and in order

    def text(self, value: str, size: float = 11, bold: bool = False, indent: float = 0) -> None:
        value = value.strip()
        if not value:
            return
        if any(ord(c) not in _covered() for c in value):
            self.notes["Some characters could not be shown."] = None
        self.pdf.set_font("body", "B" if bold else "", size)
        self.pdf.set_x(self.pdf.l_margin + indent)
        self.pdf.multi_cell(0, size * 0.52, value, align="L", new_x="LMARGIN", new_y="NEXT")
        self.pdf.ln(size * 0.16)

    def heading(self, value: str, level: int, size: float) -> None:
        name = " ".join(value.split())
        if not name:
            return
        line_h = size * 0.52
        self.pdf.set_font("body", "B", size)
        self.pdf.set_x(self.pdf.l_margin)
        lines = self.pdf.multi_cell(0, line_h, name, align="L", dry_run=True, output="LINES")
        height = (len(lines) if isinstance(lines, list) else 1) * line_h + size * 0.16
        page_h = self.pdf.h - self.pdf.t_margin - self.pdf.b_margin
        if height <= page_h and self.pdf.will_page_break(height):  # keep heading and section target together
            self.pdf.add_page()
        self.pdf.start_section(name[:300], level, strict=False)
        self.text(name, size, bold=True)

    def picture(self, data: bytes) -> None:
        try:
            picture = _open_image(data)
        except Exception:  # drawings in Windows formats, and damaged pictures
            self.notes["Some pictures could not be shown."] = None
            return
        width = min(self.pdf.epw, picture.width * 25.4 / 96)
        height = width * picture.height / picture.width
        if height > 170:
            width, height = width * 170 / height, 170
        if self.pdf.will_page_break(height):
            self.pdf.add_page()
        self.pdf.image(picture, w=width, h=height)
        self.pdf.ln(3)

    def output(self, kind: str) -> bytes:
        self.pdf.set_creator(f"{CREATOR} {kind}")
        self.pdf.set_subject(" ".join(self.notes))
        return bytes(self.pdf.output())


MATH_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"
MATH_NOTE = "Some equations could not be shown accurately."


def _omath_part(element: Any, local: str, notes: dict[str, None] | None) -> str:
    for child in element:
        if isinstance(child.tag, str) and child.tag == f"{{{MATH_NS}}}{local}":
            return "".join(_words(child, notes)).strip()
    return ""


def _run_script(run: Any) -> str | None:
    """Returns '^' or '_' when a Word/PowerPoint run is formatted as superscript or subscript."""
    for prop in run:
        tag = prop.tag if isinstance(prop.tag, str) else ""
        if tag.rpartition("}")[2] != "rPr":
            continue
        if baseline := prop.get("baseline"):
            try:
                value = int(baseline)
                if value > 0:
                    return "^"
                if value < 0:
                    return "_"
            except ValueError:
                pass
        for setting in prop:
            stag = setting.tag if isinstance(setting.tag, str) else ""
            if stag.rpartition("}")[2] == "vertAlign":
                val = next((v for k, v in setting.attrib.items() if k.endswith("}val") or k == "val"), "")
                if val == "superscript":
                    return "^"
                if val == "subscript":
                    return "_"
    return None


def _words(element: Any, notes: dict[str, None] | None = None) -> Iterator[str]:
    """All text in order, with equations and text boxes, which the libraries leave out."""
    for child in element:
        tag = child.tag if isinstance(child.tag, str) else ""
        ns, _, name = tag.rpartition("}")
        ns = ns.lstrip("{")
        if name in ("Fallback", "pPr", "rPr"):  # a second copy of a text box, and settings
            continue
        if ns == MATH_NS:
            if name in ("fPr", "sSupPr", "sSubPr", "ctrlPr", "oMathPr"):
                continue
            if name == "t":
                yield child.text or ""
            elif name == "f":
                num = _omath_part(child, "num", notes)
                den = _omath_part(child, "den", notes)
                yield f"({num})/({den})"
            elif name == "sSup":
                base = _omath_part(child, "e", notes)
                sup = _omath_part(child, "sup", notes)
                yield f"{base}^({sup})"
            elif name == "sSub":
                base = _omath_part(child, "e", notes)
                sub = _omath_part(child, "sub", notes)
                yield f"{base}_({sub})"
            elif name in ("oMath", "oMathPara", "e", "r", "num", "den", "sup", "sub"):
                yield from _words(child, notes)
            else:
                if notes is not None:
                    notes[MATH_NOTE] = None
                yield f"[equation: {''.join(_words(child, notes)).strip() or 'unsupported'}]"
        elif name == "r" and (marker := _run_script(child)):
            text = "".join(_words(child, notes))
            if text:
                yield f"{marker}({text})"
        elif name == "t":
            yield child.text or ""
        elif name in ("br", "cr"):
            yield "\n"
        elif name in ("tab", "ptab"):
            yield " "
        elif name in ("chart", "relIds") and ("drawingml/2006/chart" in ns or "drawingml/2006/diagram" in ns):
            if notes is not None:
                notes["Charts and diagrams could not be shown."] = None
        elif name == "noBreakHyphen":
            yield "-"
        else:
            if name == "p":
                yield "\n"
            yield from _words(child, notes)


def _rows(writer: Writer, table: Any) -> None:
    """shortcut: a row is one line with bars, draw a real grid if students miss the lines"""
    for row in table.rows:
        # joined cells come twice
        cells = {id(c._tc): " ".join("".join(_words(c._tc, writer.notes)).split()) for c in row.cells}
        writer.text(" | ".join(cells.values()), 10)
    writer.pdf.ln(2)


def _docx(data: bytes) -> Writer:
    document = docx.Document(io.BytesIO(data))
    writer = Writer(A4)
    writer.pdf.add_page()

    def walk(parent: Any) -> None:
        for child in parent:
            name = child.tag.rpartition("}")[2] if isinstance(child.tag, str) else ""
            if name == "p":
                paragraph(Paragraph(child, document))
            elif name == "tbl":
                _rows(writer, Table(child, document))
                pictures(child)
            elif name in ("sdt", "sdtContent", "ins"):  # tables of contents, forms and tracked additions
                walk(child)

    def pictures(element: Any) -> None:
        for blip in element.iter("{http://schemas.openxmlformats.org/drawingml/2006/main}blip"):
            key = blip.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed")
            if key in document.part.related_parts:
                writer.picture(document.part.related_parts[key].blob)
            else:
                writer.notes["Some pictures could not be shown."] = None

    def paragraph(p: Paragraph) -> None:
        value = "".join(_words(p._p, writer.notes))
        style = (p.style.name if p.style else None) or ""
        if style.startswith("Heading ") and style[8:].isdigit():
            level = int(style[8:]) - 1
            writer.heading(value, level, max(12, 18 - 2 * level))
        elif style == "Title":
            writer.text(value, 22, bold=True)
        elif style.startswith("List") or p._p.pPr is not None and p._p.pPr.numPr is not None:
            writer.text(f"• {value.strip()}" if value.strip() else "", indent=5)
        else:
            writer.text(value)
        pictures(p._p)

    walk(document.element.body)
    return writer


SKIPPED = (PP_PLACEHOLDER.FOOTER, PP_PLACEHOLDER.SLIDE_NUMBER, PP_PLACEHOLDER.DATE)


def _slide(slide: Any) -> Callable[[Writer], None]:
    def shapes(writer: Writer, found: Any, title: Any) -> None:
        for shape in sorted(found, key=lambda x: (x.top or 0, x.left or 0)):
            if shape.is_placeholder and shape.placeholder_format.type in SKIPPED or shape == title:
                continue
            if hasattr(shape, "shapes"):
                shapes(writer, shape.shapes, title)
            elif shape.has_text_frame:
                for p in shape.text_frame.paragraphs:
                    writer.text("".join(_words(p._p, writer.notes)), 14 - min(p.level, 3), indent=p.level * 7)
            elif getattr(shape, "has_table", False) and shape.has_table:
                _rows(writer, shape.table)
            elif shape._element.tag.endswith("}pic"):
                try:
                    writer.picture(shape.image.blob)
                except (AttributeError, KeyError, ValueError):  # a picture that is only linked
                    writer.notes["Some pictures could not be shown."] = None
            elif shape._element.tag.endswith("}graphicFrame"):
                writer.notes["Charts and diagrams could not be shown."] = None

    def draw(writer: Writer) -> None:
        title = slide.shapes.title
        if title is not None:
            writer.heading("".join(_words(title._element.txBody, writer.notes)), 0, 22)
        shapes(writer, slide.shapes, title)
        if slide.has_notes_slide and (frame := slide.notes_slide.notes_text_frame) is not None:
            notes = "\n".join("".join(_words(p._p, writer.notes)) for p in frame.paragraphs).strip()
            writer.text(f"Notes: {notes}" if notes else "", 10)

    return draw


def _pptx(data: bytes) -> Writer:
    """Every slide is one page, however long it gets, so page numbers and slide numbers stay the same."""
    writer = Writer((SLIDE_WIDTH, 5000))
    writer.pdf.set_auto_page_break(False)
    for slide in pptx.Presentation(io.BytesIO(data)).slides:
        draw = _slide(slide)
        measure = Writer((SLIDE_WIDTH, 5000))
        measure.pdf.set_auto_page_break(False)
        measure.pdf.add_page()
        draw(measure)
        height = measure.pdf.get_y() + 18
        if height > 5000:
            raise UnreadableDocument("A slide in this presentation is too long to convert.")
        writer.pdf.add_page(format=(SLIDE_WIDTH, max(143, height)))
        draw(writer)
    return writer


def office_to_pdf(data: bytes, kind: Literal["docx", "pptx"]) -> bytes:
    name = "Word file" if kind == "docx" else "presentation"
    try:
        if sum(f.file_size for f in zipfile.ZipFile(io.BytesIO(data)).infolist()) > MAX_UNPACKED:
            raise UnreadableDocument(f"This {name} is too large when it is unpacked.")
        writer = _docx(data) if kind == "docx" else _pptx(data)
        if not writer.pdf.pages_count:
            raise UnreadableDocument(f"This {name} is empty.")
        return writer.output(kind)
    except UnreadableDocument:
        raise
    except Exception as e:  # the libraries raise many types on damaged files
        log.warning("%s could not be converted: %s", kind, type(e).__name__)
        raise UnreadableDocument(f"This {name} is damaged and could not be opened.") from e
