"""Generated PDF fixtures, so no copyrighted or binary files live in the repository."""

import io
import textwrap

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

FILLER = [
    ("Memory paging", "Paging divides physical memory into frames and logical memory into pages of equal size."),
    ("File systems", "An inode stores the metadata of a file, including its size, owner and block pointers."),
    ("CPU scheduling", "Round robin scheduling gives every process a fixed time quantum on the processor."),
    ("Virtual memory", "Demand paging loads a page only when a running program first refers to it."),
]
DEADLOCK = (
    "A deadlock is a situation in which a set of processes are blocked because each process is holding a "
    "resource and waiting for another resource held by some other process. "
    "Four necessary conditions must hold at the same time: mutual exclusion, hold and wait, no preemption, "
    "and circular wait. Removing any one of these conditions prevents deadlock."
)


def make_pdf(pages: list[list[str]]) -> bytes:
    """Each page is a list of paragraphs. An empty list is a page with a shape but no text, like a scan."""
    buffer = io.BytesIO()
    pdf = canvas.Canvas(buffer, pagesize=A4, invariant=1)
    for paragraphs in pages:
        y = 780
        if not paragraphs:
            pdf.rect(100, 300, 300, 300, fill=1)
        for paragraph in paragraphs:
            heading = len(paragraph) < 60 and not paragraph.endswith(".")
            pdf.setFont("Helvetica-Bold" if heading else "Helvetica", 17 if heading else 12)
            for line in textwrap.wrap(paragraph, 85):
                pdf.drawString(60, y, line)
                y -= 16
            y -= 12
        pdf.showPage()
    pdf.save()
    return buffer.getvalue()


def textbook(pages: int = 100, topic_page: int = 85) -> bytes:
    content = []
    for n in range(1, pages + 1):
        if n == topic_page:
            content.append(["Chapter 7 Deadlocks", DEADLOCK])
            continue
        title, sentence = FILLER[n % len(FILLER)]
        heading = [f"Chapter {n // 20 + 1} {title}"] if n % 20 == 1 and n < topic_page else []
        content.append([*heading, f"{sentence} This is note {n} about {title.lower()}."])
    return make_pdf(content)
