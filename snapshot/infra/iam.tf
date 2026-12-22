# -----------------------------------------------------------------------------
# Snapshot Lambda execution role (PutObject + GenerateDataKey + STS AssumeRole)
# -----------------------------------------------------------------------------

resource "aws_iam_role" "snapshot_lambda" {
  name = "${var.lambda_name}-exec"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AllowLambdaServiceAssumeRole"
        Effect    = "Allow"
        Principal = { Service = "lambda.amazonaws.com" }
        Action    = "sts:AssumeRole"
      }
    ]
  })
}

resource "aws_iam_role_policy" "snapshot_lambda_exec" {
  name = "${var.lambda_name}-exec-policy"
  role = aws_iam_role.snapshot_lambda.id

  policy = templatefile("${path.module}/policies/lambda-execution-policy.json", {
    bucket_name       = var.bucket_name
    kms_key_arn       = aws_kms_key.snapshots.arn
    advisor_role_name = var.advisor_role_name
    org_id            = var.org_id
    aws_region        = "us-east-1"
    account_id        = data.aws_caller_identity.current.account_id
    lambda_name       = var.lambda_name
  })
}

# -----------------------------------------------------------------------------
# Slimmed aws-advisor-read role (ViewOnlyAccess + explicit data-read Denies)
# -----------------------------------------------------------------------------

resource "aws_iam_role" "aws_advisor_read" {
  name = var.advisor_role_name

  assume_role_policy = templatefile("${path.module}/policies/aws-advisor-read-trust.json", {
    lambda_role_arn = aws_iam_role.snapshot_lambda.arn
    org_id          = var.org_id
    stadeum_dev_ip  = var.stadeum_dev_ip
  })
}

resource "aws_iam_role_policy_attachment" "aws_advisor_read_view_only" {
  role       = aws_iam_role.aws_advisor_read.name
  policy_arn = "arn:aws:iam::aws:policy/job-function/ViewOnlyAccess"
}

resource "aws_iam_role_policy" "aws_advisor_read_explicit_deny" {
  name = "${var.advisor_role_name}-data-read-deny"
  role = aws_iam_role.aws_advisor_read.id

  policy = file("${path.module}/policies/aws-advisor-read-deny.json")
}
