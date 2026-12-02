import fs from "node:fs";
import type { SurfaceRecord } from "@groundwork/schema";

interface TfResourceRule {
  readonly kind: "table" | "topic" | "subscription" | "job";
  readonly facet: "stores" | "messages_published" | "messages_consumed" | "jobs";
  readonly storeKind?: string;
  readonly broker?: string;
}

const TF_RESOURCE_RULES: Readonly<Record<string, TfResourceRule>> = {
  // Databases / tables
  azurerm_cosmosdb_sql_container: { kind: "table", facet: "stores", storeKind: "cosmosdb" },
  azurerm_cosmosdb_sql_database: { kind: "table", facet: "stores", storeKind: "cosmosdb" },
  azurerm_cosmosdb_mongo_collection: { kind: "table", facet: "stores", storeKind: "mongodb" },
  azurerm_postgresql_flexible_server_database: { kind: "table", facet: "stores", storeKind: "postgres" },
  azurerm_postgresql_database: { kind: "table", facet: "stores", storeKind: "postgres" },
  azurerm_mssql_database: { kind: "table", facet: "stores", storeKind: "mssql" },
  azurerm_redis_cache: { kind: "table", facet: "stores", storeKind: "redis" },
  azurerm_storage_table: { kind: "table", facet: "stores", storeKind: "azure-table" },
  aws_dynamodb_table: { kind: "table", facet: "stores", storeKind: "dynamodb" },
  aws_db_instance: { kind: "table", facet: "stores", storeKind: "rds" },
  aws_rds_cluster: { kind: "table", facet: "stores", storeKind: "rds" },
  google_sql_database: { kind: "table", facet: "stores", storeKind: "cloud-sql" },
  google_bigquery_table: { kind: "table", facet: "stores", storeKind: "bigquery" },
  google_firestore_database: { kind: "table", facet: "stores", storeKind: "firestore" },

  // Topics / queues / event hubs
  azurerm_servicebus_topic: { kind: "topic", facet: "messages_published", broker: "azure-servicebus" },
  azurerm_servicebus_queue: { kind: "topic", facet: "messages_published", broker: "azure-servicebus" },
  azurerm_servicebus_subscription: { kind: "subscription", facet: "messages_consumed", broker: "azure-servicebus" },
  azurerm_eventhub: { kind: "topic", facet: "messages_published", broker: "azure-eventhub" },
  azurerm_eventgrid_topic: { kind: "topic", facet: "messages_published", broker: "azure-eventgrid" },
  azurerm_eventgrid_event_subscription: { kind: "subscription", facet: "messages_consumed", broker: "azure-eventgrid" },
  aws_sqs_queue: { kind: "topic", facet: "messages_published", broker: "aws-sqs" },
  aws_sns_topic: { kind: "topic", facet: "messages_published", broker: "aws-sns" },
  aws_kinesis_stream: { kind: "topic", facet: "messages_published", broker: "aws-kinesis" },
  confluent_kafka_topic: { kind: "topic", facet: "messages_published", broker: "kafka" },
  kafka_topic: { kind: "topic", facet: "messages_published", broker: "kafka" },
  google_pubsub_topic: { kind: "topic", facet: "messages_published", broker: "gcp-pubsub" },
  google_pubsub_subscription: { kind: "subscription", facet: "messages_consumed", broker: "gcp-pubsub" },

  // Scheduled jobs / triggers
  aws_cloudwatch_event_rule: { kind: "job", facet: "jobs" },
  aws_scheduler_schedule: { kind: "job", facet: "jobs" },
  google_cloud_scheduler_job: { kind: "job", facet: "jobs" },
  azurerm_logic_app_trigger_recurrence: { kind: "job", facet: "jobs" },
  azurerm_automation_schedule: { kind: "job", facet: "jobs" },
};

function extractTfAttr(body: string, attr: string): string | undefined {
  const m = body.match(new RegExp(`\\b${attr}\\s*=\\s*"([^"]+)"`));
  return m?.[1]?.trim();
}

/**
 * Extracts cloud databases, queues/topics/subscriptions, and scheduled jobs from Terraform `.tf` files.
 */
export function extractTerraformSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  let raw: string;
  try {
    raw = fs.readFileSync(absFile, "utf8");
  } catch {
    return [];
  }

  const lines = raw.split(/\r?\n/);
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();

  const resRx = /\bresource\s+"([a-zA-Z0-9_]+)"\s+"([a-zA-Z0-9_-]+)"\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = resRx.exec(raw)) !== null) {
    const resType = m[1]!;
    const tfName = m[2]!;
    const rule = TF_RESOURCE_RULES[resType];
    if (!rule) continue;

    // Extract brace-balanced resource body
    let depth = 1;
    let pos = m.index + m[0].length;
    while (pos < raw.length && depth > 0) {
      const ch = raw[pos]!;
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      pos++;
    }
    const body = raw.slice(m.index + m[0].length, pos - 1);

    // For aws_cloudwatch_event_rule, only emit as job if it actually has a schedule_expression
    const scheduleExpr =
      extractTfAttr(body, "schedule_expression") ??
      extractTfAttr(body, "schedule") ??
      extractTfAttr(body, "frequency");
    if (resType === "aws_cloudwatch_event_rule" && !scheduleExpr) continue;

    const rawName = extractTfAttr(body, "name") ?? extractTfAttr(body, "topic_name") ?? tfName;
    const cleanName = rawName.includes("${") ? tfName : rawName;
    const lineNo = raw.slice(0, m.index).split(/\r?\n/).length;

    const surfaceId =
      rule.kind === "table"
        ? `table:${cleanName}`
        : rule.kind === "topic"
          ? `topic:${cleanName}`
          : rule.kind === "subscription"
            ? `subscription:${cleanName}`
            : `job:${cleanName}`;
    if (seen.has(surfaceId)) continue;
    seen.add(surfaceId);

    const details: Record<string, unknown> = {
      terraform_resource: `${resType}.${tfName}`,
    };
    if (rule.kind === "table") {
      details.table = cleanName;
      if (rule.storeKind) details.store_kind = rule.storeKind;
    } else if (rule.kind === "topic" || rule.kind === "subscription") {
      details.channel = cleanName;
      if (rule.broker) details.broker = rule.broker;
    } else if (rule.kind === "job") {
      if (scheduleExpr) details.cron = scheduleExpr;
    }

    surfaces.push({
      surface_id: surfaceId,
      kind: rule.kind,
      facet: rule.facet,
      package_root: pkgRoot,
      denominator: "declarative_spec",
      extractor: "terraform",
      file: relFile,
      lines: [lineNo, Math.min(lines.length, lineNo)],
      symbol: `${resType}.${tfName}`,
      details,
    });
  }

  return surfaces;
}
