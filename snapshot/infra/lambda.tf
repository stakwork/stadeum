# -----------------------------------------------------------------------------
# AWS-managed non-VPC Snapshot Lambda
# - Explicitly NO vpc_config ($0 NAT networking, zero route to stadeum-dev VPC)
# - reserved_concurrent_executions = 1
# - No-input EventBridge schedule + on-demand refresh
# -----------------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "snapshot_lambda" {
  name              = "/aws/lambda/${var.lambda_name}"
  retention_in_days = 30
}

resource "aws_lambda_function" "snapshot" {
  function_name                  = var.lambda_name
  role                           = aws_iam_role.snapshot_lambda.arn
  runtime                        = "nodejs22.x"
  handler                        = "handler.handler"
  filename                       = var.lambda_zip_path
  source_code_hash               = var.lambda_zip_sha256
  timeout                        = 300
  memory_size                    = 512
  reserved_concurrent_executions = 1

  # Intentionally omitted: vpc_config. Lambda runs in AWS's managed non-VPC network.

  environment {
    variables = {
      SNAPSHOT_TENANT                     = var.tenant
      SNAPSHOT_BUCKET                     = aws_s3_bucket.snapshots.id
      SNAPSHOT_KMS_KEY_ID                 = aws_kms_key.snapshots.arn
      SNAPSHOT_AGGREGATOR_REGION          = "us-east-1"
      SNAPSHOT_CONFIG_AGGREGATOR          = var.aggregator_name
      SNAPSHOT_ACTIVE_REGIONS             = join(",", var.active_regions)
      SNAPSHOT_RESOURCE_EXPLORER_VIEW_ARN = aws_resourceexplorer2_view.default.arn
      SNAPSHOT_TARGET_ACCOUNTS_JSON       = var.target_accounts_json
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.snapshot_lambda,
    aws_iam_role_policy.snapshot_lambda_exec,
  ]
}

resource "aws_cloudwatch_event_rule" "snapshot_schedule" {
  name                = "${var.lambda_name}-schedule"
  description         = "Periodic no-input trigger for cloud configuration snapshots"
  schedule_expression = var.schedule_expression
}

resource "aws_cloudwatch_event_target" "snapshot_schedule" {
  rule      = aws_cloudwatch_event_rule.snapshot_schedule.name
  target_id = "snapshot-lambda"
  arn       = aws_lambda_function.snapshot.arn
  input     = "{}"
}

resource "aws_lambda_permission" "allow_eventbridge" {
  statement_id  = "AllowExecutionFromEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.snapshot.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.snapshot_schedule.arn
}
