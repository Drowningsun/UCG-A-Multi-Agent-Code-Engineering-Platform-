# Base Agent Module - Shared utilities for all agents
import os
import sys
import requests
import json
import time

# Add parent directory to path for imports
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from config import settings, key_pool

# API Configuration from settings
GROQ_BASE_URL = "https://api.groq.com/openai/v1/chat/completions"
MODEL = settings.GROQ_MODEL

# Keep as a simple string for any legacy imports; agents should use key_pool.get_key()
GROQ_API_KEY = key_pool.get_key()

MAX_RETRIES = 5  # Number of retry attempts across pooled keys / fallback models


def get_candidate_models(preferred_model=None):
    """Return deduplicated ordered list of Groq models to try."""
    candidates = []
    for m in [preferred_model or settings.GROQ_MODEL, *settings.GROQ_FALLBACK_MODELS]:
        if m and m not in candidates:
            candidates.append(m)
    return candidates


def is_model_unavailable_error(status_code, response_text):
    """Detect Groq model-not-found / decommissioned errors."""
    if status_code not in (400, 404):
        return False
    lower = (response_text or "").lower()
    return (
        "model_not_found" in lower
        or "model_decommissioned" in lower
        or "does not exist" in lower
        or "decommissioned" in lower
    )


def call_groq_api(api_key, system_prompt, user_prompt, max_tokens=2000, model=None):
    """Helper function to call Groq API with automatic key rotation and model fallback."""
    using_pool = not (api_key and len(api_key) > 10 and ',' not in api_key)
    key = key_pool.get_key() if using_pool else api_key

    if not settings.is_valid_key(key):
        print(f"⚠️ Invalid or missing API key (length: {len(key) if key else 0})")
        return None

    models = get_candidate_models(model)
    model_idx = 0

    for attempt in range(MAX_RETRIES):
        current_model = models[min(model_idx, len(models) - 1)]
        try:
            print(f"🔄 Calling Groq API with model {current_model} (key ...{key[-8:]}, attempt {attempt + 1}/{MAX_RETRIES})...")
            payload = {
                "model": current_model,
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt}
                ],
                "temperature": 0.3,
                "max_tokens": max_tokens,
                "reasoning_effort": "low",
            }
            response = requests.post(
                GROQ_BASE_URL,
                headers={
                    "Authorization": f"Bearer {key}",
                    "Content-Type": "application/json"
                },
                json=payload,
                timeout=90
            )

            if response.status_code == 200:
                data = response.json()
                content = data['choices'][0]['message'].get('content') or ''
                if content.strip():
                    print(f"✅ API call successful ({current_model}, key ...{key[-8:]}), received {len(content)} chars")
                    return content
                print(f"⚠️ Empty content returned by {current_model}, retrying...")
                continue
            elif is_model_unavailable_error(response.status_code, response.text):
                print(f"⚠️ Model {current_model} unavailable ({response.status_code}): {response.text[:200]}")
                if model_idx + 1 < len(models):
                    model_idx += 1
                    print(f"↪️ Falling back to model {models[model_idx]}...")
                    continue
                return None
            elif response.status_code == 429:
                if using_pool:
                    key_pool.mark_rate_limited(key)
                    key = key_pool.get_key()
                wait_time = min(2 ** attempt, 5)
                print(f"⏳ Rate limited. Rotating to key ...{key[-8:]}, waiting {wait_time}s...")
                time.sleep(wait_time)
                continue
            elif response.status_code in (401, 403):
                print(f"❌ Auth error ({response.status_code}) on key ...{key[-8:]}: {response.text[:200]}")
                if using_pool:
                    key_pool.mark_rate_limited(key)
                    key = key_pool.get_key()
                    continue
                return None
            else:
                print(f"❌ API Error: {response.status_code} - {response.text[:200]}")
                return None
        except requests.exceptions.Timeout:
            print(f"❌ API Timeout after 90 seconds ({current_model}, key ...{key[-8:]})")
            if using_pool:
                key = key_pool.get_key()
                continue
            return None
        except Exception as e:
            print(f"❌ API Error: {e}")
            return None

    print(f"❌ All {MAX_RETRIES} retry attempts exhausted")
    return None


class BaseAgent:
    """Base class for all AI agents"""

    def __init__(self, api_key=None):
        if api_key and len(api_key) > 10 and ',' not in api_key:
            self.custom_api_key = api_key
            self.api_key = api_key
        else:
            self.custom_api_key = None
            self.api_key = key_pool.get_key()
        self.name = "Base Agent"
        self.description = "Base agent class"
        print(f"🤖 {self.__class__.__name__} initialized with key ...{self.api_key[-8:] if self.api_key else 'NONE'}")

    def call_api(self, system_prompt, user_prompt, max_tokens=2000):
        """Call the Groq API with given prompts — rotates pool keys on every call unless custom key provided."""
        return call_groq_api(self.custom_api_key, system_prompt, user_prompt, max_tokens)

    def parse_json_response(self, result):
        """Parse JSON from API response with robust error handling"""
        if result:
            try:
                json_start = result.find('{')
                json_end = result.rfind('}') + 1
                if json_start != -1 and json_end > json_start:
                    json_str = result[json_start:json_end]
                    parsed = json.loads(json_str)
                    print(f"✅ Successfully parsed JSON response")
                    return parsed
            except json.JSONDecodeError as e:
                print(f"⚠️ JSON parse error: {e}")
                try:
                    clean = result.replace('```json', '').replace('```python', '').replace('```', '')
                    json_start = clean.find('{')
                    json_end = clean.rfind('}') + 1
                    if json_start != -1 and json_end > json_start:
                        json_str = clean[json_start:json_end]
                        return json.loads(json_str)
                except:
                    pass

                try:
                    json_str = result[result.find('{'):result.rfind('}')+1]
                    import re
                    json_str = re.sub(r',\s*"report"\s*:\s*"[^"]*(?:\\.[^"]*)*"', '', json_str)
                    json_str = re.sub(r'"report"\s*:\s*"[^"]*(?:\\.[^"]*)*"\s*,?', '', json_str)
                    return json.loads(json_str)
                except:
                    pass

                try:
                    import re
                    extracted = {}
                    status_match = re.search(r'"status"\s*:\s*"([^"]+)"', result)
                    if status_match:
                        extracted['status'] = status_match.group(1)

                    code_match = re.search(r'"fixed_code"\s*:\s*"((?:[^"\\]|\\.)*)"', result, re.DOTALL)
                    if code_match:
                        extracted['fixed_code'] = code_match.group(1).encode().decode('unicode_escape')

                    fixes_match = re.search(r'"fixes_applied"\s*:\s*\[(.*?)\]', result, re.DOTALL)
                    if fixes_match:
                        fixes_str = fixes_match.group(1)
                        fixes = re.findall(r'"([^"]+)"', fixes_str)
                        extracted['fixes_applied'] = fixes

                    issues_match = re.search(r'"issues"\s*:\s*\[(.*?)\]', result, re.DOTALL)
                    if issues_match:
                        issues_str = issues_match.group(1)
                        issues = re.findall(r'"([^"]+)"', issues_str)
                        extracted['issues'] = issues

                    if extracted.get('status') or extracted.get('fixed_code'):
                        print(f"✅ Extracted partial JSON using regex")
                        return extracted
                except Exception as e2:
                    print(f"⚠️ Regex extraction failed: {e2}")
                    pass
        return None
