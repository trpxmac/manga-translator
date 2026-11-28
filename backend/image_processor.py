"""
Image Processor Module
ลบข้อความเดิมออกจากรูป (Inpainting) และวาดข้อความไทยลงไปแทน (Typesetting)
"""

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from pathlib import Path
from typing import List, Tuple, Optional
import logging

logger = logging.getLogger(__name__)

FONTS_DIR = Path(__file__).parent / "fonts"
THAI_FONT_PATH = FONTS_DIR / "NotoSansThai-Bold.ttf"
FALLBACK_FONT_PATH = FONTS_DIR / "NotoSansThai-Regular.ttf"


def get_thai_font(size: int) -> ImageFont.FreeTypeFont:
    """โหลดฟอนต์ไทย"""
    for font_path in [THAI_FONT_PATH, FALLBACK_FONT_PATH]:
        if font_path.exists():
            try:
                return ImageFont.truetype(str(font_path), size)
            except Exception:
                pass
    logger.warning("Thai font not found! Text may not render correctly.")
    return ImageFont.load_default()


def detect_background_color(
    image: np.ndarray,
    x: int, y: int, w: int, h: int,
    padding: int = 5
) -> Tuple[int, int, int]:
    """
    ตรวจจับสีพื้นหลังของ text region
    โดยดูจากขอบนอก bounding box
    """
    height, width = image.shape[:2]
    samples = []

    # ขอบบน
    y1 = max(0, y - padding)
    if y1 < y:
        row = image[y1, max(0, x):min(width, x + w)]
        if len(row) > 0:
            samples.extend(row.tolist())

    # ขอบล่าง
    y2 = min(height - 1, y + h + padding)
    if y2 > y + h:
        row = image[y2, max(0, x):min(width, x + w)]
        if len(row) > 0:
            samples.extend(row.tolist())

    # ขอบซ้าย
    x1 = max(0, x - padding)
    if x1 < x:
        col = image[max(0, y):min(height, y + h), x1]
        if len(col) > 0:
            samples.extend(col.tolist())

    # ขอบขวา
    x2 = min(width - 1, x + w + padding)
    if x2 > x + w:
        col = image[max(0, y):min(height, y + h), x2]
        if len(col) > 0:
            samples.extend(col.tolist())

    if not samples:
        return (255, 255, 255)  # default white

    arr = np.array(samples)
    median = np.median(arr, axis=0).astype(int)
    return tuple(median[:3]) if len(median) >= 3 else (255, 255, 255)


def get_contrast_color(bg_color: Tuple[int, int, int]) -> Tuple[int, int, int]:
    """เลือกสีตัวอักษร (ดำ/ขาว) ตาม contrast กับพื้นหลัง"""
    r, g, b = bg_color
    luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
    return (0, 0, 0) if luminance > 0.5 else (255, 255, 255)


def inpaint_regions(
    image: np.ndarray,
    regions,
    padding: int = 5,
) -> np.ndarray:
    """
    ลบข้อความเดิมออกโดย inpainting คุณภาพสูง

    Strategy:
    - สร้าง mask รวมจากทุก region แล้ว inpaint ครั้งเดียว
    - ใช้ INPAINT_TELEA (เร็วและให้ผลดีกับ manga ขาวดำ)
    - dilate mask เพื่อให้ครอบคลุมขอบตัวอักษร
    """
    result = image.copy()
    height, width = result.shape[:2]

    # สร้าง mask รวมสำหรับทุก region
    combined_mask = np.zeros((height, width), dtype=np.uint8)

    for region in regions:
        x, y, w, h = region.rect
        x1 = max(0, x - padding)
        y1 = max(0, y - padding)
        x2 = min(width, x + w + padding)
        y2 = min(height, y + h + padding)

        roi = result[y1:y2, x1:x2]
        if roi.size == 0:
            continue

        gray_roi = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY) if len(roi.shape) == 3 else roi.copy()

        # ตรวจสอบสีพื้นหลัง
        bg_color = detect_background_color(result, x, y, w, h)
        r, g, b = bg_color
        brightness = (r + g + b) / 3

        # สร้าง mask ตัวอักษร — เลือก threshold ตามสีพื้นหลัง
        if brightness > 140:
            # พื้นสว่าง: ตัวหนังสือมืด
            _, text_mask = cv2.threshold(gray_roi, 190, 255, cv2.THRESH_BINARY_INV)
        else:
            # พื้นมืด: ตัวหนังสือสว่าง
            _, text_mask = cv2.threshold(gray_roi, 65, 255, cv2.THRESH_BINARY)

        # Dilate mask มากขึ้นเพื่อให้ครอบคลุมขอบตัวอักษรที่เบลอ
        kernel = np.ones((5, 5), np.uint8)
        text_mask = cv2.dilate(text_mask, kernel, iterations=2)

        combined_mask[y1:y2, x1:x2] = cv2.bitwise_or(
            combined_mask[y1:y2, x1:x2], text_mask
        )

    # Inpaint ครั้งเดียวด้วย mask รวม — ลดผลกระทบ artifact ที่ขอบ
    if combined_mask.any():
        result = cv2.inpaint(result, combined_mask, inpaintRadius=5, flags=cv2.INPAINT_TELEA)

    return result


