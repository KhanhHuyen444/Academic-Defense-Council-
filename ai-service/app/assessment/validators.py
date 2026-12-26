"""Cross-payload checks after Pydantic validation."""

from .schemas import AssessmentRequest, AssessmentResponse


def validate_assessment(request: AssessmentRequest, response: AssessmentResponse) -> None:
    """Check references only. Turn membership does not prove semantic support."""
    if response.session_id != request.session_id:
        raise ValueError("Response session_id does not match request")

    indices = {turn.turn_index for turn in request.transcript}
    for name, evaluation in response.dimensions:
        if isinstance(evaluation.score, int) and not evaluation.evidence_turns:
            raise ValueError(f"{name}: a numeric score requires evidence_turns")
        for index in evaluation.evidence_turns:
            if index not in indices:
                raise ValueError(f"{name}: unknown turn_index {index} in evidence_turns")
