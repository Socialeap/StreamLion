export const interruptedBriefReceipt = JSON.stringify({ code: "interrupted" });

export async function hasBriefFailureReceipt(db) {
  const { results } = await db
    .prepare("PRAGMA table_info(streamlion_brief_jobs_v1)")
    .all();
  return results.some((column) => column.name === "failure_receipt");
}
