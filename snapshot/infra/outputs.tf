output "snapshot_bucket_name" {
  value = aws_s3_bucket.snapshots.id
}

output "snapshot_bucket_arn" {
  value = aws_s3_bucket.snapshots.arn
}

output "snapshot_kms_key_arn" {
  value = aws_kms_key.snapshots.arn
}

output "snapshot_lambda_arn" {
  value = aws_lambda_function.snapshot.arn
}

output "snapshot_lambda_role_arn" {
  value = aws_iam_role.snapshot_lambda.arn
}

output "aws_advisor_read_role_arn" {
  value = aws_iam_role.aws_advisor_read.arn
}

output "config_aggregator_name" {
  value = aws_config_configuration_aggregator.stakwork.name
}
