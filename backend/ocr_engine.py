"""
OCR Engine Module
ใช้ EasyOCR ดึงข้อความและ Bounding Box จากรูปภาพการ์ตูน
"""

import easyocr
import numpy as np
from dataclasses import dataclass
from typing import List, Optional
import logging

logger = logging.getLogger(__name__)


@dataclass
class TextRegion:
    """ข้อมูลของแต่ละ text region ที่ตรวจพบ"""
    bbox: List[List[int]]        # [[x1,y1],[x2,y1],[x2,y2],[x1,y2]]
    text: str                    # ข้อความที่อ่านได้
    confidence: float            # ความมั่นใจ (0-1)
    rect: tuple                  # (x, y, w, h) — computed rect

    @property
    def x(self): return self.rect[0]
    @property
    def y(self): return self.rect[1]
    @property
    def w(self): return self.rect[2]
    @property
    def h(self): return self.rect[3]


# Singleton reader — โหลดโมเดลครั้งเดียว
_reader: Optional[easyocr.Reader] = None


def get_reader() -> easyocr.Reader:
    global _reader
    if _reader is None:
        logger.info("Initializing EasyOCR reader (first run may take a moment)...")
        _reader = easyocr.Reader(
            ['en'],
            gpu=False,
            verbose=False,
        )
        logger.info("EasyOCR reader ready.")
    return _reader


def detect_text(
    image: np.ndarray,
    confidence_threshold: float = 0.25,
    min_text_length: int = 1
) -> List[TextRegion]:
    """
    ตรวจจับข้อความในรูปภาพ

    Args:
        image: NumPy array (RGB)
        confidence_threshold: ตัดข้อความที่ความมั่นใจต่ำกว่านี้ออก
        min_text_length: ความยาวขั้นต่ำของข้อความที่จะรับ

    Returns:
        List of TextRegion objects
    """
    reader = get_reader()

    # EasyOCR ต้องการ RGB
    if len(image.shape) == 3 and image.shape[2] == 3:
        rgb_image = image  # assume RGB from PIL/frontend

    results = reader.readtext(
        rgb_image,
        paragraph=False,           # อ่านทีละ text block
        batch_size=8,
        width_ths=0.7,             # รวม text block แนวนอนที่อยู่ใกล้กัน
        height_ths=0.5,
        link_threshold=0.4,
        decoder='beamsearch',      # ความแม่นยำสูงกว่า greedy
        beamWidth=5,
        contrast_ths=0.05,         # ลดเพื่อจับตัวอักษรขาวบนดำหรือดำบนขาวได้ดีขึ้น
        adjust_contrast=0.5,
    )

    regions = []
    for (bbox, text, confidence) in results:
        text = text.strip()

        # Filter
        if confidence < confidence_threshold:
            continue
        if len(text) < min_text_length:
            continue
        if not any(c.isalpha() for c in text):
            continue  # ข้ามถ้าไม่มีตัวอักษรเลย

        # คำนวณ bounding rect จาก polygon bbox
        xs = [p[0] for p in bbox]
        ys = [p[1] for p in bbox]
        x, y = int(min(xs)), int(min(ys))
        w = int(max(xs) - x)
        h = int(max(ys) - y)

        # กรอง region ที่เล็กเกินไป (น้อยกว่า 5x5 px)
        if w < 5 or h < 5:
            continue

        regions.append(TextRegion(
            bbox=[[int(p[0]), int(p[1])] for p in bbox],
            text=text,
            confidence=float(confidence),
            rect=(x, y, w, h)
        ))

    logger.info(f"Detected {len(regions)} text regions (threshold={confidence_threshold})")
    return regions


def merge_nearby_regions(regions: List[TextRegion], gap_threshold: int = 8) -> List[TextRegion]:
    """
    รวม TextRegion ที่อยู่ใกล้กันมากๆ เข้าด้วยกัน
    (ช่วยกรณีที่ EasyOCR แยกประโยคเดียวออกเป็นหลายชิ้น)

    รองรับทั้ง horizontal (manga/manhwa) และ vertical merging
    """
    if not regions:
        return regions

    # เรียงตาม y แล้ว x
    sorted_regions = sorted(regions, key=lambda r: (r.y, r.x))
    merged = [sorted_regions[0]]

    for current in sorted_regions[1:]:
        last = merged[-1]

        # ── Horizontal merge: บรรทัดเดียวกัน ──
        vertical_overlap = (
            abs(current.y - last.y) < max(last.h, current.h) * 0.6
        )
        horizontal_close = current.x <= (last.x + last.w + gap_threshold)

        # ── Vertical merge: speech bubble แนวตั้ง ──
        # ตรวจว่า block ด้านล่างทับซ้อนแนวนอนกับ block ก่อนหน้า
        horizontal_overlap = (
            current.x < last.x + last.w and
            current.x + current.w > last.x
        )
        vertical_close = current.y <= (last.y + last.h + gap_threshold * 2)

        should_merge_h = vertical_overlap and horizontal_close
        should_merge_v = horizontal_overlap and vertical_close and not should_merge_h

        if should_merge_h or should_merge_v:
            # Merge: ขยาย bbox ของ last
            new_x = min(last.x, current.x)
            new_y = min(last.y, current.y)
            new_w = max(last.x + last.w, current.x + current.w) - new_x
            new_h = max(last.y + last.h, current.y + current.h) - new_y

            sep = ' ' if should_merge_h else ' '
            merged[-1] = TextRegion(
                bbox=[[new_x, new_y], [new_x+new_w, new_y],
                      [new_x+new_w, new_y+new_h], [new_x, new_y+new_h]],
                text=last.text + sep + current.text,
                confidence=min(last.confidence, current.confidence),
                rect=(new_x, new_y, new_w, new_h)
            )
        else:
            merged.append(current)

    logger.info(f"After merging: {len(merged)} regions (from {len(regions)})")
    return merged
