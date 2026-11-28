"""Office-style artifact resolution with bounded, contained UTF-8 and image reads."""

from __future__ import annotations

import base64
import hashlib
import json
import stat
from pathlib import Path

from ..evidence import IMAGE_MEDIA_TYPES, detect_image_format
from ._judge_config import MAX_CONFIG_BYTES, JudgeConfig, relative_evidence_path

# Owned here for source-copy independence; a reference parity test checks Office's
# shared/verifier/llm.py when the local reference checkout is available.
TEXT_TYPES = frozenset(
    "txt text md markdown csv json yaml yml html htm xml py js ts tsx jsx java go "
    "rs cpp c h hpp css scss sql toml ini log source".split()
)
IMAGE_TYPES = IMAGE_MEDIA_TYPES
DEFAULT_MAX_IMAGE_BYTES = 16 * 1024 * 1024


class EvidenceUnavailable(Exception):
    """Whole-Judge evidence failure; retain rule credit and diagnostic reason."""


def _read_bytes(root: Path, relative: str, limit: int) -> bytes:
    relative_evidence_path(relative, label="evidence path")
    parts = Path(relative).parts
    path = root / relative
    for part in (root, *(root.joinpath(*parts[:n]) for n in range(1, len(parts) + 1))):
        info = part.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(
            info, "st_file_attributes", 0
        ) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0):
            raise ValueError("linked evidence is not supported")
    if not path.resolve().is_relative_to(root.resolve()) or not stat.S_ISREG(
        path.stat().st_mode
    ):
        raise ValueError("evidence must be a contained regular file")
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise EvidenceUnavailable("evidence read limit exceeded")
    return raw


