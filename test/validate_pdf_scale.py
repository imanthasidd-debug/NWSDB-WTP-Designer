# True-scale check of an exported A3 drawing pack (PDF from the desktop program, printToPDF):
#   every page is A3 landscape (420 x 297 mm; Chromium rounds the page to whole points, +0.2 mm) and carries the
#   100 mm calibration bar at exactly 100 mm.
#   python3 test/validate_pdf_scale.py <A3-drawings.pdf>      (needs: pip install pdfplumber)
import logging
import sys
import pdfplumber

logging.getLogger('pdfminer').setLevel(logging.ERROR)

MM = 72 / 25.4  # PDF points per millimetre
bad = 0
with pdfplumber.open(sys.argv[1]) as pdf:
    for i, page in enumerate(pdf.pages, 1):
        w, h = page.width / MM, page.height / MM
        if abs(w - 420) > 0.5 or abs(h - 297) > 0.5:
            bad += 1
            print(f'page {i}: {w:.1f} x {h:.1f} mm (not A3 landscape)')
            continue
        # the calibration bar: a horizontal line 100 mm long in the legend band (x from 300 mm, 1.2 mm above the band)
        segs = [l for l in page.lines + page.edges if abs(l['top'] - l['bottom']) < 0.2]
        cal = [l for l in segs if abs((l['x1'] - l['x0']) / MM - 100) < 0.3 and abs(l['x0'] / MM - 300) < 1]
        if not cal:
            bad += 1
            print(f'page {i}: calibration bar not found')
            continue
        L = (cal[0]['x1'] - cal[0]['x0']) / MM
        if abs(L - 100) > 0.1:
            bad += 1
            print(f'page {i}: calibration bar {L:.2f} mm')
    print(f'{len(pdf.pages)} pages: A3 {w:.2f} x {h:.2f} mm, calibration bar {L:.2f} mm; failures: {bad}')
sys.exit(1 if bad else 0)
