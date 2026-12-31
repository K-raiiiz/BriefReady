import json
import logging
import os
import re
from pathlib import Path
from typing import Any, Literal

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

ROOT_DIR = Path(__file__).resolve().parent.parent
load_dotenv(ROOT_DIR / ".env")

logger = logging.getLogger(__name__)

DEFAULT_ALLOWED_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173"
MAX_REQUEST_CHARS = 10_000
UNKNOWN_VALUE = "To be confirmed"

VAGUE_TERMS: list[tuple[str, str, str]] = [
    (
        "fast",
        "Performance expectation is subjective without a measurable target.",
        "What specific latency, load time, or throughput target defines 'fast'?",
    ),
    (
        "user-friendly",
        "Usability is not defined by concrete workflows or accessibility criteria.",
        "Which key user tasks, UX benchmarks, or accessibility standards must be met?",
    ),
    (
        "secure",
        "Security requirements vary widely depending on data sensitivity and compliance needs.",
        "What data is handled, and which security controls or compliance standards apply?",
    ),
    (
        "scalable",
        "Expected growth and load levels are unspecified.",
        "What user count, request volume, or data size should the system handle at launch and in 12 months?",
    ),
    (
        "soon",
        "No concrete target date or delivery window is provided.",
        "What is the exact target launch date or milestone deadline?",
    ),
    (
        "maybe",
        "Requirement commitment is uncertain, which complicates scoping and estimation.",
        "Is this requirement in scope for MVP, deferred to a later phase, or out of scope?",
    ),
    (
        "asap",
        "Urgency is stated without a hard date or prioritized trade-offs.",
        "What is the earliest acceptable delivery date, and what can be cut to meet it?",
    ),
    (
        "nice to have",
        "Optional features lack clear prioritization relative to core deliverables.",
        "Should this be excluded from the initial scope or tracked as a post-MVP backlog item?",
    ),
    (
        "would be nice",
        "Signals a desirable but uncommitted feature without clear MVP priority.",
        "Is this feature required for launch or deferred to a follow-up phase?",
    ),
]


class AnalyzeRequest(BaseModel):
    request_text: str


class Brief(BaseModel):
    project_title: str = UNKNOWN_VALUE
    problem_statement: str = UNKNOWN_VALUE
    objectives: str = UNKNOWN_VALUE
    target_users: str = UNKNOWN_VALUE
    constraints: str = UNKNOWN_VALUE
    timeline: str = UNKNOWN_VALUE
    budget: str = UNKNOWN_VALUE


class ChecklistItem(BaseModel):
    id: str
    label: str
    status: Literal["Confirmed", "Unclear", "Missing"]
    quote: str | None = None
    quote_verified: bool = False
    question: str | None = None
    priority: Literal["High", "Medium", "Low"]


class Ambiguity(BaseModel):
    term: str
    reason: str
    clarification: str


class AnalyzeResponse(BaseModel):
    original_request: str
    brief: Brief
    items: list[ChecklistItem]
    ambiguities: list[Ambiguity]
    deliverables_checklist: list[str] = Field(default_factory=list)


def normalize_text(text: str) -> str:
    return " ".join(text.lower().split())


def _term_pattern(term: str) -> re.Pattern[str]:
    escaped = re.escape(term).replace(r"\ ", r"\s+").replace(r"\-", r"[-\s]+")
    return re.compile(rf"(?<!\w){escaped}(?!\w)", flags=re.IGNORECASE)


def detect_ambiguities(text: str) -> list[Ambiguity]:
    found: list[Ambiguity] = []
    for term, reason, clarification in VAGUE_TERMS:
        if _term_pattern(term).search(text):
            found.append(Ambiguity(term=term, reason=reason, clarification=clarification))
    return found


def merge_ambiguities(
    detected: list[Ambiguity],
    extra: list[Ambiguity],
) -> list[Ambiguity]:
    merged: list[Ambiguity] = []
    seen: set[str] = set()
    for entry in [*detected, *extra]:
        key = normalize_text(entry.term)
        if not key or key in seen:
            continue
        seen.add(key)
        merged.append(entry)
    return merged


