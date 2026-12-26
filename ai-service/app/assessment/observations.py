"""Supplied instance boundaries for Rubric 3 (pp. 89–96, 142, 146–147)."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .annotations import EvidenceStatus, IndicatorEvidence, ScopedEvidence
from .evidence import EvidencePackage
from .indicators import IndicatorCode
from .schemas import Identifier


class TextSpan(BaseModel):
    """Python code-point offsets [start:end] in the original E1 text."""

    model_config = ConfigDict(frozen=True, strict=True, extra="forbid")
    turn_index: int
    field: Literal["question", "answer"]
    start: int = Field(ge=0)
    end: int
    # Resolve the exact segment in E4, without copying or assigning an N label.
    references_e4: bool = False

    @model_validator(mode="after")
    def check_span(self):
        if self.end <= self.start:
            raise ValueError("Empty or reversed span")
        if self.references_e4 and self.field != "answer":
            raise ValueError("E4 refers to student answers only")
        return self


class IndicatorObservation(ScopedEvidence):
    """A caller-identified instance, never inferred from turn count or text."""

    instance_key: str = Field(min_length=1)
    indicator: IndicatorCode
    turn_indices: tuple[int, ...] = Field(min_length=1)
    spans: tuple[TextSpan, ...] = ()
    action_turns: tuple[int, ...] = ()
    chunk_ids: tuple[Identifier, ...] = ()
    status: EvidenceStatus | None = None
    rationale: str | None = None

    @model_validator(mode="after")
    def check_instance(self):
        if not self.instance_key.strip():
            raise ValueError("Blank instance_key")
        # Reuse the existing E5.2 scope check without inserting a record in E5.
        IndicatorEvidence(session_id=self.session_id, thesis_id=self.thesis_id,
                          indicator=self.indicator, status=self.status)
        if any(span.turn_index not in self.turn_indices for span in self.spans):
            raise ValueError("Span outside instance turns")
        if not set(self.action_turns).issubset(self.turn_indices):
            raise ValueError("E2 reference outside instance turns")
        return self


class ObservationSet(BaseModel):
    """One indicator for a session. None = unknown, () = confirmed no opportunity.

    Supply the full inventory, using status=None for known but unassessed instances.
    Never pass a filtered search result as a complete inventory.
    """

    model_config = ConfigDict(frozen=True, strict=True, extra="forbid")
    package: EvidencePackage
    indicator: IndicatorCode
    instances: tuple[IndicatorObservation, ...] | None = None

    @model_validator(mode="after")
    def check_links(self):
        package = self.package
        turns = {turn.turn_index: turn for turn in package.e1.turns}
        actions = {action.turn_index for action in package.e2 or ()}
        chunks = {source.chunk_id for source in package.e3 or ()}
        annotations = {(a.turn_index, a.start, a.end) for a in package.e4 or ()}
        keys = set()
        for item in self.instances or ():
            if item.session_id != package.session_id or item.thesis_id != package.thesis_id:
                raise ValueError("Instance session_id or thesis_id mismatch")
            if item.indicator != self.indicator:
                raise ValueError("Instance indicator mismatch")
            if item.instance_key in keys:
                raise ValueError(f"Duplicate instance_key: {item.instance_key}")
            keys.add(item.instance_key)
            if not set(item.turn_indices).issubset(turns):
                raise ValueError("Unknown E1 turn")
            if not set(item.action_turns).issubset(actions):
                raise ValueError("Missing E2 action record")
            if not set(item.chunk_ids).issubset(chunks):
                raise ValueError("Missing E3 chunk")
            for span in item.spans:
                turn = turns[span.turn_index]
                if span.end > len(getattr(turn, span.field)):
                    raise ValueError("Span exceeds E1 text")
                if span.references_e4 and (span.turn_index, span.start, span.end) not in annotations:
                    raise ValueError("Missing E4 annotation")
        return self

    def review_notes(self) -> tuple[str, ...]:
        """Surface ambiguous reuse and ordering without deciding academic validity."""
        package = self.package
        order = {turn.turn_index: pos for pos, turn in enumerate(package.e1.turns)}
        notes = set()
        used_spans = {}
        # Existing metadata can be partial; a different link is a review cue,
        # not proof that a shared source cannot support this observation (p. 96).
        source_links = {}
        for source in package.e3 or ():
            indicators, turns = source_links.setdefault(source.chunk_id, (set(), set()))
            indicators.update(source.indicators)
            turns.update(source.turn_indices)
        annotation_links = {}
        for note in package.e4 or ():
            key = (note.turn_index, note.start, note.end)
            annotation_links.setdefault(key, set()).update(note.indicators)
        for item in self.instances or ():
            for chunk_id in item.chunk_ids:
                indicators, turns = source_links[chunk_id]
                if indicators and self.indicator not in indicators:
                    notes.add(f"{item.instance_key}: E3 {chunk_id} linked to other indicators")
                if turns and turns.isdisjoint(item.turn_indices):
                    notes.add(f"{item.instance_key}: E3 {chunk_id} linked to other turns")
            for span in item.spans:
                if span.references_e4:
                    links = annotation_links[span.turn_index, span.start, span.end]
                    if links and self.indicator not in links:
                        notes.add(f"{item.instance_key}: E4 at {span.turn_index} linked to other indicators")
                key = (span.turn_index, span.field, span.start, span.end)
                previous = used_spans.setdefault(key, item.instance_key)
                if previous != item.instance_key:
                    notes.add(f"Shared span {key}: {previous}, {item.instance_key}")

        # Check the supplied transcript order, never the numeric turn_index.
        # The order is not independently authenticated, so this is advisory.
        segments = {}
        for annotation in package.e4 or ():
            index = annotation.turn_index
            for ai in annotation.ai_turn_indices:
                if order[ai] > order[index]:
                    notes.add(f"E4 at {index} cites AI {ai} later in supplied E1 order")
            bounds = (annotation.start, annotation.end)
            segments.setdefault(index, set()).add(bounds)
        for index, ranges in segments.items():
            last_end = 0
            for start, end in sorted(ranges):
                if start < last_end:
                    notes.add(f"Overlapping E4 segments at turn {index}")
                last_end = max(last_end, end)
        return tuple(sorted(notes))
