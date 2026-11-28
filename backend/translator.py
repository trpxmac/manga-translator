"""
Translator Module
ใช้ Gemini API แปลข้อความภาษาอังกฤษจากการ์ตูนเป็นภาษาไทย
รองรับ model fallback chain และ smart retry ที่อ่าน retryDelay จาก API
"""

import json
import time
import logging
import re
import urllib.request
import urllib.error
from typing import List, Optional

logger = logging.getLogger(__name__)

# Model fallback chain — ลองตามลำดับเมื่อ 429
MODEL_CHAIN = [
    "gemini-2.5-flash-lite",   # ฟรี, เร็ว, เหมาะกับงานแปล
    "gemini-2.5-flash",        # fallback ถ้า lite ติด quota
    "gemini-2.0-flash",        # fallback สุดท้าย
]

_global_api_key: Optional[str] = None


def init_gemini(api_key: str):
    """เก็บ API key ไว้ใช้เรียกผ่าน HTTP"""
    global _global_api_key
    _global_api_key = api_key
    logger.info("Gemini API key initialized for direct HTTP usage.")


TRANSLATION_PROMPT = """You are a professional manga/manhwa/manhua translator specializing in Thai localization.
Translate the given English comic text into natural, colloquial Thai.

Critical Rules:
- CONCISE: Thai translation must be SHORT — ideally same length or shorter than English original (to fit speech bubbles)
- NATURAL: Use casual Thai speech (ภาษาพูด) — avoid formal/textbook Thai
- PERSONALITY: Preserve tone — intense lines stay intense, funny lines stay funny
- SFX/ONOMATOPOEIA (BOOM, CRASH, HA HA, etc.): transliterate to Thai phonetics (โบม, แคร็ก, ฮ่าๆ) or keep original if it sounds better
- SHORT EXCLAMATIONS: "No!" → "ไม่!", "What?!" → "อะไรนะ!?", "Impossible!" → "เป็นไปไม่ได้!"
- NAMES/TITLES: Keep proper nouns (character names, place names) in romanized form
- Return ONLY a valid JSON array of translated strings, in the EXACT same order as input
- Do NOT add explanation or extra text outside the JSON array
- NEVER leave a translation empty — always provide something

Input texts (JSON array):
{texts_json}

Output (JSON array of Thai translations only):"""


def _parse_retry_delay(err_body: str, default: float = 30.0) -> float:
    """
    อ่าน retryDelay จาก API error response
    ตัวอย่าง: "retryDelay": "35s" หรือ "Please retry in 35.5s"
    """
    # รูปแบบ JSON retryDelay field
    m = re.search(r'"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"', err_body)
    if m:
        return min(float(m.group(1)), 60.0)  # cap ที่ 60 วินาที

    # รูปแบบ "Please retry in X.Xs"
    m = re.search(r'retry in (\d+(?:\.\d+)?)s', err_body)
    if m:
        return min(float(m.group(1)), 60.0)

    return default


def _call_gemini(
    model: str,
    prompt: str,
    api_key: str,
    max_retries: int = 5,
) -> str:
    """
    เรียก Gemini API 1 model ด้วย smart retry
    คืน raw text response หรือ raise Exception
    """
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{model}:generateContent?key={api_key}"
    )
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.3,
            "maxOutputTokens": 2048,
        },
    }
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url, data=data, headers={"Content-Type": "application/json"}
    )

    for attempt in range(max_retries):
        try:
            with urllib.request.urlopen(req) as response:
                resp_body = response.read().decode("utf-8")
            resp_json = json.loads(resp_body)
            try:
                return resp_json["candidates"][0]["content"]["parts"][0]["text"].strip()
            except (KeyError, IndexError):
                raise ValueError(
                    f"Unexpected API response structure: {resp_body[:300]}"
                )

        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8")
            if e.code == 429 or ("Quota exceeded" in err_body or "quota" in err_body.lower()):
                delay = _parse_retry_delay(err_body)
                logger.warning(
                    f"[{model}] Quota exceeded/429 (attempt {attempt+1}/{max_retries}). "
                    f"Waiting {delay:.1f}s before retry..."
                )
                if attempt < max_retries - 1:
                    time.sleep(delay)
                else:
                    raise RuntimeError(
                        f"Model {model} quota exhausted after {max_retries} retries."
                    )
            else:
                logger.warning(
                    f"[{model}] HTTP {e.code} on attempt {attempt+1}/{max_retries}: "
                    f"{err_body[:200]}"
                )
                if attempt < max_retries - 1:
                    time.sleep(2.0 * (attempt + 1))
                else:
                    raise RuntimeError(
                        f"Model {model} HTTP {e.code} after {max_retries} retries."
                    )

        except Exception as e:
            logger.warning(
                f"[{model}] Error on attempt {attempt+1}/{max_retries}: {e}"
            )
            if attempt < max_retries - 1:
                time.sleep(2.0 * (attempt + 1))
            else:
                raise

    raise RuntimeError(f"Model {model} failed after {max_retries} retries.")