def verify_quotes(original_request: str, items: list[ChecklistItem]) -> list[ChecklistItem]:
    normalized_original = normalize_text(original_request)
    verified: list[ChecklistItem] = []

    for item in items:
        quote = item.quote
        normalized_quote = normalize_text(quote) if quote else ""

        if normalized_quote and normalized_quote in normalized_original:
            verified.append(item.model_copy(update={"quote_verified": True}))
        else:
            new_status = "Unclear" if item.status == "Confirmed" else item.status
            verified.append(
                item.model_copy(
                    update={
                        "quote": None,
                        "quote_verified": False,
                        "status": new_status,
                    }
                )
            )
    return verified


def _split_segments(text: str) -> list[str]:
    parts = re.split(r"(?<=[.!?])\s+|\r?\n+", text)
    return [part.strip() for part in parts if part.strip()]


def _first_matching_segment(segments: list[str], pattern: str) -> str | None:
    regex = re.compile(pattern, flags=re.IGNORECASE)
    for segment in segments:
        if regex.search(segment):
            return segment
    return None


def _derive_project_title(segments: list[str]) -> str:
    if not segments:
        return UNKNOWN_VALUE

    for segment in segments:
        explicit = re.search(
            r"\b(?:project|title|initiative|app|platform|portal|dashboard|website|tool|system)\s*(?:called|named|:)\s*([^\n.,;]{2,80})",
            segment,
            flags=re.IGNORECASE,
        )
        if explicit:
            return explicit.group(1).strip(" \"'")

    for segment in segments:
        need_match = re.search(
            r"\b(?:build|create|develop|design|launch|redesign|need)\s+(?:a|an|the)\s+([^\n.,;]{3,70})",
            segment,
            flags=re.IGNORECASE,
        )
        if need_match:
            phrase = need_match.group(1).strip()
            context = re.search(
                r"\b(?:small|local|new)\s+([a-z]+(?:\s+[a-z]+)?\s+(?:clinic|store|shop|agency|firm|school|company|business|studio|salon|team))\b|\b([a-z]+(?:\s+[a-z]+)?\s+(?:clinic|store|shop|agency|firm|school|company|business|studio|salon|team))\b",
                " ".join(segments),
                flags=re.IGNORECASE,
            )
            where_match = re.search(
                r"\b(?:where|that|to)\s+(?:users|patients|customers|clients|staff|teams?)\s+(?:can\s+)?([^\n.,;]{3,50})",
                phrase,
                flags=re.IGNORECASE,
            )
            noun = re.split(r"\s+\b(?:where|for|to|that|which|by|with|in|under)\b", phrase, maxsplit=1)[0].strip()
            if where_match and context:
                org = (context.group(1) or context.group(2) or "").strip()
                org = re.sub(r"^(?:a|an|the|our|my|run\s+a)\s+", "", org, flags=re.IGNORECASE).strip()
                action = where_match.group(1).strip().rstrip(".")
                return f"{org.title()} {noun.title()} ({action})"
            if noun:
                return noun[0].upper() + noun[1:]

    words = segments[0].split()
    snippet = " ".join(words[:8]).strip(" ,;:-")
    return snippet + ("..." if len(words) > 8 else "") if snippet else UNKNOWN_VALUE


def _default_brief_value(value: str | None) -> str:
    cleaned = (value or "").strip()
    return cleaned if cleaned else UNKNOWN_VALUE


