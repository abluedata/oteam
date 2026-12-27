import { useTranslation } from "react-i18next";

function parseReview(text: string) {
  const block = /^\s*\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}\s*$/i.exec(text);
  try {
    const value: unknown = JSON.parse(block?.[1] ?? text);
    if (!value || typeof value !== "object") return;
    const { verdict, summary, fixed_gap, attention } = value as Record<
      string,
      unknown
    >;
    if (verdict !== "passed" && verdict !== "needs_fix") return;
    return {
      verdict,
      summary: typeof summary === "string" ? summary.trim() : "",
      gap: typeof fixed_gap === "string" ? fixed_gap.trim() : "",
      attention: typeof attention === "string" ? attention.trim() : "",
    };
  } catch {
    return;
  }
}

export function ReviewResult({
  text,
  status,
}: {
  text: string;
  status: string;
}) {
  const { t } = useTranslation();
  const review = parseReview(text);
  if (
    !review ||
    (review.verdict === "passed" &&
      (status !== "completed" || !review.summary || review.gap))
  )
    return <p>{text}</p>;
  return (
    <>
      <strong>
        {t(
          review.verdict === "passed"
            ? "remote.reviewPassed"
            : "remote.reviewFailed",
        )}
      </strong>
      {review.summary && <p>{review.summary}</p>}
      {review.gap && <p>{review.gap}</p>}
      {review.attention && <p>{review.attention}</p>}
    </>
  );
}
