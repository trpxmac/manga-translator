"""
Pipeline Module
Orchestrator: รับรูปภาพ → OCR → แปล → Image Processing → คืนรูปผลลัพธ์
"""

import io
import logging
import numpy as np
from PIL import Image
from typing import Optional
from dataclasses import dataclass, field
from typing import List

from ocr_engine import detect_text, merge_nearby_regions, TextRegion
from translator import translate_batch
from image_processor import inpaint_regions, typeset_regions

logger = logging.getLogger(__name__)


@dataclass
class TranslationResult:
    """ผลลัพธ์การแปล"""
    success: bool
    image_bytes: Optional[bytes] = None
    regions_count: int = 0
    source_texts: List[str] = field(default_factory=list)
    translated_texts: List[str] = field(default_factory=list)
    error_message: Optional[str] = None
    warning_message: Optional[str] = None  # เตือนเมื่อแปลไม่สำเร็จแต่ได้รูป inpaint
    translation_success: bool = True        # False เมื่อ translation fallback ไป original


def process_image(
    image_bytes: bytes,
    api_key: str,
    confidence_threshold: float = 0.3,
    model: Optional[str] = None,
) -> TranslationResult:
    """
    Pipeline หลัก: แปลรูปการ์ตูน 1 หน้า

    Args:
        image_bytes: รูปภาพ (jpg/png/webp)
        api_key: Gemini API key
        confidence_threshold: ความมั่นใจขั้นต่ำสำหรับ OCR
        model: Gemini model ที่จะใช้ (ถ้าไม่ระบุใช้ default chain)

    Returns:
        TranslationResult object
    """
    try:
        # ── Step 1: Load Image ──────────────────────────────────────────
        logger.info("Loading image...")
        pil_image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
        np_image = np.array(pil_image)  # RGB numpy array
        logger.info(f"Image size: {pil_image.width}x{pil_image.height}")

        # ── Step 2: OCR ─────────────────────────────────────────────────
        logger.info("Running OCR...")
        regions: List[TextRegion] = detect_text(
            np_image,
            confidence_threshold=confidence_threshold
        )

        if not regions:
            logger.info("No text detected in image.")
            output_bytes = _image_to_bytes(pil_image)
            return TranslationResult(
                success=True,
                image_bytes=output_bytes,
                regions_count=0,
                source_texts=[],
                translated_texts=[],
                warning_message="ไม่พบข้อความในรูป",
            )

        # รวม regions ที่ใกล้กัน
        regions = merge_nearby_regions(regions)
        source_texts = [r.text for r in regions]
        logger.info(f"Found {len(regions)} text regions after merging.")

        # ── Step 3: Translate ───────────────────────────────────────────
        logger.info(f"Translating {len(source_texts)} text regions via Gemini API...")
        translated_texts = translate_batch(
            source_texts, api_key=api_key, model=model
        )

        # ── ตรวจสอบว่าแปลสำเร็จจริงหรือไม่ ──
        # ถ้า translated_texts เหมือน source_texts ทุกตัว → translation failed
        translation_failed = (translated_texts == source_texts)
        warning_msg = None
        if translation_failed:
            logger.warning(
                "Translation returned original texts — API may have failed. "
                "Inpainting will still run but text remains in English."
            )
            warning_msg = (
                "⚠️ แปลภาษาไม่สำเร็จ (Gemini API อาจ quota หมดหรือมีปัญหา) "
                "— รูปถูก inpaint แล้ว แต่ข้อความยังเป็นภาษาอังกฤษ"
            )

        # ── Step 4: Inpaint (ลบข้อความเดิม) ────────────────────────────
        logger.info("Inpainting original text...")
        inpainted = inpaint_regions(np_image, regions)

        # ── Step 5: Typeset (ใส่ข้อความ) ───────────────────────────────
        logger.info("Typesetting translated text...")
        final_image = typeset_regions(inpainted, regions, translated_texts)

        # ── Step 6: Encode output ───────────────────────────────────────
        output_pil = Image.fromarray(final_image)
        output_bytes = _image_to_bytes(output_pil, format="PNG")

        logger.info("Pipeline completed successfully!")
        return TranslationResult(
            success=True,
            image_bytes=output_bytes,
            regions_count=len(regions),
            source_texts=source_texts,
            translated_texts=translated_texts,
            warning_message=warning_msg,
            translation_success=not translation_failed,
        )

    except Exception as e:
        logger.error(f"Pipeline error: {e}", exc_info=True)
        return TranslationResult(
            success=False,
            error_message=str(e),
        )


def _image_to_bytes(image: Image.Image, format: str = "PNG") -> bytes:
    """แปลง PIL Image เป็น bytes"""
    buf = io.BytesIO()
    image.save(buf, format=format, optimize=True)
    buf.seek(0)
    return buf.read()
