"""Optional, local PDFium check. Input coordinates use points from the top left."""
import json
import sys

try:
    import pypdfium2
except ImportError:
    sys.exit("Install pypdfium2 in the active Python environment to use --pdfium.")


def extract(pdf, regions):
    output = [None] * len(regions)
    pages = {}
    for i, item in enumerate(regions):
        pages.setdefault(item["page"], []).append((i, item))
    for page_number, items in pages.items():
        page = pdf[page_number - 1]
        text = page.get_textpage()
        try:
            height = page.get_height()
            for i, item in items:
                output[i] = text.get_text_bounded(
                    item["x"], height - item["y"] - item["height"],
                    item["x"] + item["width"], height - item["y"],
                )
        finally:
            text.close()
            page.close()
    return output


with pypdfium2.PdfDocument(sys.argv[1]) as document:
    json.dump(extract(document, json.load(sys.stdin)), sys.stdout)
