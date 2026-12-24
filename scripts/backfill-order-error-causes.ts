import {
  EXCLUDED_HISTORICAL_ORDER_NUMBERS,
  ORDER_ERROR_CAUSE_VERSION,
  classifyOrdersBatch,
  hasPassedThroughActionRequired,
  isErrorCauseClassifierEnabled,
  isExcludedHistoricalOrderNumber,
  type OrderCauseDecision,
  type OrderClassificationInput,
  type OrderErrorCause,
} from "../lib/order-error-cause";
import { db } from "../lib/server/db";
import {
  loadClassificationInputs,
  persistOrderCauseDecisionInTx,
} from "../lib/server/order-error-cause";

export interface BackfillCliOptions {
  apply: boolean;
  batchSize: number;
  statementTimeoutMs: number;
  ignoreFlag: boolean;
}

export interface BackfillSummary {
  mode: "dry-run" | "apply";
  totalLoaded: number;
  qualifiedCount: number;
  actionRequiredQualifiedCount: number;
  skippedLocked: number;
  skippedExcluded: number;
  updatedOrders: number;
  updatedSubmissions: number;
  byCause: Record<OrderErrorCause, number>;
  rows: Array<{
    number: number;
    rule: string;
    cause: OrderErrorCause | null;
    confidence: string | null;
  }>;
}

export function parseBackfillArgs(argv: string[]): BackfillCliOptions {
  let apply = false;
  let batchSize = 50;
  let statementTimeoutMs = 15_000;
  let ignoreFlag = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") {
      apply = true;
    } else if (arg === "--dry-run") {
      apply = false;
    } else if (arg === "--ignore-flag") {
      ignoreFlag = true;
    } else if (arg === "--batch-size" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 200) {
        batchSize = parsed;
      }
    } else if (arg === "--statement-timeout-ms" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(parsed) && parsed >= 1000 && parsed <= 120_000) {
        statementTimeoutMs = parsed;
      }
    }
  }

  return { apply, batchSize, statementTimeoutMs, ignoreFlag };
}

export function emptyCauseCounts(): Record<OrderErrorCause, number> {
  return {
    RESELLER_HUMAN_ERROR: 0,
    OCR_ERROR: 0,
    HOLDER_MISMATCH: 0,
    MISSING_OR_INVALID_DOCUMENT: 0,
    LEGITIMATE_SIV24_REFUSAL: 0,
    KOMISIO_BUG: 0,
    DUPLICATE_RETRY_ATTEMPT: 0,
    ABANDONED_ORDER: 0,
    CORRECTED_AND_ACCEPTED: 0,
  };
}

/**
 * Exécute la simulation (dry-run) pure sur un lot d'entrées en mémoire.
 * Utilisé aussi bien par le CLI par défaut que par les tests unitaires.
 */
export function simulateBackfill(inputs: OrderClassificationInput[]): BackfillSummary {
  const decisions = classifyOrdersBatch(inputs);
  const byCause = emptyCauseCounts();
  let qualifiedCount = 0;
  let actionRequiredQualifiedCount = 0;
  let skippedLocked = 0;
  let skippedExcluded = 0;
  const rows: BackfillSummary["rows"] = [];

  const sorted = [...inputs].sort((a, b) => a.number - b.number);
  for (const input of sorted) {
    const dec = decisions.get(input.id);
    if (!dec || dec.excluded || isExcludedHistoricalOrderNumber(input.number)) {
      skippedExcluded++;
      continue;
    }
    if (dec.lockedByHuman || input.errorCauseLockedByHuman) {
      skippedLocked++;
      rows.push({
        number: input.number,
        rule: dec.errorCauseRule,
        cause: dec.errorCause,
        confidence: dec.errorCauseConfidence,
      });
      continue;
    }

    if (dec.errorCause) {
      qualifiedCount++;
      byCause[dec.errorCause]++;
      if (hasPassedThroughActionRequired(input)) {
        actionRequiredQualifiedCount++;
      }
    }

    rows.push({
      number: input.number,
      rule: dec.errorCauseRule,
      cause: dec.errorCause,
      confidence: dec.errorCauseConfidence,
    });
  }

  return {
    mode: "dry-run",
    totalLoaded: inputs.length,
    qualifiedCount,
    actionRequiredQualifiedCount,
    skippedLocked,
    skippedExcluded,
    updatedOrders: 0,
    updatedSubmissions: 0,
    byCause,
    rows,
  };
}