def _wrap_text_for_thai(
    text: str,
    font: ImageFont.FreeTypeFont,
    max_width: int,
) -> List[str]:
    """
    ตัดบรรทัดข้อความสำหรับภาษาไทย (character-level wrapping)

    ภาษาไทยไม่มี space ระหว่างคำ ดังนั้นต้องวัดทีละตัวอักษร
    """
    if not text:
        return [""]

    lines = []
    current_line = ""
    for char in text:
        test_line = current_line + char
        bbox = font.getbbox(test_line)
        line_w = bbox[2] - bbox[0]
        if line_w <= max_width:
            current_line = test_line
        else:
            if current_line:
                lines.append(current_line.strip())
            current_line = char.lstrip()
    if current_line:
        lines.append(current_line.strip())
    if not lines:
        lines = [text]
    return lines


def fit_text_in_box(
    text: str,
    max_width: int,
    max_height: int,
    min_size: int = 7,
    max_size: int = 36,
    line_spacing: float = 1.25,
) -> Tuple[ImageFont.FreeTypeFont, List[str], int, int]:
    """
    หาขนาดฟอนต์และการตัดบรรทัดที่พอดีกับ bounding box
    Returns: (font, lines, total_width, total_height)
    """
    for size in range(max_size, min_size - 1, -1):
        font = get_thai_font(size)
        lines = _wrap_text_for_thai(text, font, max_width)

        line_h = int(size * line_spacing)
        total_h = line_h * len(lines)
        max_w = max(
            (font.getbbox(l)[2] - font.getbbox(l)[0]) for l in lines
        ) if lines else 0

        if total_h <= max_height:
            return font, lines, max_w, total_h

    # ถ้าหาไม่ได้ ใช้ขนาดเล็กสุด
    font = get_thai_font(min_size)
    lines = _wrap_text_for_thai(text, font, max_width)
    return font, lines, max_width, min_size


def _fill_bubble_background(
    draw: ImageDraw.ImageDraw,
    x: int, y: int, w: int, h: int,
    bg_color: Tuple[int, int, int],
    padding: int = 3,
) -> None:
    """
    วาด rectangle ทับพื้นที่ก่อนใส่ข้อความ
    เพื่อให้พื้นหลังสะอาดหลัง inpainting อาจไม่สมบูรณ์
    """
    rect_x1 = max(0, x - padding)
    rect_y1 = max(0, y - padding)
    rect_x2 = x + w + padding
    rect_y2 = y + h + padding
    draw.rectangle([rect_x1, rect_y1, rect_x2, rect_y2], fill=bg_color)


def typeset_regions(
    image: np.ndarray,
    regions,
    translations: List[str],
    padding: int = 5,
) -> np.ndarray:
    """
    วาดข้อความภาษาไทยลงบนรูป

    Args:
        image: NumPy array (RGB)
        regions: list of TextRegion
        translations: รายการข้อความไทย (ลำดับตรงกับ regions)
        padding: padding รอบข้อความ (px)

    Returns:
        รูปที่มีข้อความไทยแล้ว
    """
    pil_image = Image.fromarray(image)
    draw = ImageDraw.Draw(pil_image)

    for region, thai_text in zip(regions, translations):
        if not thai_text or not thai_text.strip():
            continue

        x, y, w, h = region.rect

        # ดูสีพื้นหลัง
        img_arr = np.array(pil_image)
        bg_color = detect_background_color(img_arr, x, y, w, h)
        text_color = get_contrast_color(bg_color)

        # วาด clean background ก่อนใส่ text
        _fill_bubble_background(draw, x, y, w, h, bg_color, padding=2)

        # หาขนาดฟอนต์และตัดบรรทัด
        available_w = max(w - padding * 2, 16)
        available_h = max(h - padding * 2, 10)

        font, lines, text_w, text_h = fit_text_in_box(
            thai_text,
            max_width=available_w,
            max_height=available_h,
        )

        if not lines:
            continue

        # คำนวณตำแหน่ง (center vertical + horizontal)
        font_size = font.size if hasattr(font, 'size') else 10
        line_h = int(font_size * 1.25)
        total_text_h = line_h * len(lines)
        start_y = y + max(0, (h - total_text_h) // 2)

        outline_color = (255, 255, 255) if text_color == (0, 0, 0) else (0, 0, 0)
        outline_offsets = [(-2,-2),(-2,0),(-2,2),(0,-2),(0,2),(2,-2),(2,0),(2,2),(-1,-1),(-1,1),(1,-1),(1,1)]

        for i, line in enumerate(lines):
            if not line.strip():
                continue
            bbox = font.getbbox(line)
            line_w = bbox[2] - bbox[0]
            draw_x = x + (w - line_w) // 2  # center horizontal
            draw_y = start_y + i * line_h

            # Draw thick outline for readability
            for dx, dy in outline_offsets:
                draw.text((draw_x + dx, draw_y + dy), line, font=font, fill=outline_color)

            # Draw main text
            draw.text((draw_x, draw_y), line, font=font, fill=text_color)

    return np.array(pil_image)
