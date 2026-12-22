import { PROJECT_FIELDS } from "../src/project-schema.js";

// Keep logs limited to known codes and field keys. The signed-in request may
// see bounded, privacy-checked review findings, without their evidence excerpts.
const reviewFieldLabels = new Map(
  PROJECT_FIELDS.map((field) => [field.key, field.label]),
);
const messages = {
  result_size: "The restored brief exceeded the recoverable size limit.",
  request_size: "The preparation request exceeded the allowed size.",
  provider_auth: "The preparation service's access needs attention.",
  provider_request: "The preparation service rejected the request format.",
  provider_capacity:
    "The preparation service's rate or usage limit was reached.",
  provider_unavailable: "The preparation service is temporarily unavailable.",
  provider_timeout: "The preparation service did not finish in time.",
  invalid_response: "The preparation service returned an unreadable response.",
  incomplete_result: "The preparation service did not return a complete brief.",
  refused: "The preparation service could not prepare this brief.",
  invalid_review: "The brief review could not be checked safely.",
  review_failed: "The final check still found errors after correction.",
  invalid_project: "The prepared details did not pass the project checks.",
  permission_changed:
    "Account access or brief preparation permission changed during processing.",
  qa_permission_changed: "Owner QA permission changed before processing.",
  processing_failed: "The prepared brief could not be processed safely.",
  interrupted: "Brief preparation was interrupted before it could finish.",
};

const reviewStages = new Set(["initial", "final"]);
const reviewReasons = new Set([
  "report_shape",
  "issue_shape",
  "evidence_passage",
  "privacy_check",
]);

export class BriefFailure extends Error {
  constructor(code, status, review) {
    super(code);
    this.code = Object.hasOwn(messages, code) ? code : "processing_failed";
    if (Number.isInteger(status) && status >= 400 && status <= 599)
      this.status = status;
    if (
      this.code === "invalid_review" &&
      reviewStages.has(review?.stage) &&
      reviewReasons.has(review?.reason)
    ) {
      this.reviewStage = review.stage;
      this.reviewReason = review.reason;
    }
    if (this.code === "review_failed" && Array.isArray(review?.findings))
      this.reviewFindings = review.findings
        .filter(
          (finding) =>
            finding?.kind === "brief_error" &&
            reviewFieldLabels.has(finding.field) &&
            typeof finding.message === "string" &&
            finding.message.trim() &&
            [...finding.message].length <= 400,
        )
        .slice(0, 12);
  }
}

function failureReply(code, reference, summary = []) {
  return {
    errorCode: code,
    ...(reference ? { reference } : {}),
    error: [
      messages[code],
      ...summary,
      "Reserved credits were returned; your draft is unchanged.",
      ...(reference ? [`Reference: ${reference}.`] : []),
    ].join(" "),
  };
}

// Recovery uses only allowlisted copy and a support reference, never stored prose.
export function recoverBriefFailure(receipt) {
  if (!receipt) return null;
  try {
    const { code, reference } = JSON.parse(receipt);
    if (typeof code !== "string" || !Object.hasOwn(messages, code)) return null;
    if (code === "interrupted" && reference === undefined)
      return failureReply(code);
    if (
      typeof reference !== "string" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(reference)
    )
      return null;
    return failureReply(code, reference);
  } catch {
    return null;
  }
}

export function briefFailure(error) {
  const code = error instanceof BriefFailure ? error.code : "processing_failed";
  const reference = crypto.randomUUID();
  const findings =
    error instanceof BriefFailure ? error.reviewFindings || [] : [];
  const summary = findings.slice(0, 3).map(({ field, message }) => {
    const safeMessage = message
      .replace(/SLP_\d+_|\[PRIVATE_ACCESS_REMOVED\]/g, "[private detail]")
      .replace(/\s+/gu, " ")
      .trim();
    return `${reviewFieldLabels.get(field)} — ${safeMessage}`;
  });
  console.warn(
    JSON.stringify({
      service: "streamlion",
      event: "brief_failure",
      code,
      reference,
      ...(error instanceof BriefFailure && error.status
        ? { status: error.status }
        : {}),
      ...(error instanceof BriefFailure && error.reviewStage
        ? { reviewStage: error.reviewStage, reviewReason: error.reviewReason }
        : {}),
      ...(findings.length
        ? {
            reviewStage: "final",
            reviewFields: [...new Set(findings.map(({ field }) => field))],
          }
        : {}),
    }),
  );
  return failureReply(code, reference, summary);
}
