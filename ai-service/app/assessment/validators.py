"""Cross-payload checks after Pydantic validation."""

from .schemas import AssessmentRequest, AssessmentResponse


def validate_assessment(request: AssessmentRequest, response: AssessmentResponse) -> None:
    """Check references only. Turn membership does not prove semantic support."""
    if response.session_id != request.session_id:
        raise ValueError("Response session_id does not match request")

    order = {turn.turn_index: i for i, turn in enumerate(request.transcript)}
    indices = set(order)
    for name, evaluation in response.dimensions:
        if isinstance(evaluation.score, int) and not evaluation.evidence_turns:
            raise ValueError(f"{name}: a numeric score requires evidence_turns")
        if len(set(evaluation.evidence_turns)) != len(evaluation.evidence_turns):
            raise ValueError(f"{name}: duplicate evidence_turns")
        for index in evaluation.evidence_turns:
            if index not in indices:
                raise ValueError(f"{name}: unknown turn_index {index} in evidence_turns")
        if evaluation.evidence_turns != sorted(evaluation.evidence_turns, key=order.__getitem__):
            raise ValueError(f"{name}: evidence_turns must follow transcript order")