def _extract_target_users(text: str) -> str | None:
    user_terms = [
        ("patients", r"\bpatients?\b"),
        ("reception staff", r"\breception\s+staff\b"),
        ("customers", r"\bcustomers?\b"),
        ("clients", r"\bclients?\b"),
        ("students", r"\bstudents?\b"),
        ("employees", r"\bemployees?\b"),
        ("staff", r"\bstaff\b"),
        ("admins", r"\b(?:admins?|administrators?)\b"),
        ("managers", r"\bmanagers?\b"),
        ("teams", r"\bteams?\b"),
        ("buyers", r"\bbuyers?\b"),
        ("sellers", r"\bsellers?\b"),
        ("visitors", r"\bvisitors?\b"),
        ("members", r"(?<![-\w])members?(?![-\w])"),
        ("operators", r"(?<![-\w])operators?(?![-\w])"),
        ("users", r"(?<![-\w])users?(?![-\w])"),
    ]
    found: list[str] = []
    for label, pattern in user_terms:
        if re.search(pattern, text, flags=re.IGNORECASE):
            if label == "staff" and "reception staff" in found:
                continue
            found.append(label)
    return ", ".join(item.title() for item in found) if found else None


def _short_label_from_segment(segment: str, fallback: str) -> str:
    cleaned = re.sub(
        r"\s+\b(?:would be nice|is nice to have|maybe|perhaps|possibly|if possible|later|in phase \d+)\b.*$",
        "",
        segment,
        flags=re.IGNORECASE,
    ).strip(" .,;:-")
    cleaned = re.sub(r"^(?:we\s+(?:want|need)\s+(?:a|an|the)?\s*)", "", cleaned, flags=re.IGNORECASE).strip()
    words = cleaned.split()
    if not words:
        return fallback
    label = " ".join(words[:5])
    return label[0].upper() + label[1:]


def _build_deliverables_checklist(items: list[ChecklistItem], ambiguities: list[Ambiguity]) -> list[str]:
    checklist: list[str] = []
    confirmed_items = [item.label for item in items if item.status == "Confirmed"]
    for label in confirmed_items:
        checklist.append(f"Deliver confirmed scope item: {label}")
    if not checklist:
        checklist.append("Finalize project brief with confirmed scope and stakeholders")

    missing_or_unclear = [item.label for item in items if item.status in ("Missing", "Unclear")]
    if missing_or_unclear:
        checklist.append("Confirm open/unclear items: " + ", ".join(missing_or_unclear))

    if ambiguities:
        terms = ", ".join(f'"{a.term}"' for a in ambiguities)
        checklist.append(f"Define measurable criteria for vague terms: {terms}")

    checklist.extend(
        [
            "Agree on delivery timeline, milestones, and launch date",
            "Confirm budget cap, sign-off process, and acceptance criteria",
        ]
    )
    return checklist


