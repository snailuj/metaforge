# DEPRECATED (grade mode retired 2026-12): feeds grade mode, whose views were deleted. Replaced by: nothing; grade mode was retired by the user.
from fastapi import APIRouter
router = APIRouter()

@router.get("/api/grading/healthz")
def healthz() -> dict:
    """Public probe — used by frontend graceful-degrade.
    No auth, no state leak."""
    return {"ok": True}
