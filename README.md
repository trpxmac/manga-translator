# 🎌 Manga Translator

แปล Manga / Manhwa / Manhua จากภาษาอังกฤษเป็นภาษาไทยอัตโนมัติด้วย AI

## ✨ Features
- 🔍 **OCR อัตโนมัติ** — ตรวจจับและอ่านข้อความในบอลลูนคำพูด
- ✨ **Gemini AI** — แปลด้วยภาษาพูดแบบการ์ตูนเป็นธรรมชาติ
- 🎨 **Auto Inpaint & Typeset** — ลบคำเดิม ใส่ภาษาไทยกลับลงไป
- 📦 **Batch Upload** — อัปโหลดหลายรูปพร้อมกัน
- 🖱️ **Drag & Drop** — ลากวางไฟล์ได้เลย
- 🔄 **Before/After Slider** — เทียบรูปก่อน/หลังแปล

## 🚀 วิธีติดตั้งและรัน

### 1. ติดตั้ง Dependencies
```bash
cd backend
pip install -r requirements.txt
```

### 2. ดาวน์โหลดฟอนต์ไทย
ดาวน์โหลด **Noto Sans Thai** แล้วใส่ไว้ที่ `backend/fonts/`:
- [NotoSansThai-Bold.ttf](https://fonts.google.com/noto/specimen/Noto+Sans+Thai)

หรือรัน script นี้:
```bash
python download_font.py
```

### 3. รัน Backend
```bash
cd backend
python main.py
```

### 4. เปิด Browser
เปิด http://localhost:8000

### 5. ตั้งค่า API Key
- คลิก ⚙️ ที่มุมขวาบน
- ใส่ Gemini API Key (สร้างฟรีที่ [Google AI Studio](https://aistudio.google.com/apikey))

## 🛠️ Tech Stack
| Component | Technology |
|-----------|-----------|
| Backend   | Python, FastAPI, Uvicorn |
| OCR       | EasyOCR |
| Translation | Google Gemini API |
| Image Processing | OpenCV, Pillow |
| Frontend  | HTML, CSS (Glassmorphism), Vanilla JS |

## 📁 โครงสร้างโปรเจกต์
```
manga-translator/
├── backend/
│   ├── main.py           # FastAPI server
│   ├── ocr_engine.py     # EasyOCR wrapper
│   ├── translator.py     # Gemini translation
│   ├── image_processor.py # Inpainting + Typeset
│   ├── pipeline.py       # Orchestrator
│   ├── requirements.txt
│   └── fonts/
│       └── NotoSansThai-Bold.ttf
└── frontend/
    ├── index.html
    ├── style.css
    └── app.js
```

## ⚠️ หมายเหตุ
- ครั้งแรกที่รัน EasyOCR จะดาวน์โหลดโมเดล ~100MB อัตโนมัติ
- Gemini Free Tier: 15 RPM — เพียงพอสำหรับใช้งานส่วนตัว
- รองรับไฟล์ JPG, PNG, WEBP สูงสุด 20MB ต่อไฟล์