def fallback_analyze(request_text: str) -> AnalyzeResponse:
    segments = _split_segments(request_text)
    ambiguities = detect_ambiguities(request_text)

    problem_seg = _first_matching_segment(
        segments,
        r"\b(problem|issue|pain|struggl|currently|challenge|bottleneck|manual|slow|broken|difficulty|hard to|unable to|missing|lack|keep\s+\w+ing|overwhelmed|too many)\b",
    )
    objectives_seg = _first_matching_segment(
        segments,
        r"\b(goal|objective|aim|want\s+to|need\s+(?:a|an|the|to)|build|create|develop|redesign|improve|increase|reduce|automate|streamline|enable|allow)\b",
    )
    extracted_users = _extract_target_users(request_text)
    constraints_seg = _first_matching_segment(
        segments,
        r"\b(must\s+comply|cannot|can't|only|limit|constraint|compliance|gdpr|hipaa|soc\s*2|wcag|ios|android|offline|browser|existing|legacy|integrat|no\s+(?:downtime|third[- ]party|external|backend|database|login|ads?|tracking|cookies?|manual|vendor))\b",
    )
    timeline_seg = _first_matching_segment(
        segments,
        r"\b(deadline|timeline|live\s+(?:by|before|in|on|next|this)|go\s+live|launch\s+(?:by|in|within|before|on|next|this|soon|asap|q[1-4])|deliver(?:y|ed)?\s+(?:by|in|within|before|next|this|soon|asap|q[1-4])|(?:by|before)\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|\d|next|end|q[1-4])|within\s+\d+|in\s+\d+\s+(?:day|week|month)|\d+\s+(?:weeks?|months?|days?)|q[1-4]|202\d|soon|asap|tomorrow|next\s+(?:week|month|quarter))\b",
    )
    budget_seg = _first_matching_segment(
        segments,
        r"(\$|€|£|\b(?:budget|cost|price|pricing|usd|eur|gbp|inr|rs\.?|dollars?|under\s+\d+|around\s+\d+\s*k)\b)",
    )
    staff_seg = _first_matching_segment(
        segments,
        r"\b(?:reception|staff|admin|administrator|manager|dashboard|daily\s+schedule|back[- ]?office|team\s+(?:needs?|view|portal))\b",
    )
    optional_seg = _first_matching_segment(
        segments,
        r"\b(?:maybe|would be nice|nice to have|possibly|might|optional|if possible|later)\b",
    )
    quality_seg = _first_matching_segment(
        segments,
        r"\b(?:fast|user[- ]friendly|secure|scalable)\b",
    )

    vague_timeline = bool(
        timeline_seg
        and re.search(r"\b(soon|asap|eventually|later|tbd|maybe|flexible)\b", timeline_seg, re.IGNORECASE)
        and not re.search(
            r"\b(\d+\s+(?:day|week|month)|q[1-4]|202\d|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b",
            timeline_seg,
            re.IGNORECASE,
        )
    )
    vague_budget = bool(
        budget_seg
        and (
            re.search(
                r"\b(not\s+(?:decided|set|defined|confirmed|finalized|known|sure)|undecided|tbd|to be (?:decided|confirmed|determined)|maybe|unsure|flexible|cheap|low|minimal|open|unknown)\b",
                budget_seg,
                re.IGNORECASE,
            )
            or not re.search(r"(\$|€|£|\d)", budget_seg)
        )
    )

    has_volume = bool(
        re.search(
            r"\b(\d+\s*(?:patients?|users?|visitors?|bookings?|appointments?|requests?|orders?)(?:\s+per\s+(?:day|week|month))?|volume|traffic|concurrent|per\s+(?:day|month))\b",
            request_text,
            flags=re.IGNORECASE,
        )
    )
    has_languages = bool(
        re.search(
            r"\b(languages?|multilingual|bilingual|english|spanish|french|hindi|german|arabic|localiz|translat)\b",
            request_text,
            flags=re.IGNORECASE,
        )
    )

    project_title = _derive_project_title(segments)
    brief = Brief(
        project_title=project_title,
        problem_statement=_default_brief_value(problem_seg),
        objectives=_default_brief_value(objectives_seg),
        target_users=_default_brief_value(extracted_users),
        constraints=_default_brief_value(constraints_seg),
        timeline=_default_brief_value(timeline_seg),
        budget=UNKNOWN_VALUE if (not budget_seg or vague_budget) else _default_brief_value(budget_seg),
    )

    items: list[ChecklistItem] = []

    if objectives_seg:
        core_label = (
            "Online Booking & Cancellation"
            if re.search(r"\bbook\b", objectives_seg, re.IGNORECASE)
            and re.search(r"\bcancel\b", objectives_seg, re.IGNORECASE)
            else "Core Feature / Objective"
        )
        items.append(
            ChecklistItem(
                id="core_objective",
                label=core_label,
                status="Confirmed",
                quote=objectives_seg,
                quote_verified=False,
                question=None,
                priority="High",
            )
        )
    else:
        items.append(
            ChecklistItem(
                id="core_objective",
                label="Core Feature / Objective",
                status="Missing",
                quote=None,
                quote_verified=False,
                question="What concrete outcomes or core features define success for this project?",
                priority="High",
            )
        )

    if staff_seg and staff_seg != objectives_seg:
        staff_label = (
            "Reception Daily Schedule"
            if re.search(r"\breception\b", staff_seg, re.IGNORECASE)
            and re.search(r"\bschedule\b", staff_seg, re.IGNORECASE)
            else _short_label_from_segment(staff_seg, "Staff / Operations View")
        )
        items.append(
            ChecklistItem(
                id="staff_workflow",
                label=staff_label,
                status="Confirmed",
                quote=staff_seg,
                quote_verified=False,
                question=None,
                priority="High",
            )
        )

    if optional_seg:
        items.append(
            ChecklistItem(
                id="optional_feature",
                label=_short_label_from_segment(optional_seg, "Optional Feature"),
                status="Unclear",
                quote=optional_seg,
                quote_verified=False,
                question="Should this optional feature be included in MVP scope or deferred to Phase 2?",
                priority="Medium",
            )
        )

    if quality_seg:
        items.append(
            ChecklistItem(
                id="quality_requirements",
                label="Performance, UX & Security Targets",
                status="Unclear",
                quote=quality_seg,
                quote_verified=False,
                question="What measurable targets define speed, usability, and security compliance?",
                priority="High",
            )
        )

    items.append(
        ChecklistItem(
            id="timeline",
            label="Timeline & Launch Target",
            status=("Unclear" if vague_timeline else "Confirmed") if timeline_seg else "Missing",
            quote=timeline_seg,
            quote_verified=False,
            question=(
                "What exact target date or delivery window replaces the vague timeline?"
                if vague_timeline
                else (
                    "What exact date and year is the hard launch deadline?"
                    if timeline_seg and not re.search(r"202\d", timeline_seg)
                    else (None if timeline_seg else "When does this need to be delivered or launched?")
                )
            ),
            priority="High",
        )
    )

    items.append(
        ChecklistItem(
            id="budget",
            label="Budget",
            status=("Unclear" if vague_budget else "Confirmed") if budget_seg else "Missing",
            quote=budget_seg,
            quote_verified=False,
            question=(
                "What approved budget range or cap applies to this project?"
                if vague_budget
                else (None if budget_seg else "What is the estimated budget or budget range?")
            ),
            priority="High",
        )
    )

    if not has_volume:
        items.append(
            ChecklistItem(
                id="patient_volume",
                label="Expected Patient / User Volume",
                status="Missing",
                quote=None,
                quote_verified=False,
                question="How many bookings, patients, or daily active users should the system support?",
                priority="Medium",
            )
        )

    if not has_languages:
        items.append(
            ChecklistItem(
                id="languages",
                label="Supported Languages",
                status="Missing",
                quote=None,
                quote_verified=False,
                question="Should the website support English only or multiple languages?",
                priority="Low",
            )
        )

    verified_items = verify_quotes(request_text, items)
    deliverables = _build_deliverables_checklist(verified_items, ambiguities)

    return AnalyzeResponse(
        original_request=request_text,
        brief=brief,
        items=verified_items,
        ambiguities=ambiguities,
        deliverables_checklist=deliverables,
    )


