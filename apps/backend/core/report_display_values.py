"""Shared display values resolved with an explicit clock; no I/O or authority."""

from datetime import date, datetime


def format_assessment_period(assessment_date: str | None, *, today: date) -> str:
    if type(today) is not date:
        raise TypeError("DISPLAY_DATE_INVALID")
    if assessment_date is not None and type(assessment_date) is not str:
        raise TypeError("ASSESSMENT_DATE_INVALID")
    if not assessment_date:
        return f"Tháng {today.month:02d}/{today.year}"
    normalized = assessment_date.strip()
    for pattern in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%Y/%m/%d"):
        try:
            parsed = datetime.strptime(normalized, pattern)
            return f"Tháng {parsed.month:02d}/{parsed.year}"
        except ValueError:
            continue
    return normalized


def ordered_template_tokens(
    *,
    title: str,
    organization: str,
    assessment_date: str | None,
    today: date,
    period_today: date | None = None,
) -> tuple[tuple[str, str], ...]:
    """Preserve token order and raw date spelling, including whitespace.

    period_today exists solely for the legacy writer's two clock observations.
    A sealed preparation supplies one explicit today for both display values.
    """
    if type(title) is not str or type(organization) is not str or type(today) is not date:
        raise TypeError("DISPLAY_VALUES_INVALID")
    period = format_assessment_period(
        assessment_date, today=today if period_today is None else period_today
    )
    return (
        ("{{TITLE}}", title),
        ("{{ORGANIZATION}}", organization),
        ("{{ASSESSMENT_DATE}}", assessment_date or str(today)),
        ("{{ASSESSMENT_PERIOD}}", period),
    )
