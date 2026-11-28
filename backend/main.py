"""
FastAPI Backend — Manga Translator
"""

import base64
import logging
import os
import sys
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

# Setup logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

# Paths
BASE_DIR = Path(__file__).parent
FRONTEND_DIR = BASE_DIR.parent / "frontend"

app = FastAPI(
    title="Manga Translator API",
    description="แปลการ์ตูน Manga/Manhwa/Manhua ภาษาอังกฤษ → ไทย",
    version="1.1.0",
)

# CORS — อนุญาตทุก origin สำหรับ local development
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# ─── API Routes ───────────────────────────────────────────────────────────────

@app.get("/api/health")
async def health_check():
    return {"status": "ok", "message": "Manga Translator API is running"}


@app.get("/api/models")
async def list_models():
    """รายการ Gemini models ที่รองรับ"""
    from translator import MODEL_CHAIN
    return {
        "models": MODEL_CHAIN,
        "default": MODEL_CHAIN[0],
    }


@app.post("/api/translate")
async def translate_image(
    file: UploadFile = File(..., description="รูปภาพการ์ตูน (jpg/png/webp)"),
    api_key: str = Form(..., description="Gemini API Key"),
    confidence: float = Form(0.35, description="OCR confidence threshold (0-1)"),
    model: str = Form("", description="Gemini model ที่จะใช้ (ถ้าว่างใช้ default)"),
):
    """
    รับรูปภาพการ์ตูน 1 หน้า → แปลและคืนรูปที่แปลแล้ว
    """
    # Validate file type
    allowed_types = {"image/jpeg", "image/png", "image/webp", "image/jpg"}
    content_type = file.content_type or ""
    if content_type not in allowed_types:
        # Fallback: check extension
        ext = Path(file.filename or "").suffix.lower()
        if ext not in {".jpg", ".jpeg", ".png", ".webp"}:
            raise HTTPException(
                status_code=400,
                detail=f"ประเภทไฟล์ไม่รองรับ: {content_type}. รองรับเฉพาะ JPG, PNG, WEBP"
            )

    if not api_key or len(api_key.strip()) < 10:
        raise HTTPException(status_code=400, detail="กรุณาระบุ Gemini API Key ที่ถูกต้อง")

    # Read file
    image_bytes = await file.read()
    if len(image_bytes) > 20 * 1024 * 1024:  # 20MB limit
        raise HTTPException(status_code=413, detail="ไฟล์ใหญ่เกินไป (สูงสุด 20MB)")

    logger.info(f"Processing image: {file.filename} ({len(image_bytes)//1024}KB)")

    # Import pipeline here to avoid slow startup
    from pipeline import process_image

    result = process_image(
        image_bytes=image_bytes,
        api_key=api_key.strip(),
        confidence_threshold=confidence,
        model=model.strip() if model.strip() else None,
    )

    if not result.success:
        raise HTTPException(status_code=500, detail=result.error_message)

    # Encode image as base64 for JSON response
    image_b64 = base64.b64encode(result.image_bytes).decode("utf-8")

    return JSONResponse({
        "success": True,
        "image_base64": image_b64,
        "image_format": "png",
        "regions_count": result.regions_count,
        "translation_success": result.translation_success,
        "warning": result.warning_message,
        "translations": [
            {"original": src, "thai": th}
            for src, th in zip(result.source_texts, result.translated_texts)
        ],
    })


@app.post("/api/translate-batch")
async def translate_batch_images(
    files: list[UploadFile] = File(...),
    api_key: str = Form(...),
    confidence: float = Form(0.35),
    model: str = Form(""),
):
    """
    แปลรูปภาพหลายรูปพร้อมกัน (สูงสุด 20 รูป)
    """
    if len(files) > 20:
        raise HTTPException(status_code=400, detail="อัปโหลดได้สูงสุด 20 รูปต่อครั้ง")

    from pipeline import process_image

    results = []
    for i, file in enumerate(files):
        logger.info(f"Processing batch image {i+1}/{len(files)}: {file.filename}")
        image_bytes = await file.read()

        result = process_image(
            image_bytes=image_bytes,
            api_key=api_key.strip(),
            confidence_threshold=confidence,
            model=model.strip() if model.strip() else None,
        )

        if result.success:
            image_b64 = base64.b64encode(result.image_bytes).decode("utf-8")
            results.append({
                "filename": file.filename,
                "success": True,
                "image_base64": image_b64,
                "regions_count": result.regions_count,
                "translation_success": result.translation_success,
                "warning": result.warning_message,
                "translations": [
                    {"original": src, "thai": th}
                    for src, th in zip(result.source_texts, result.translated_texts)
                ],
            })
        else:
            results.append({
                "filename": file.filename,
                "success": False,
                "error": result.error_message,
            })

    return JSONResponse({"results": results})


# ─── Serve Frontend ───────────────────────────────────────────────────────────

if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
else:
    @app.get("/")
    async def root():
        return {"message": "Frontend not found. Place frontend files in ../frontend/"}


# ─── Entry Point ──────────────────────────────────────────────────────────────

if __name__ == "__main__":
    import uvicorn
    print("\nManga Translator Starting...")
    print(f"Frontend: {FRONTEND_DIR}")
    print("Open http://localhost:8000 in your browser\n")
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=8000,
        reload=True,
        reload_dirs=[str(BASE_DIR)],
    )