def _strip_code_fences(raw: str) -> str:
    stripped = raw.strip()
    if stripped.startswith("```"):
        stripped = re.sub(r"^```(?:json)?\s*", "", stripped, flags=re.IGNORECASE)
        stripped = re.sub(r"\s*```$", "", stripped)
    return stripped.strip()


def _normalize_brief_payload(raw_brief: Any) -> Brief:
    if not isinstance(raw_brief, dict):
        return Brief()
    return Brief(
        project_title=_default_brief_value(str(raw_brief.get("project_title") or "")),
        problem_statement=_default_brief_value(str(raw_brief.get("problem_statement") or "")),
        objectives=_default_brief_value(str(raw_brief.get("objectives") or "")),
        target_users=_default_brief_value(str(raw_brief.get("target_users") or "")),
        constraints=_default_brief_value(str(raw_brief.get("constraints") or "")),
        timeline=_default_brief_value(str(raw_brief.get("timeline") or "")),
        budget=_default_brief_value(str(raw_brief.get("budget") or "")),
    )


async def llm_analyze(request_text: str) -> AnalyzeResponse:
    api_key = os.getenv("LLM_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("LLM_API_KEY is not configured")

    model = os.getenv("LLM_MODEL", "").strip() or "gpt-4o-mini"
    base_url = os.getenv("LLM_BASE_URL", "https://api.openai.com/v1").rstrip("/")

    system_prompt = (
        "You are BriefReady, a project-brief structuring assistant. "
        "Analyze the user's raw project request and return ONLY valid JSON matching this schema:\n"
        "{\n"
        '  "brief": {\n'
        '    "project_title": string,\n'
        '    "problem_statement": string,\n'
        '    "objectives": string,\n'
        '    "target_users": string,\n'
        '    "constraints": string,\n'
        '    "timeline": string,\n'
        '    "budget": string\n'
        "  },\n"
        '  "items": [\n'
        "    {\n"
        '      "id": string,\n'
        '      "label": string,\n'
        '      "status": "Confirmed" | "Unclear" | "Missing",\n'
        '      "quote": string | null,\n'
        '      "quote_verified": boolean,\n'
        '      "question": string | null,\n'
        '      "priority": "High" | "Medium" | "Low"\n'
        "    }\n"
        "  ],\n"
        '  "ambiguities": [\n'
        '    { "term": string, "reason": string, "clarification": string }\n'
        "  ],\n"
        '  "deliverables_checklist": [string]\n'
        "}\n"
        f'Default any unknown brief field to "{UNKNOWN_VALUE}". '
        "Every non-null quote must be an exact verbatim substring from the request text. "
        "Flag vague terms such as fast, user-friendly, secure, scalable, soon, maybe, asap, and nice to have."
    )

    payload = {
        "model": model,
        "temperature": 0.1,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": request_text},
        ],
    }

    async with httpx.AsyncClient(timeout=20.0) as client:
        response = await client.post(
            f"{base_url}/chat/completions",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=payload,
        )
        response.raise_for_status()
        data = response.json()

    content = data["choices"][0]["message"]["content"]
    parsed = json.loads(_strip_code_fences(content))

    brief = _normalize_brief_payload(parsed.get("brief"))
    raw_items = parsed.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        raise ValueError("LLM response missing valid items list")
    items = [ChecklistItem.model_validate(item) for item in raw_items]
    verified_items = verify_quotes(request_text, items)

    llm_ambiguities = [
        Ambiguity.model_validate(entry)
        for entry in (parsed.get("ambiguities") or [])
        if isinstance(entry, dict)
    ]
    ambiguities = merge_ambiguities(detect_ambiguities(request_text), llm_ambiguities)

    raw_deliverables = parsed.get("deliverables_checklist")
    deliverables = (
        [str(d).strip() for d in raw_deliverables if str(d).strip()]
        if isinstance(raw_deliverables, list)
        else []
    )
    if not deliverables:
        deliverables = _build_deliverables_checklist(verified_items, ambiguities)

    return AnalyzeResponse(
        original_request=request_text,
        brief=brief,
        items=verified_items,
        ambiguities=ambiguities,
        deliverables_checklist=deliverables,
    )


raw_origins = os.getenv("ALLOWED_ORIGINS", DEFAULT_ALLOWED_ORIGINS)
allowed_origins = [origin.strip() for origin in raw_origins.split(",") if origin.strip()]

app = FastAPI(title="BriefReady API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/analyze", response_model=AnalyzeResponse)
async def analyze_request(payload: AnalyzeRequest) -> AnalyzeResponse:
    request_text = payload.request_text

    if not request_text or not request_text.strip():
        raise HTTPException(status_code=400, detail="request_text must not be empty or whitespace.")
    if len(request_text) > MAX_REQUEST_CHARS:
        raise HTTPException(
            status_code=400,
            detail=f"request_text must not exceed {MAX_REQUEST_CHARS} characters.",
        )

    if os.getenv("LLM_API_KEY", "").strip():
        try:
            return await llm_analyze(request_text)
        except Exception as exc:
            logger.warning("LLM analysis failed; using deterministic fallback: %s", exc)

    return fallback_analyze(request_text)