async function runCli(): Promise<void> {
  const options = parseBackfillArgs(process.argv.slice(2));

  if (options.apply && !options.ignoreFlag && !isErrorCauseClassifierEnabled(process.env)) {
    console.error(
      "Refus d'écriture : ERROR_CAUSE_CLASSIFIER_ENABLED n'est pas activé. " +
        "Lancez sans --apply pour un dry-run, ou activez ERROR_CAUSE_CLASSIFIER_ENABLED=true.",
    );
    process.exitCode = 1;
    return;
  }

  const inputs = await loadClassificationInputs(db);
  const decisions = classifyOrdersBatch(inputs);
  const summary = simulateBackfill(inputs);

  console.log(
    `[backfill-order-error-causes] mode=${options.apply ? "apply" : "dry-run"} version=${ORDER_ERROR_CAUSE_VERSION} excluded=[${EXCLUDED_HISTORICAL_ORDER_NUMBERS.join(",")}]`,
  );

  // Affiche uniquement number, règle, cause, confiance (zéro PII, CDC §4.1)
  for (const row of summary.rows) {
    if (row.cause || row.rule === "R13") {
      console.log(
        `#${row.number}\t${row.rule}\t${row.cause ?? "NULL"}\t${row.confidence ?? "-"}`,
      );
    }
  }

  if (options.apply) {
    summary.mode = "apply";
    const eligibleToWrite: Array<{
      input: OrderClassificationInput;
      decision: OrderCauseDecision;
    }> = [];

    for (const input of inputs) {
      if (isExcludedHistoricalOrderNumber(input.number)) continue;
      if (input.errorCauseLockedByHuman) continue;
      const decision = decisions.get(input.id);
      if (!decision || decision.excluded) continue;
      const needsWrite =
        input.errorCause == null ||
        (input.errorCauseVersion ?? 0) < ORDER_ERROR_CAUSE_VERSION;
      if (needsWrite) {
        eligibleToWrite.push({ input, decision });
      }
    }

    const now = new Date();
    for (let i = 0; i < eligibleToWrite.length; i += options.batchSize) {
      const batch = eligibleToWrite.slice(i, i + options.batchSize);
      await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `SET LOCAL statement_timeout = ${options.statementTimeoutMs}`,
        );
        for (const item of batch) {
          const res = await persistOrderCauseDecisionInTx(tx, item.input, item.decision, {
            now,
          });
          if (res.orderUpdated) summary.updatedOrders++;
          if (res.submissionUpdated) summary.updatedSubmissions++;
        }
      });
    }
  }

  console.log("\n--- Répartition par cause ---");
  for (const [cause, count] of Object.entries(summary.byCause)) {
    console.log(`${cause}: ${count}`);
  }
  console.log(
    `Total chargés: ${summary.totalLoaded} | Qualifiés: ${summary.qualifiedCount} (ACTION_REQUIRED: ${summary.actionRequiredQualifiedCount}) | Verrouillés: ${summary.skippedLocked} | Exclus: ${summary.skippedExcluded}`,
  );
  if (options.apply) {
    console.log(
      `Écritures effectuées: orders=${summary.updatedOrders}, submissions=${summary.updatedSubmissions}`,
    );
  } else {
    console.log("Dry-run terminé : aucune écriture effectuée (passez --apply pour persister).");
  }
}

const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.includes("backfill-order-error-causes");

if (isDirectRun) {
  runCli()
    .catch((err) => {
      console.error("Erreur backfill:", err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await db.$disconnect();
    });
}