def _manifest(root: Path) -> dict[str, dict]:
    def mapping(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("duplicate manifest JSON key")
            result[key] = value
        return result

    def invalid_constant(value):
        raise ValueError("nonfinite manifest number")

    try:
        try:
            raw = _read_bytes(root, "artifact_manifest.json", MAX_CONFIG_BYTES)
        except FileNotFoundError:
            return {}
        value = json.loads(
            raw.decode("utf-8"),
            object_pairs_hook=mapping,
            parse_constant=invalid_constant,
        )
        if not isinstance(value, dict) or not isinstance(value.get("artifacts"), list):
            raise ValueError("manifest must contain an artifacts list")
        records = {}
        for record in value["artifacts"]:
            if not isinstance(record, dict):
                raise ValueError("manifest records must be objects")
            identity = record.get("id")
            if not isinstance(identity, str) or not identity.strip():
                raise ValueError("manifest records require nonempty IDs")
            if identity in records:
                raise ValueError("duplicate manifest artifact ID")
            records[identity] = record
        return records
    except (OSError, ValueError, EvidenceUnavailable, RecursionError) as exc:
        raise EvidenceUnavailable(
            f"artifact_manifest.json unavailable: {type(exc).__name__}: {exc}"
        ) from exc


def read_evidence(
    config: JudgeConfig,
    root: Path,
    max_bytes: int,
    *,
    max_image_bytes: int = DEFAULT_MAX_IMAGE_BYTES,
) -> tuple[dict, dict]:
    """Read prompt evidence and its content-free diagnostic index together."""
    records = _manifest(root)
    evidence = {}
    diagnostics = {}
    remaining = max_bytes
    remaining_image = max_image_bytes
    for artifact in config.artifacts:
        record = records.get(artifact.id)
        artifact_type = artifact.type.lower().lstrip(".")
        record_type = (
            record.get("type", "").lower().lstrip(".")
            if record is not None and isinstance(record.get("type"), str)
            else ""
        )
        status, text, error = "missing", None, None
        text_path, image_path, media_type, image_base64 = None, None, None, None
        byte_count, sha256 = None, None
        relative = None
        is_image = False
        if record is not None:
            status = record.get("extract_status")
            text_rel = record.get("text_path")
            image_rel = record.get("image_path")
            has_text = isinstance(text_rel, str) and bool(text_rel.strip())
            has_image = isinstance(image_rel, str) and bool(image_rel.strip())
            is_image = has_image or (
                not has_text
                and (artifact_type in IMAGE_TYPES or record_type in IMAGE_TYPES)
            )
            if status == "ok":
                if has_text and has_image:
                    status, error = (
                        "error",
                        "manifest record cannot provide both text_path and image_path",
                    )
                elif has_image:
                    relative = image_rel
                elif has_text:
                    relative = text_rel
                elif is_image:
                    status, error = "error", "missing image_path for extracted evidence"
                else:
                    status, error = "error", "missing text_path for extracted evidence"
            elif status != "missing":
                status, error = "error", "artifact extraction failed"
        elif artifact_type in TEXT_TYPES:
            relative = artifact.path
        elif artifact_type in IMAGE_TYPES:
            is_image = True
            relative = artifact.path
        else:
            error = (
                f"artifact type {artifact.type!r} requires a manifest record "
                "with extracted text or image"
            )
        if relative is not None and error is None:
            limit_env = (
                "PEVAL_JUDGE_MAX_IMAGE_BYTES"
                if is_image
                else "PEVAL_JUDGE_MAX_EVIDENCE_BYTES"
            )
            limit_desc = "declared image evidence" if is_image else "declared evidence"
            origin = (
                ("manifest image_path" if is_image else "manifest text_path")
                if record
                else "declared artifact path"
            )
            try:
                resolved_path = relative_evidence_path(relative, label="evidence path")
                if is_image:
                    image_path = resolved_path
                else:
                    text_path = resolved_path
                raw = _read_bytes(
                    root, resolved_path, remaining_image if is_image else remaining
                )
                if is_image:
                    if not raw:
                        raise ValueError("image evidence is empty")
                    detected_ext = detect_image_format(raw)
                    if detected_ext is None:
                        raise ValueError("unsupported or invalid image format")
                    detected_media = IMAGE_TYPES[detected_ext]
                    manifest_media = (
                        record.get("media_type").strip()
                        if record is not None
                        and isinstance(record.get("media_type"), str)
                        and record.get("media_type").strip()
                        else None
                    )
                    expected_media = manifest_media or IMAGE_TYPES.get(artifact_type)
                    if expected_media and expected_media != detected_media:
                        raise ValueError(
                            f"image format mismatch: expected {expected_media}, got {detected_media}"
                        )
                    remaining_image -= len(raw)
                    media_type = detected_media
                    image_base64 = base64.b64encode(raw).decode("ascii")
                else:
                    remaining -= len(raw)
                    text = raw.decode("utf-8")
                byte_count, sha256 = len(raw), hashlib.sha256(raw).hexdigest()
                status = "ok"
            except EvidenceUnavailable as exc:
                raise EvidenceUnavailable(f"{limit_desc} exceeds {limit_env}") from exc
            except (OSError, ValueError) as exc:
                # A manifest promises an extracted file; its absence is an error.
                status = (
                    "missing"
                    if record is None and isinstance(exc, FileNotFoundError)
                    else "error"
                )
                error = f"{origin}: {type(exc).__name__}"
                if isinstance(exc, ValueError) and (
                    is_image or not isinstance(exc, UnicodeError)
                ):
                    error += f": {exc}"
        state = {
            "error": error,
            "required": artifact.required,
            "extract_status": status,
        }
        if is_image:
            evidence[artifact.id] = {
                "modality": "image",
                "text": None,
                "image_path": image_path,
                "media_type": media_type,
                "byte_count": byte_count,
                "sha256": sha256,
                "image_base64": image_base64,
                **state,
            }
            diagnostics[artifact.id] = {
                **state,
                "modality": "image",
                "text_path": None,
                "image_path": image_path,
                "media_type": media_type,
                "byte_count": byte_count,
                "sha256": sha256,
            }
        else:
            evidence[artifact.id] = {"text": text, **state}
            diagnostics[artifact.id] = {
                **state,
                "text_path": text_path,
                "byte_count": byte_count,
                "sha256": sha256,
            }
    return evidence, diagnostics
