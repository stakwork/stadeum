data "aws_caller_identity" "current" {}

resource "aws_kms_key" "snapshots" {
  description             = "SSE-KMS key for configuration-only cloud snapshots (writer encrypt-only)"
  deletion_window_in_days = 30
  enable_key_rotation     = true

  policy = templatefile("${path.module}/policies/kms-key-policy.json", {
    account_id     = data.aws_caller_identity.current.account_id
    lambda_role_arn = aws_iam_role.snapshot_lambda.arn
    org_id         = var.org_id
    stadeum_dev_ip = var.stadeum_dev_ip
  })
}

resource "aws_kms_alias" "snapshots" {
  name          = "alias/${var.lambda_name}-snapshots"
  target_key_id = aws_kms_key.snapshots.key_id
}

resource "aws_s3_bucket" "snapshots" {
  bucket              = var.bucket_name
  object_lock_enabled = true
}

resource "aws_s3_bucket_versioning" "snapshots" {
  bucket = aws_s3_bucket.snapshots.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_object_lock_configuration" "snapshots" {
  bucket = aws_s3_bucket.snapshots.id

  rule {
    default_retention {
      mode = var.object_lock_mode
      days = var.retention_days
    }
  }

  depends_on = [aws_s3_bucket_versioning.snapshots]
}

resource "aws_s3_bucket_server_side_encryption_configuration" "snapshots" {
  bucket = aws_s3_bucket.snapshots.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.snapshots.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_public_access_block" "snapshots" {
  bucket                  = aws_s3_bucket.snapshots.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_policy" "snapshots" {
  bucket = aws_s3_bucket.snapshots.id

  policy = templatefile("${path.module}/policies/s3-bucket-policy.json", {
    bucket_name     = aws_s3_bucket.snapshots.id
    kms_key_arn     = aws_kms_key.snapshots.arn
    lambda_role_arn = aws_iam_role.snapshot_lambda.arn
    org_id          = var.org_id
    stadeum_dev_ip  = var.stadeum_dev_ip
  })

  depends_on = [aws_s3_bucket_public_access_block.snapshots]
}