def translate_batch(
    texts: List[str],
    api_key: Optional[str] = None,
    model: Optional[str] = None,
) -> List[str]:
    """
    แปลข้อความหลายรายการพร้อมกันใน 1 API call
    ลอง model ใน chain จนกว่าจะสำเร็จ

    Args:
        texts: รายการข้อความที่จะแปล
        api_key: Gemini API key
        model: model หลักที่จะใช้ก่อน (ถ้าไม่ระบุใช้ MODEL_CHAIN[0])

    Returns:
        รายการข้อความแปลแล้ว (ลำดับตรงกับ input)
    """
    if not texts:
        return []

    if api_key:
        init_gemini(api_key)

    key_to_use = _global_api_key
    if not key_to_use:
        raise RuntimeError("Gemini API key not provided.")

    texts_json = json.dumps(texts, ensure_ascii=False)
    prompt = TRANSLATION_PROMPT.format(texts_json=texts_json)

    # สร้าง model chain: model ที่ผู้ใช้เลือก + fallbacks
    if model and model not in MODEL_CHAIN:
        chain = [model] + MODEL_CHAIN
    elif model:
        chain = [model] + [m for m in MODEL_CHAIN if m != model]
    else:
        chain = list(MODEL_CHAIN)

    last_error = None
    for current_model in chain:
        logger.info(f"Attempting translation with model: {current_model}")
        try:
            raw = _call_gemini(
                model=current_model,
                prompt=prompt,
                api_key=key_to_use,
            )
        except RuntimeError as e:
            last_error = e
            logger.warning(f"Model {current_model} failed: {e}. Trying next model...")
            continue

        # Parse JSON array from response
        json_match = re.search(r"\[.*\]", raw, re.DOTALL)
        if not json_match:
            logger.warning(
                f"[{current_model}] No JSON array in response: {raw[:200]}. "
                "Trying next model..."
            )
            last_error = ValueError("No JSON array in response")
            continue

        try:
            translations = json.loads(json_match.group())
        except json.JSONDecodeError as e:
            logger.warning(f"[{current_model}] JSON parse error: {e}. Trying next model...")
            last_error = e
            continue

        # Validate length
        if len(translations) != len(texts):
            logger.warning(
                f"[{current_model}] Count mismatch: got {len(translations)}, "
                f"expected {len(texts)}. Padding with originals."
            )
            while len(translations) < len(texts):
                translations.append(texts[len(translations)])
            translations = translations[: len(texts)]

        logger.info(
            f"Translated {len(texts)} regions successfully with {current_model}."
        )
        return translations

    # ทุก model ล้มเหลว
    logger.error(
        f"All models in chain failed. Last error: {last_error}. "
        "Returning original texts."
    )
    return texts  # คืน original เพื่อไม่ให้ crash


def translate_single(text: str, api_key: Optional[str] = None, model: Optional[str] = None) -> str:
    """แปลข้อความเดี่ยว (wrapper ของ translate_batch)"""
    results = translate_batch([text], api_key=api_key, model=model)
    return results[0] if results else text
